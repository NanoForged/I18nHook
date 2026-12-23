import {
  ManifestSchema, SourceSchema, TranslationSchema, SummarySchema, summaryStatus, validateSummary, emptyTranslation, stableJson, pack, validateProject,
  type Manifest, type ProjectData, type SourceClass, type Status, type Translation, type Summary,
} from '@i18nhook/data';

export interface Document { text: string | null; revision: string | null; conflict: boolean }
export interface ExternalConflict {
  classId: string; path: string; base: string | null; local: string; remote: Document;
}
async function local<T>(route: string, args: Record<string, unknown>): Promise<T> {
  const response = await fetch(`/api/${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-I18nHook-Client': 'workbench' },
    body: JSON.stringify(args),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `本地服务请求失败 (${response.status})`);
  return result as T;
}
async function sha(value: string) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))]
    .map(v => v.toString(16).padStart(2, '0')).join('');
}
export class Workspace {
  private readonly refs: Map<string, Manifest['classes'][number]>;
  readonly documents = new Map<string, Document>();
  readonly sources = new Map<string, SourceClass>();
  readonly summaries = new Map<string, Summary>();
  readonly translations = new Map<string, Translation>();
  private queue: Promise<unknown> = Promise.resolve();
  private blocked = new Set<string>();
  private failures = new Map<string, unknown>();
  onConflict?: (conflict: ExternalConflict) => void;
  onSave?: (state: 'saving' | 'saved' | 'error') => void;
  constructor(public root: string, public manifest: Manifest, public locale: string, public demo = false) {
    this.refs = new Map(manifest.classes.map(ref => [ref.id, ref]));
  }

  static async open(path: string, locale: string): Promise<Workspace> {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(locale)) throw new Error('语言代码格式无效');
    const opened = await local<{ root: string; manifest: unknown }>('project/open', { path });
    const workspace = new Workspace(opened.root, ManifestSchema.parse(opened.manifest), locale);
    // Read summaries separately: instruction contexts stay unloaded until a class is selected.
    const refs = workspace.manifest.classes;
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(8, refs.length) }, async () => {
      while (cursor < refs.length) {
        const ref = refs[cursor++];
        const translationPath = workspace.translationPath(ref.id);
        const [summary, doc] = await Promise.all([workspace.read(ref.summary), workspace.read(translationPath)]);
        if (summary.text === null) throw new Error(`缺少原文摘要: ${ref.summary}`);
        const parsedSummary = SummarySchema.parse(JSON.parse(summary.text));
        if (parsedSummary.id !== ref.id || ref.keyCount !== parsedSummary.entries.length ||
          ref.siteCount !== parsedSummary.entries.reduce((n, e) => n + e.count, 0)) throw new Error('原文摘要与工程清单不一致');
        workspace.summaries.set(ref.id, parsedSummary);
        workspace.documents.set(translationPath, doc);
        const translation = doc.text === null ? { schemaVersion: 1 as const, classId: ref.id, locale, manualStatus: null, entries: [] } :
          TranslationSchema.parse(JSON.parse(doc.text));
        if (translation.classId !== ref.id || translation.locale !== locale) throw new Error('译文身份或语言不匹配');
        validateSummary(parsedSummary, translation);
        workspace.translations.set(ref.id, translation);
      }
    }));
    return workspace;
  }
  translationPath(id: string) {
    const ref = this.refs.get(id);
    if (!ref) throw new Error('未知类');
    return `translations/${this.locale}/${ref.translationFile}`;
  }
  async read(relative: string): Promise<Document> {
    if (this.demo) return this.documents.get(relative) ?? { text: null, revision: null, conflict: false };
    return local<Document>('document/read', { root: this.root, relative });
  }
  async source(id: string): Promise<SourceClass> {
    if (this.sources.has(id)) return this.sources.get(id)!;
    const ref = this.refs.get(id);
    if (!ref) throw new Error('未知类');
    const document = await this.read(ref.source);
    if (document.text === null) throw new Error('原文文件不存在');
    const source = SourceSchema.parse(JSON.parse(document.text));
    if (source.id !== id || source.primaryFingerprint !== ref.primaryFingerprint) throw new Error('原文身份不一致');
    this.sources.set(id, source);
    return source;
  }
  status(id: string): Status {
    const translation = this.translations.get(id)!;
    if (translation.manualStatus) return translation.manualStatus;
    if (translation.entries.length === 0) return 'original';
    return summaryStatus(this.summaries.get(id)!, translation);
  }
  save(translation: Translation): Promise<void> {
    this.translations.set(translation.classId, translation);
    this.onSave?.('saving');
    const text = stableJson(translation), path = this.translationPath(translation.classId);
    const work = async () => {
      if (this.blocked.has(path)) return;
      const previous = this.documents.get(path) ?? { text: null, revision: null, conflict: false };
      const response = this.demo ? { text, revision: await sha(text), conflict: false } :
        await local<Document>('document/save', { root: this.root, relative: path, text, expected: previous.revision });
      if (response.conflict) {
        this.blocked.add(path);
        this.onConflict?.({ classId: translation.classId, path, base: previous.text, local: text, remote: response });
        this.onSave?.('error');
        return;
      }
      this.documents.set(path, response);
      this.failures.delete(path);
      if (this.demo) localStorage.setItem('i18nhook-demo', stableJson([...this.translations.values()]));
      this.onSave?.('saved');
    };
    const pending = this.queue.then(work);
    this.queue = pending.catch(error => { this.failures.set(path, error); this.onSave?.('error'); });
    return pending;
  }
  async resolveExternal(conflict: ExternalConflict, use: 'local' | 'remote'): Promise<Translation> {
    const current = this.translations.get(conflict.classId)!;
    const disk = await this.read(conflict.path);
    if (disk.revision !== conflict.remote.revision) {
      this.onConflict?.({ ...conflict, remote: disk, local: stableJson(current) });
      throw new Error('磁盘文件再次发生变化，请核对更新后的版本');
    }
    const result = use === 'remote' ? (conflict.remote.text === null ? emptyTranslation(await this.source(conflict.classId), this.locale) :
      TranslationSchema.parse(JSON.parse(conflict.remote.text))) : current;
    if (result.classId !== conflict.classId || result.locale !== this.locale) throw new Error('磁盘译文的类身份或语言不匹配');
    validateSummary(this.summaries.get(conflict.classId)!, result);
    this.documents.set(conflict.path, conflict.remote);
    this.blocked.delete(conflict.path);
    this.failures.delete(conflict.path);
    this.translations.set(result.classId, result);
    if (use === 'local') {
      await this.save(result);
      if (this.blocked.has(conflict.path)) throw new Error('保存期间磁盘文件再次发生变化，请重新核对');
    }
    return result;
  }
  async checkExternal(id: string): Promise<void> {
    if (this.demo) return;
    await this.queue;
    const path = this.translationPath(id);
    if (this.blocked.has(path)) return;
    const previous = this.documents.get(path);
    const disk = await this.read(path);
    if (disk.revision !== previous?.revision) {
      this.blocked.add(path);
      this.onConflict?.({ classId: id, path, base: previous?.text ?? null,
        local: stableJson(this.translations.get(id)), remote: disk });
    }
  }
  async writeMetadata(path: string, data: unknown): Promise<void> {
    const previous = await this.read(path), text = stableJson(data);
    const response = this.demo ? { text, revision: await sha(text), conflict: false } :
      await local<Document>('document/save', { root: this.root, relative: path, text, expected: previous.revision });
    if (response.conflict) throw new Error('工作流元数据被外部修改，请重新打开');
    this.documents.set(path, response);
  }
  async all(): Promise<ProjectData> {
    const sources: SourceClass[] = [];
    const refs = this.manifest.classes;
    for (let i = 0; i < refs.length; i += 8) {
      sources.push(...await Promise.all(refs.slice(i, i + 8).map(c => this.source(c.id))));
    }
    const data = { manifest: this.manifest, sources, translations: [...this.translations.values()] };
    validateProject(data);
    return data;
  }
  async flush(): Promise<void> {
    await this.queue;
    if (this.blocked.size) throw new Error('请先解决保存冲突');
    if (this.failures.size) throw new Error('有译文保存失败，请重试编辑并保存后再继续');
  }
  async pack(): Promise<Uint8Array> { await this.flush(); return pack(await this.all(), this.locale); }
}
export async function download(name: string, bytes: Uint8Array): Promise<boolean> {
  const anchor = document.createElement('a');
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
  anchor.href = url; anchor.download = name;
  document.body.append(anchor); anchor.click(); anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
export async function upload(extensions: string[]): Promise<Uint8Array | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = extensions.map(e => '.' + e).join(',');
    input.onchange = async () => {
      try {
        const file = input.files?.[0];
        if (file && file.size > 128 * 1024 * 1024) throw new Error('导入文件超过 128 MiB');
        resolve(file ? new Uint8Array(await file.arrayBuffer()) : null);
      } catch (error) { reject(error); }
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}
