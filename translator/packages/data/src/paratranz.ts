import { unzipSync, strFromU8 } from 'fflate';
import { z } from 'zod';
import { emptyEntry, emptyTranslation, entriesByKey, entryFor, setValue, valueText } from './editing.js';
import { validateProject, ValueSchema, LocaleSchema, type ProjectData, type Translation, type TranslationEntry, type Value } from './schema.js';

export const ExchangeRowSchema = z.object({
  key: z.string(), original: z.string(), translation: z.string().default(''), context: z.string().optional(),
  stage: z.number().int().default(0),
});
export type ExchangeRow = z.infer<typeof ExchangeRowSchema>;
export interface SnapshotEntry {
  exchangeKey: string; classId: string; key: string; slot: 'default' | number;
  value: Value | null; exportedText: string; stage: number;
}
export interface ExchangeSnapshot {
  schemaVersion: 1; projectId: string; locale: string; entries: SnapshotEntry[];
}
export const ExchangeSnapshotSchema = z.object({
  schemaVersion: z.literal(1), projectId: z.string().regex(/^[0-9a-f]{64}$/), locale: LocaleSchema,
  entries: z.array(z.object({
    exchangeKey: z.string().min(1), classId: z.string().min(1), key: z.string(),
    slot: z.union([z.literal('default'), z.number().int().min(0).max(2147483647)]),
    value: ValueSchema.nullable(), exportedText: z.string(), stage: z.number().int(),
  })),
}).superRefine((snapshot, ctx) => {
  if (new Set(snapshot.entries.map(e => e.exchangeKey)).size !== snapshot.entries.length)
    ctx.addIssue({ code: 'custom', message: 'Duplicate snapshot exchange key' });
});
async function hash(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, '0')).join('');
}
export async function paratranzExport(project: ProjectData, locale: string):
Promise<{ rows: ExchangeRow[]; snapshot: ExchangeSnapshot }> {
  validateProject(project);
  LocaleSchema.parse(locale);
  if (project.translations.some(t => t.locale !== locale)) throw new Error('导出工程包含其他语言的译文');
  const rows: ExchangeRow[] = [], entries: SnapshotEntry[] = [];
  const translations = new Map(project.translations.map(t => [t.classId, t]));
  for (const source of [...project.sources].sort((a, b) => a.id.localeCompare(b.id))) {
    const byKey = entriesByKey(translations.get(source.id)?.entries ?? []);
    for (const original of source.entries) {
      const entry = byKey.get(original.key) ?? emptyEntry(original.key);
      const prefix = 'ih1.' + await hash(JSON.stringify([source.id, original.key]));
      const slots: ('default' | number)[] = ['default', ...original.occurrences.map(o => o.ordinal)];
      for (const slot of slots) {
        const value = slot === 'default' ? entry.default : entry.overrides[String(slot)] ?? null;
        const exchangeKey = prefix + (slot === 'default' ? '.d' : `.o${slot}`);
        const text = valueText(value, original.key) ?? '';
        const stage = entry.stages[String(slot)] ?? (value === null ? 0 : value.kind === 'keep' ? -1 : 1);
        const occurrences = slot === 'default' ? original.occurrences : [original.occurrences[slot]];
        const context = `${source.className}\n${slot === 'default' ? '默认译文' : '序号覆盖 #' + slot}\n` +
          occurrences.map(o => `${o.method}${o.descriptor} instruction=${o.instruction} line=${o.line ?? '?'} ${o.kind}`).join('\n') +
          (slot === 'default' ? '' : '\n留空且 stage=0 表示继承默认译文；stage>=1 的空字符串是有效空译文。');
        rows.push({ key: exchangeKey, original: original.key, translation: text, context, stage });
        entries.push({ exchangeKey, classId: source.id, key: original.key, slot, value, exportedText: text, stage });
      }
    }
  }
  if (new Set(entries.map(e => e.exchangeKey)).size !== entries.length) throw new Error('交换键冲突');
  return { rows, snapshot: { schemaVersion: 1, projectId: project.manifest.projectId, locale, entries } };
}
export interface ImportConflict {
  id: string; classId: string; key: string; slot: 'default' | number;
  base: Value | null; local: Value | null; incoming: Value | null; stage: number;
}
export interface ImportReport {
  applied: number; conflicts: ImportConflict[]; rejected: { key: string; reason: string }[];
}
export function readParatranz(input: string | Uint8Array): unknown[] {
  if (typeof input === 'string') {
    const data: unknown = JSON.parse(input.replace(/^\uFEFF/, ''));
    if (!Array.isArray(data)) throw new Error('Paratranz 文件应为词条数组');
    return data;
  }
  if (input[0] === 0x50 && input[1] === 0x4b) {
    const files = unzipSync(input, { filter: file => file.name.endsWith('.json') && file.originalSize <= 64 * 1024 * 1024 });
    const result = Object.entries(files).sort(([a], [b]) => a.localeCompare(b)).flatMap(([, bytes]) => readParatranz(strFromU8(bytes)));
    if (!result.length) throw new Error('ZIP 中没有 JSON 词条');
    return result;
  }
  return readParatranz(strFromU8(input));
}
function sameValue(a: Value | null, b: Value | null): boolean {
  if (a === b) return true;
  if (a?.kind === 'keep') return b?.kind === 'keep';
  return a?.kind === 'text' && b?.kind === 'text' && a.text === b.text;
}

