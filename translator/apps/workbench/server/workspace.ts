import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ManifestSchema } from '../../../packages/data/src/schema.js';

export interface Document { text: string | null; revision: string | null; conflict: boolean }
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const inside = (root: string, candidate: string) => {
  const relative = path.relative(root, candidate);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
};

async function document(file: string): Promise<Document> {
  try {
    const bytes = await readFile(file);
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), revision: digest(bytes), conflict: false };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { text: null, revision: null, conflict: false };
    throw error;
  }
}

async function confined(root: string, relative: string, writing = false): Promise<string> {
  const parts = relative.split(/[\\/]/);
  if (parts.some(part => !part || part === '.' || part === '..' || /[:\0]/.test(part)) ||
    path.posix.isAbsolute(relative) || path.win32.isAbsolute(relative)) throw new Error('工程内路径无效');
  const file = path.join(root, ...parts);
  const scope = writing ? path.join(root, parts[0]) : root;
  if (writing && !['translations', 'exchange', 'migration'].includes(parts[0]))
    throw new Error('只能编辑译文和工作流元数据');
  let ancestor = file;
  for (;;) {
    try {
      const canonical = await realpath(ancestor);
      if (!inside(root, canonical) || (writing && canonical !== root && !inside(scope, canonical)))
        throw new Error('符号链接超出工程或可编辑目录');
      return file;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      ancestor = path.dirname(ancestor);
    }
  }
}

export class LocalWorkspace {
  private readonly roots = new Set<string>();
  private resolving = Promise.resolve();
  private readonly writes = new Map<string, Promise<unknown>>();

  async open(directory: string) {
    const root = await realpath(directory.trim().replace(/^"([\s\S]*)"$/, '$1'));
    if (!(await stat(root)).isDirectory()) throw new Error('请选择包含 project.json 的工程目录');
    const manifest = ManifestSchema.parse(JSON.parse(await readFile(await confined(root, 'project.json'), 'utf8')));
    this.roots.add(root);
    return { root, manifest };
  }

  private async file(root: string, relative: string, writing = false) {
    root = await realpath(root);
    if (!this.roots.has(root)) throw new Error('工程尚未打开，请重新打开工程目录');
    return confined(root, relative, writing);
  }

  async read(root: string, relative: string): Promise<Document> {
    return document(await this.file(root, relative));
  }

  async save(root: string, relative: string, text: string, expected: string | null): Promise<Document> {
    // Reserve file queues in request order. Two realpath calls can finish in reverse order.
    const resolved = this.resolving.then(() => this.file(root, relative, true));
    this.resolving = resolved.then(() => {}, () => {});
    const file = await resolved;
    // Different files can still be written concurrently.
    const pending = (this.writes.get(file) ?? Promise.resolve()).catch(() => {}).then(async () => {
      let previous = await document(file);
      if (previous.revision !== expected) return { ...previous, conflict: true };
      await mkdir(path.dirname(file), { recursive: true });
      await this.file(root, relative, true);
      const temporary = path.join(path.dirname(file), `.i18nhook-${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, text, { flag: 'wx', flush: true });
        previous = await document(file);
        if (previous.revision !== expected) return { ...previous, conflict: true };
        await rename(temporary, file);
        return { text, revision: digest(Buffer.from(text)), conflict: false };
      } finally {
        await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
      }
    });
    this.writes.set(file, pending);
    try { return await pending; }
    finally { if (this.writes.get(file) === pending) this.writes.delete(file); }
  }
}
