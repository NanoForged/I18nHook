import { emptyEntry, emptyTranslation, entriesByKey } from './editing.js';
import { validateProject, type ProjectData, type SourceClass, type SourceEntry, type Translation, type TranslationEntry } from './schema.js';

export interface Candidate { sourceId: string; className: string; score: number; primaryMatch: boolean; reason: string }
export interface MigrationItem {
  targetId: string; automatic: boolean; candidates: Candidate[];
  decision: 'pending' | 'accepted' | 'rejected'; acceptedSourceId?: string;
}
export interface MigrationPlan {
  schemaVersion: 1; fromProjectId: string; toProjectId: string; locale: string; items: MigrationItem[];
}

function features(source: SourceClass) {
  const methods = new Set<string>(), contexts = new Set<string>();
  for (const entry of source.entries) {
    for (const occurrence of entry.occurrences) {
      methods.add(occurrence.methodShape);
      contexts.add(occurrence.context.join('\n'));
    }
  }
  return { methods, contexts };
}

function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size > b.size) return similarity(b, a);
  let intersection = 0;
  for (const value of a) if (b.has(value)) intersection++;
  const union = a.size + b.size - intersection;
  return union ? intersection / union : 0;
}

function exactTopology(a: SourceClass, b: SourceClass): boolean {
  return a.primaryFingerprint === b.primaryFingerprint && a.entries.length === b.entries.length &&
    a.entries.every((entry, i) => entry.key === b.entries[i].key &&
      entry.occurrences.length === b.entries[i].occurrences.length);
}

// A null value marks an ambiguous identity, including classes without a translation.
function uniqueSources(sources: SourceClass[], identity: (source: SourceClass) => string) {
  const index = new Map<string, SourceClass | null>();
  for (const source of sources) {
    const key = identity(source);
    index.set(key, index.has(key) ? null : source);
  }
  return index;
}

const primary = (source: SourceClass) => source.primaryFingerprint;
const structural = (source: SourceClass) => source.primaryFingerprint + ':' + source.structuralDigest;

export function migrate(old: ProjectData, next: ProjectData, locale: string): { plan: MigrationPlan; translations: Translation[] } {
  validateProject(old); validateProject(next);
  if ([...old.translations, ...next.translations].some(t => t.locale !== locale)) throw new Error('迁移工程包含其他语言的译文');
  if (old.manifest.namespace !== next.manifest.namespace) throw new Error('禁止跨命名空间自动迁移');
  if (old.manifest.fingerprintAlgorithm !== next.manifest.fingerprintAlgorithm) throw new Error('指纹算法版本不一致');
  const translated = new Map(old.translations.map(t => [t.classId, t]));
  const result = new Map(next.translations.map(t => [t.classId, t]));
  const plan: MigrationPlan = { schemaVersion: 1, fromProjectId: old.manifest.projectId,
    toProjectId: next.manifest.projectId, locale, items: [] };
  const oldPrimary = uniqueSources(old.sources, primary), nextPrimary = uniqueSources(next.sources, primary);
  const oldShape = uniqueSources(old.sources, structural), nextShape = uniqueSources(next.sources, structural);
  const eligible = old.sources.filter(s => s.entries.length && translated.has(s.id));
  const cache = new Map<SourceClass, ReturnType<typeof features>>();

  function featuresFor(source: SourceClass) {
    let value = cache.get(source);
    if (!value) {
      value = features(source);
      cache.set(source, value);
    }
    return value;
  }

  function candidate(source: SourceClass, target: SourceClass): Candidate {
    const a = featuresFor(source), b = featuresFor(target);
    let matching = 0;
    for (let i = 0; i < source.minHash.length; i++) {
      if (source.minHash[i] === target.minHash[i]) matching++;
    }
    const score = matching / 128 * 0.75 + similarity(a.methods, b.methods) * 0.15 + similarity(a.contexts, b.contexts) * 0.10;
    const primaryMatch = primary(source) === primary(target);
    return { sourceId: source.id, className: source.className, score, primaryMatch,
      reason: primaryMatch ? '有序字符串相同；需要消除类对应歧义' : '根据原文集合、方法形状和邻近指令推荐' };
  }

  for (const target of next.sources) {
    if (!target.entries.length) continue;
    // A changed collision suffix must never hide a unique primary match.
    let exact = nextPrimary.get(primary(target)) && oldPrimary.get(primary(target));
    if (!exact && nextShape.get(structural(target))) exact = oldShape.get(structural(target));
    if (exact && exactTopology(exact, target)) {
      const translation = translated.get(exact.id);
      if (translation) result.set(target.id, mergeMissing(result.get(target.id) ?? emptyTranslation(target, locale), translation));
      plan.items.push({ targetId: target.id, automatic: true, decision: 'accepted',
        acceptedSourceId: exact.id, candidates: [candidate(exact, target)] });
    } else {
      const candidates = eligible.map(s => candidate(s, target)).filter(c => c.primaryMatch || c.score >= 0.15)
        .sort((a, b) => Number(b.primaryMatch) - Number(a.primaryMatch) || b.score - a.score ||
          a.sourceId.localeCompare(b.sourceId)).slice(0, 5);
      plan.items.push({ targetId: target.id, automatic: false, decision: 'pending', candidates });
    }
  }
  return { plan, translations: [...result.values()] };
}

