import { writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { emptyTranslation, setValue, pack } from '../packages/data/dist/index.js';
const output = fileURLToPath(new URL('../../artifacts/cross-language.msgpack', import.meta.url));
const digest = '0'.repeat(64);
const source = {
  schemaVersion: 1, id: 'cross:class', namespace: 'cross', primaryFingerprint: digest, structuralDigest: digest,
  nameDigest: digest, className: 'Cross', entryName: 'Cross.class', classSha256: digest,
  minHash: Array.from({ length: 128 }, () => 0),
  entries: ['hello', '原文'].map(key => ({ key, occurrences: Array.from({ length: 8 }, (_, ordinal) => ({
    ordinal, kind: 'ldc', method: 'm', descriptor: '()V', methodShape: '()V', instruction: ordinal, line: null, fragment: 0, context: [],
  })) })), auxiliary: [],
};
let translation = setValue(emptyTranslation(source, 'zh-CN'), 'hello', 'default', { kind: 'text', text: '你好' });
translation = setValue(translation, 'hello', 0, { kind: 'text', text: '' });
translation = setValue(translation, '原文', 'default', { kind: 'keep' });
const manifest = {
  schemaVersion: 1, fingerprintAlgorithm: 'ordered-text-v1', structureAlgorithm: 'shape-v1', projectId: digest, namespace: 'cross',
  inputSha256: digest, classes: [{ id: source.id, primaryFingerprint: digest, structuralDigest: digest, nameDigest: digest,
    className: source.className, source: 'sources/cross.json', summary: 'summaries/cross.json', translationFile: 'cross.json',
    keyCount: 2, siteCount: 16 }], capabilities: { supported: ['ldc', 'concat'], readOnly: ['field', 'annotation'], readOnlyCount: 0 },
};
await mkdir(fileURLToPath(new URL('../../artifacts/', import.meta.url)), { recursive: true });
await writeFile(output, pack({ manifest, sources: [source], translations: [translation] }, 'zh-CN'));
console.log(`TypeScript language pack: ${output}`);
