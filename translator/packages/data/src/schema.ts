import { z } from 'zod';

const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const StatusSchema = z.enum(['original', 'modified', 'complete']);
export type Status = z.infer<typeof StatusSchema>;
export const LocaleSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
export const ValueSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string() }).strict(),
  z.object({ kind: z.literal('keep') }).strict(),
]);
export type Value = z.infer<typeof ValueSchema>;
const ordinal = z.string().regex(/^(0|[1-9]\d*)$/).refine(s => Number(s) <= 2147483647);
export const OccurrenceSchema = z.object({
  ordinal: z.number().int().nonnegative(), kind: z.enum(['ldc', 'concat']), method: z.string(),
  descriptor: z.string(), methodShape: z.string(), instruction: z.number().int().nonnegative(),
  line: z.number().int().nullable(), fragment: z.number().int().nonnegative(), context: z.array(z.string()),
});
export const SourceSchema = z.object({
  schemaVersion: z.literal(1), id: z.string().min(1), namespace: z.string().min(1),
  primaryFingerprint: digest, structuralDigest: digest, nameDigest: digest,
  className: z.string(), entryName: z.string(), classSha256: digest,
  minHash: z.array(z.number().int().min(0).max(0xffffffff)).length(128),
  entries: z.array(z.object({ key: z.string(), occurrences: z.array(OccurrenceSchema).min(1) })),
  auxiliary: z.array(z.object({ kind: z.enum(['field', 'annotation']), owner: z.string(), text: z.string() })),
}).superRefine((source, ctx) => {
  const keys = new Set<string>();
  source.entries.forEach((entry, index) => {
    if (keys.has(entry.key)) ctx.addIssue({ code: 'custom', message: 'Duplicate original key', path: ['entries', index] });
    keys.add(entry.key);
    entry.occurrences.forEach((o, n) => {
      if (o.ordinal !== n) ctx.addIssue({ code: 'custom', message: 'Non-contiguous ordinal', path: ['entries', index, 'occurrences', n] });
    });
  });
});
export type SourceClass = z.infer<typeof SourceSchema>;
export type SourceEntry = SourceClass['entries'][number];
export const SummarySchema = z.object({
  id: z.string().min(1), entries: z.array(z.object({ key: z.string(), count: z.number().int().positive() })),
}).superRefine((summary, ctx) => {
  if (new Set(summary.entries.map(e => e.key)).size !== summary.entries.length)
    ctx.addIssue({ code: 'custom', message: 'Duplicate summary key' });
});
export type Summary = z.infer<typeof SummarySchema>;
export const ManifestSchema = z.object({
  schemaVersion: z.literal(1), fingerprintAlgorithm: z.literal('ordered-text-v1'), structureAlgorithm: z.literal('shape-v1'),
  projectId: digest, namespace: z.string().min(1), inputSha256: digest,
  classes: z.array(z.object({
    id: z.string().min(1), primaryFingerprint: digest, structuralDigest: digest, nameDigest: digest,
    className: z.string(), source: z.string(), summary: z.string(), translationFile: z.string(), keyCount: z.number().int().nonnegative(),
    siteCount: z.number().int().nonnegative(),
  })),
  capabilities: z.object({ supported: z.array(z.string()), readOnly: z.array(z.string()), readOnlyCount: z.number().int() }),
}).superRefine((manifest, ctx) => {
  if (new Set(manifest.classes.map(c => c.id)).size !== manifest.classes.length)
    ctx.addIssue({ code: 'custom', message: 'Duplicate class identity' });
});
export type Manifest = z.infer<typeof ManifestSchema>;
export const TranslationEntrySchema = z.object({
  key: z.string(), default: ValueSchema.nullable(), overrides: z.record(ordinal, ValueSchema),
  stages: z.record(z.string(), z.number().int()).default({}),
}).strict();
export type TranslationEntry = z.infer<typeof TranslationEntrySchema>;
export const TranslationSchema = z.object({
  schemaVersion: z.literal(1), classId: z.string().min(1), locale: LocaleSchema,
  manualStatus: StatusSchema.nullable(), entries: z.array(TranslationEntrySchema),
}).strict().superRefine((translation, ctx) => {
  if (new Set(translation.entries.map(e => e.key)).size !== translation.entries.length)
    ctx.addIssue({ code: 'custom', message: 'Duplicate translation key' });
});
export type Translation = z.infer<typeof TranslationSchema>;
export function validateSummary(summary: Summary, translation: Translation): void {
  SummarySchema.parse(summary); TranslationSchema.parse(translation);
  if (summary.id !== translation.classId) throw new Error('摘要与译文的类身份不一致');
  const counts = new Map(summary.entries.map(e => [e.key, e.count]));
  for (const entry of translation.entries) {
    const count = counts.get(entry.key);
    if (count === undefined) throw new Error(`译文包含未知原文: ${entry.key}`);
    if (Object.keys(entry.overrides).some(n => Number(n) >= count)) throw new Error(`序号超出使用点范围: ${entry.key}`);
  }
}
export interface ProjectData { manifest: Manifest; sources: SourceClass[]; translations: Translation[] }
export function validateTranslation(source: SourceClass, translation: Translation): void {
  TranslationSchema.parse(translation);
  if (source.id !== translation.classId) throw new Error('译文与类身份不一致');
  const keys = new Map(source.entries.map(e => [e.key, e]));
  for (const entry of translation.entries) {
    const original = keys.get(entry.key);
    if (!original) throw new Error(`译文包含未知原文: ${entry.key}`);
    for (const n of Object.keys(entry.overrides))
      if (Number(n) >= original.occurrences.length) throw new Error(`序号超出原文使用点范围: ${n}`);
  }
}
export function validateProject(data: ProjectData): void {
  ManifestSchema.parse(data.manifest);
  if (data.sources.length !== data.manifest.classes.length) throw new Error('工程原文文件不完整');
  const refs = new Map(data.manifest.classes.map(c => [c.id, c]));
  const sources = new Map<string, SourceClass>();
  for (const source of data.sources) {
    SourceSchema.parse(source);
    const ref = refs.get(source.id);
    if (!ref || sources.has(source.id) || ref.primaryFingerprint !== source.primaryFingerprint ||
      ref.structuralDigest !== source.structuralDigest || source.namespace !== data.manifest.namespace ||
      ref.keyCount !== source.entries.length || ref.siteCount !== source.entries.reduce((n, e) => n + e.occurrences.length, 0))
      throw new Error('原文与工程清单不一致');
    sources.set(source.id, source);
  }
  const translated = new Set<string>();
  for (const translation of data.translations) {
    const source = sources.get(translation.classId);
    if (!source || translated.has(translation.classId)) throw new Error('译文包含未知或重复类');
    validateTranslation(source, translation);
    translated.add(translation.classId);
  }
}