function mergeMissing(local: Translation, incoming: Translation): Translation {
  const result = structuredClone(local);
  const entries = entriesByKey(result.entries);
  for (const entry of incoming.entries) {
    const merged = entries.get(entry.key) ?? emptyEntry(entry.key);
    let changed = false;
    if (merged.default === null && entry.default !== null) {
      merged.default = { ...entry.default };
      delete merged.stages.default;
      changed = true;
    }
    for (const [n, value] of Object.entries(entry.overrides)) {
      if (merged.overrides[n]) continue;
      merged.overrides[n] = { ...value };
      delete merged.stages[n];
      changed = true;
    }
    merged.stages = { ...entry.stages, ...merged.stages };
    if (changed) {
      // Preserve setValue's move-to-end ordering for serialized translations.
      entries.delete(entry.key);
      entries.set(entry.key, merged);
    }
  }
  return { ...result, entries: [...entries.values()], manualStatus: local.manualStatus ?? incoming.manualStatus };
}

function uniqueOrdinals(entry: SourceEntry) {
  const ordinals = new Map<string, number | null>();
  for (const occurrence of entry.occurrences) {
    const signature = JSON.stringify([occurrence.methodShape, occurrence.context]);
    ordinals.set(signature, ordinals.has(signature) ? null : occurrence.ordinal);
  }
  return ordinals;
}

export function confirmMigration(old: ProjectData, next: ProjectData, plan: MigrationPlan,
  targetId: string, sourceId: string | null): Translation | null {
  if (plan.fromProjectId !== old.manifest.projectId || plan.toProjectId !== next.manifest.projectId)
    throw new Error('迁移计划不属于当前工程');
  const item = plan.items.find(i => i.targetId === targetId);
  if (!item || item.automatic) throw new Error('不存在待确认的迁移');
  if (sourceId === null) { item.decision = 'rejected'; return null; }
  if (!item.candidates.some(c => c.sourceId === sourceId)) throw new Error('不是当前迁移候选');
  const source = old.sources.find(s => s.id === sourceId)!;
  const target = next.sources.find(s => s.id === targetId)!;
  const translated = old.translations.find(t => t.classId === sourceId);
  const local = next.translations.find(t => t.classId === targetId) ?? emptyTranslation(target, plan.locale);
  const incoming = emptyTranslation(target, plan.locale);
  if (translated) {
    const originals = entriesByKey(source.entries);
    const translations = entriesByKey(translated.entries);
    const sameOrder = exactTopology(source, target);
    for (const entry of target.entries) {
      const previous = originals.get(entry.key), text = translations.get(entry.key);
      if (!previous || !text) continue;
      const overrides: TranslationEntry['overrides'] = {};
      if (sameOrder) Object.assign(overrides, text.overrides);
      else if (Object.keys(text.overrides).length) {
        const oldOrdinals = uniqueOrdinals(previous);
        for (const [context, ordinal] of uniqueOrdinals(entry)) {
          const previousOrdinal = oldOrdinals.get(context);
          if (previousOrdinal == null || ordinal === null) continue;
          const value = text.overrides[String(previousOrdinal)];
          if (value) overrides[String(ordinal)] = value;
        }
      }
      incoming.entries.push({ key: entry.key, default: text.default, overrides, stages: {} });
    }
  }
  const result = mergeMissing(local, incoming);
  item.decision = 'accepted'; item.acceptedSourceId = sourceId;
  return result;
}