export function paratranzImport(project: ProjectData, snapshot: ExchangeSnapshot, rows: unknown[]):
{ translations: Translation[]; report: ImportReport } {
  validateProject(project);
  snapshot = ExchangeSnapshotSchema.parse(snapshot);
  if (snapshot.schemaVersion !== 1 || snapshot.projectId !== project.manifest.projectId) throw new Error('导出快照不属于当前工程');
  if (project.translations.some(t => t.locale !== snapshot.locale)) throw new Error('导出快照与当前译文语言不一致');
  const translations = new Map(project.translations.map(t => [t.classId, structuredClone(t)]));
  const map = new Map(snapshot.entries.map(e => [e.exchangeKey, e]));
  const sources = new Map(project.sources.map(s => [s.id, s]));
  const originals = new Map(project.sources.map(s => [s.id, entriesByKey(s.entries)]));
  const edits = new Map<string, Map<string, TranslationEntry>>();
  for (const mapping of snapshot.entries) {
    const original = originals.get(mapping.classId)?.get(mapping.key);
    if (!original || mapping.slot !== 'default' && mapping.slot >= original.occurrences.length)
      throw new Error('导出快照包含无效的类、原文或使用点');
  }
  const report: ImportReport = { applied: 0, conflicts: [], rejected: [] };
  const seen = new Set<string>();
  for (const raw of rows) {
    const parsed = ExchangeRowSchema.safeParse(raw);
    if (!parsed.success) { report.rejected.push({ key: '', reason: '词条格式错误' }); continue; }
    const row = parsed.data, mapping = map.get(row.key);
    if (seen.has(row.key)) { report.rejected.push({ key: row.key, reason: '重复交换键' }); continue; }
    seen.add(row.key);
    const source = mapping && sources.get(mapping.classId);
    if (!mapping || !source) { report.rejected.push({ key: row.key, reason: '无法识别交换键' }); continue; }
    if (row.original !== mapping.key) {
      report.rejected.push({ key: row.key, reason: '原文不一致' }); continue;
    }
    const translation = translations.get(source.id) ?? emptyTranslation(source, snapshot.locale);
    let byKey = edits.get(source.id);
    if (!byKey) {
      byKey = entriesByKey(translation.entries);
      edits.set(source.id, byKey);
    }
    const entry = byKey.get(mapping.key) ?? emptyEntry(mapping.key);
    const local = mapping.slot === 'default' ? entry.default : entry.overrides[String(mapping.slot)] ?? null;
    // Preserve explicit "keep" and authored empty values when the platform returns the same row unchanged.
    const unchanged = row.translation === mapping.exportedText && row.stage === mapping.stage;
    const incoming: Value | null = unchanged || row.translation === mapping.exportedText && mapping.value?.kind === 'keep' ? mapping.value :
      row.stage === -1 ? { kind: 'keep' } : row.translation === '' && row.stage === 0 ? null : { kind: 'text', text: row.translation };
    const canApply = sameValue(local, mapping.value) || sameValue(local, incoming);
    if (!canApply && !sameValue(incoming, mapping.value)) {
      report.conflicts.push({ id: row.key, classId: source.id, key: mapping.key, slot: mapping.slot,
        base: mapping.value, local, incoming, stage: row.stage });
      continue;
    }
    if (canApply) {
      // Only edit the private clone. Reinsert to preserve the order of repeated setValue calls.
      const slot = String(mapping.slot);
      if (mapping.slot === 'default') entry.default = incoming;
      else if (incoming === null) delete entry.overrides[slot];
      else entry.overrides[slot] = incoming;
      entry.stages[slot] = row.stage;
      byKey.delete(entry.key);
      byKey.set(entry.key, entry);
      report.applied++;
    }
    translations.set(source.id, translation);
  }
  for (const [id, byKey] of edits) {
    const translation = translations.get(id);
    if (translation) translation.entries = [...byKey.values()];
  }
  return { translations: [...translations.values()], report };
}
export function resolveImport(translation: Translation, conflict: ImportConflict, choice: 'local' | 'incoming'): Translation {
  if (translation.classId !== conflict.classId) throw new Error('冲突不属于该类');
  const result = setValue(translation, conflict.key, conflict.slot, choice === 'local' ? conflict.local : conflict.incoming);
  entryFor(result, conflict.key).stages[String(conflict.slot)] = choice === 'incoming' ? conflict.stage :
    entryFor(translation, conflict.key).stages[String(conflict.slot)] ?? (conflict.local === null ? 0 : 1);
  return result;
}
