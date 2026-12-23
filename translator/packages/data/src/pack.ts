import { encode } from '@msgpack/msgpack';
import { valueText } from './editing.js';
import { buildSiteLayout } from './layout.js';
import { validateProject, LocaleSchema, type ProjectData, type SourceClass, type Translation } from './schema.js';

/** Reject invalid UTF-16 rather than silently replacing distinct JVM strings with U+FFFD in UTF-8. */
function utf8(value: string): string {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error('MessagePack UTF-8 不支持未配对的 UTF-16 代理项');
    } else if (c >= 0xdc00 && c <= 0xdfff) throw new Error('MessagePack UTF-8 不支持未配对的 UTF-16 代理项');
  }
  if (value.length > 16 * 1024 * 1024 / 3 && new TextEncoder().encode(value).length > 16 * 1024 * 1024)
    throw new Error('语言包字符串超过 runtime 的 16 MiB 限制');
  return value;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sourceMap(project: ProjectData): Map<string, SourceClass> {
  return new Map(project.sources.map(source => [source.id, source]));
}

function translationMap(project: ProjectData): Map<string, Translation> {
  return new Map(project.translations.map(translation => [translation.classId, translation]));
}

function classRecords(project: ProjectData, locale: string): { value: unknown[]; records: number } {
  let records = 0;
  const translations = [...project.translations].sort((a, b) => compareText(a.classId, b.classId));
  const value = translations.flatMap(translation => {
    if (translation.locale !== locale) throw new Error('语言包包含其他语言的译文');
    const entries = [...translation.entries].sort((a, b) => compareText(a.key, b.key)).flatMap(entry => {
      const fallback = valueText(entry.default, entry.key);
      const overrides = Object.entries(entry.overrides).sort(([a], [b]) => Number(a) - Number(b))
        .map(([n, value]) => [Number(n), utf8(valueText(value, entry.key)!)]) as [number, string][];
      if (fallback === null && overrides.length === 0) return [];
      records += 1 + overrides.length;
      return [[utf8(entry.key), fallback === null ? null : utf8(fallback), overrides]];
    });
    if (entries.length) records++;
    if (records > 4_000_000) throw new Error('语言包记录数超过 runtime 的 400 万条限制');
    return entries.length ? [[utf8(translation.classId), entries]] : [];
  });
  return { value, records };
}

function denseSites(project: ProjectData, layout: ReturnType<typeof buildSiteLayout>): (string | null)[] {
  const sites: (string | null)[] = Array(layout.totalSites).fill(null);
  const sources = sourceMap(project);
  const translations = translationMap(project);
  for (const source of project.sources) {
    const translation = translations.get(source.id);
    if (!translation) continue;
    const byKey = new Map(translation.entries.map(entry => [entry.key, entry]));
    for (const original of source.entries) {
      const entry = byKey.get(original.key);
      if (!entry) continue;
      for (const occurrence of original.occurrences) {
        const value = entry.overrides[String(occurrence.ordinal)] ?? entry.default;
        if (value !== null && value !== undefined) {
          const text = valueText(value, original.key)!;
          // Preserve the exact caller-owned original String for keep and same-text values.
          if (text !== original.key)
            sites[layout.siteId(source.id, original.key, occurrence.ordinal)] = utf8(text);
        }
      }
    }
  }
  if (sources.size !== project.sources.length) throw new Error('站点布局包含重复类身份');
  return sites;
}

/**
 * Compile a version 2 pack with a dense site array.
 * Root format is ["I18nHook", 2, locale, classRecords, sites, layoutTag].
 */
export function pack(project: ProjectData, locale: string): Uint8Array {
  LocaleSchema.parse(locale);
  validateProject(project);
  const layout = buildSiteLayout(project);
  const classData = classRecords(project, locale);
  if (layout.totalSites + classData.records > 4_000_000)
    throw new Error('语言包记录数超过 runtime 的 400 万条限制');
  const sites = denseSites(project, layout);
  return encode(['I18nHook', 2, utf8(locale), classData.value, sites, layout.layoutTag]);
}

export { buildSiteLayout } from './layout.js';
