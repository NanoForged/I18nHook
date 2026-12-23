import type { SourceClass, SourceEntry, Translation, TranslationEntry, Status, Value, Summary } from './schema.js';

export function emptyTranslation(source: SourceClass, locale: string): Translation {
  return { schemaVersion: 1, classId: source.id, locale, manualStatus: null, entries: [] };
}
export function entryFor(translation: Translation, key: string): TranslationEntry {
  return translation.entries.find(e => e.key === key) ?? emptyEntry(key);
}
export function emptyEntry(key: string): TranslationEntry {
  return { key, default: null, overrides: {}, stages: {} };
}
export function entriesByKey<T extends { key: string }>(entries: readonly T[]): Map<string, T> {
  const index = new Map<string, T>();
  for (const entry of entries) index.set(entry.key, entry);
  return index;
}
export function effective(source: SourceEntry, entry: TranslationEntry, ordinal: number): Value | null {
  return entry.overrides[String(ordinal)] ?? entry.default;
}
export function coverage(source: SourceClass, translation: Translation): { filled: number; total: number; authored: number } {
  return summaryCoverage({ id: source.id, entries: source.entries.map(e => ({ key: e.key, count: e.occurrences.length })) }, translation);
}
export function summaryCoverage(summary: Summary, translation: Translation): { filled: number; total: number; authored: number } {
  let filled = 0, total = 0, authored = 0;
  const entries = entriesByKey(translation.entries);
  for (const original of summary.entries) {
    total += original.count;
    const entry = entries.get(original.key);
    if (!entry) continue;
    const overrides = Object.keys(entry.overrides);
    authored += (entry.default === null ? 0 : 1) + overrides.length;
    filled += entry.default === null ? overrides.filter(n => Number(n) < original.count).length : original.count;
  }
  return { filled, total, authored };
}
export function automaticStatus(source: SourceClass, translation: Translation): Status {
  return summaryStatus({ id: source.id, entries: source.entries.map(e => ({ key: e.key, count: e.occurrences.length })) }, translation);
}
export function summaryStatus(summary: Summary, translation: Translation): Status {
  const { filled, total, authored } = summaryCoverage(summary, translation);
  return authored === 0 ? 'original' : filled === total ? 'complete' : 'modified';
}
export function statusOf(source: SourceClass, translation: Translation): Status {
  return translation.manualStatus ?? automaticStatus(source, translation);
}
export function setValue(translation: Translation, key: string, slot: 'default' | number, value: Value | null): Translation {
  const entry = structuredClone(entryFor(translation, key));
  if (slot === 'default') entry.default = value;
  else if (value === null) delete entry.overrides[String(slot)];
  else entry.overrides[String(slot)] = value;
  delete entry.stages[String(slot)];
  return {
    ...translation,
    entries: [...translation.entries.filter(e => e.key !== key), entry],
  };
}
export function valueText(value: Value | null, key: string): string | null {
  return value === null ? null : value.kind === 'keep' ? key : value.text;
}
export function equal(a: unknown, b: unknown): boolean { return stableJson(a) === stableJson(b); }
export function stableJson(value: unknown): string {
  const sorted = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(sorted);
    if (item !== null && typeof item === 'object')
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => [k, sorted(v)]));
    return item;
  };
  return JSON.stringify(sorted(value), null, 2) + '\n';
}
/** A value-based history supports all edits, including manual status and migration acceptance. */
export class History<T> {
  private past: T[] = [];
  private future: T[] = [];
  constructor(public present: T, private limit = 100) {}
  push(value: T): T {
    if (equal(value, this.present)) return this.present;
    this.past.push(structuredClone(this.present));
    if (this.past.length > this.limit) this.past.shift();
    this.future = []; this.present = structuredClone(value); return this.present;
  }
  undo(): T {
    const value = this.past.pop();
    if (value !== undefined) { this.future.push(this.present); this.present = value; }
    return this.present;
  }
  redo(): T {
    const value = this.future.pop();
    if (value !== undefined) { this.past.push(this.present); this.present = value; }
    return this.present;
  }
}
