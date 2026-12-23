import { createHash } from 'node:crypto';
import { emptyTranslation, type SourceClass, type ProjectData } from '../src/index.js';
export const h = (s: string) => createHash('sha256').update(s).digest('hex');
export function source(name: string, keys = ['hello', 'repeat'], primary = h(keys.join()), structure = h('structure')): SourceClass {
  return { schemaVersion: 1, id: `test:${primary}:${name}`, namespace: 'test', primaryFingerprint: primary,
    structuralDigest: structure, nameDigest: h(name), className: name, entryName: name + '.class', classSha256: h('class'),
    minHash: Array.from({ length: 128 }, (_, i) => i),
    entries: keys.map(key => ({ key, occurrences: Array.from({ length: key === 'repeat' ? 3 : 1 }, (_, ordinal) => ({
      ordinal, kind: 'ldc' as const, method: 'render', descriptor: '()V', methodShape: '()V', instruction: 10 + ordinal,
      line: 10, fragment: 0, context: ['LDC:text', 'POP'],
    })) })), auxiliary: [{ kind: 'field', owner: 'FIELD', text: 'readonly' }] };
}
export function project(sources = [source('Class')]): ProjectData {
  return { manifest: { schemaVersion: 1, fingerprintAlgorithm: 'ordered-text-v1', structureAlgorithm: 'shape-v1',
    projectId: h(sources.map(s => s.id).join()), namespace: 'test', inputSha256: h('input'),
    classes: sources.map((s, i) => ({ id: s.id, primaryFingerprint: s.primaryFingerprint, structuralDigest: s.structuralDigest,
      nameDigest: s.nameDigest, className: s.className, source: `sources/${i}.json`, summary: `summaries/${i}.json`, translationFile: `${i}.json`,
      keyCount: s.entries.length, siteCount: s.entries.reduce((n, e) => n + e.occurrences.length, 0) })),
    capabilities: { supported: ['ldc', 'concat'], readOnly: ['field', 'annotation'], readOnlyCount: sources.length } },
    sources, translations: sources.map(s => emptyTranslation(s, 'zh-CN')) };
}
