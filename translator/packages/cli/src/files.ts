import { readFile, writeFile, mkdir, rename, unlink, realpath } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  ManifestSchema, SourceSchema, TranslationSchema, emptyTranslation, stableJson, validateProject,
  type ProjectData, type Translation,
} from '@i18nhook/data';

export const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
export const localeName = (value: string): string => {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value)) throw new Error('Invalid locale');
  return value;
};
export async function within(root: string, relative: string): Promise<string> {
  const base = await realpath(root);
  const candidate = path.resolve(base, relative);
  const inside = (p: string) => p === base || p.startsWith(base + path.sep);
  if (!inside(candidate) || path.isAbsolute(relative)) throw new Error('Path outside project');
  let ancestor = candidate;
  while (true) {
    try {
      if (!inside(await realpath(ancestor))) throw new Error('Symlink outside project');
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      ancestor = path.dirname(ancestor);
    }
  }
  return candidate;
}
export async function optionalRead(file: string): Promise<Buffer | null> {
  try { return await readFile(file); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
}
export async function atomic(file: string, data: Uint8Array | string, expected?: string | null): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.i18nhook-${randomUUID()}.tmp`);
  try {
    await writeFile(tmp, data, { flag: 'wx' });
    if (expected !== undefined) {
      const current = await optionalRead(file);
      if ((current === null ? null : digest(current)) !== expected) throw new Error(`External edit conflict: ${file}`);
    }
    await rename(tmp, file);
  } finally { await unlink(tmp).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
}
export interface DiskProject extends ProjectData { revisions: Map<string, string | null>; root: string; locale: string }
export async function loadProject(root: string, locale: string): Promise<DiskProject> {
  localeName(locale);
  root = await realpath(root);
  const manifest = ManifestSchema.parse(JSON.parse(await readFile(path.join(root, 'project.json'), 'utf8')));
  const revisions = new Map<string, string | null>();
  const sources: ProjectData['sources'] = [], translations: Translation[] = [];
  // Keep file descriptors bounded and the output in manifest order.
  for (let i = 0; i < manifest.classes.length; i += 8) {
    const batch = await Promise.all(manifest.classes.slice(i, i + 8).map(async ref => {
      const relative = `translations/${locale}/${ref.translationFile}`;
      const [original, bytes] = await Promise.all([
        within(root, ref.source).then(file => readFile(file, 'utf8')),
        within(root, relative).then(optionalRead),
      ]);
      const source = SourceSchema.parse(JSON.parse(original));
      const translation = bytes === null ? emptyTranslation(source, locale) : TranslationSchema.parse(JSON.parse(bytes.toString('utf8')));
      return { relative, source, translation, revision: bytes === null ? null : digest(bytes) };
    }));
    for (const item of batch) {
      revisions.set(item.relative, item.revision);
      sources.push(item.source);
      translations.push(item.translation);
    }
  }
  const result = { manifest, sources, translations, revisions, root, locale };
  validateProject(result);
  return result;
}
export async function saveTranslations(project: DiskProject, translations: Translation[]): Promise<void> {
  const refs = new Map(project.manifest.classes.map(c => [c.id, c]));
  for (const translation of translations) {
    const ref = refs.get(translation.classId);
    if (!ref || translation.locale !== project.locale) throw new Error('Unknown translation identity/locale');
    const relative = `translations/${project.locale}/${ref.translationFile}`;
    const text = stableJson(translation);
    await atomic(await within(project.root, relative), text, project.revisions.get(relative));
    project.revisions.set(relative, digest(text));
  }
}
