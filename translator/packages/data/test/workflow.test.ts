import { describe, expect, it } from 'vitest';
import { decode } from '@msgpack/msgpack';
import { zipSync, strToU8 } from 'fflate';
import {
  automaticStatus, statusOf, setValue, History, pack, paratranzExport, paratranzImport, readParatranz, resolveImport,
  migrate, confirmMigration, entryFor, stableJson, validateProject, buildSiteLayout,
} from '../src/index.js';
import { project, source, h } from './fixtures.js';

describe('editing and state', () => {
  it('counts individual sites; empty and keep are authored; manual classification wins', () => {
    const p = project(), s = p.sources[0]; let t = p.translations[0];
    expect(automaticStatus(s, t)).toBe('original');
    t = setValue(t, 'hello', 'default', { kind: 'text', text: '' });
    expect(automaticStatus(s, t)).toBe('modified');
    t = setValue(t, 'repeat', 0, { kind: 'keep' });
    t = setValue(t, 'repeat', 1, { kind: 'text', text: '一' });
    expect(automaticStatus(s, t)).toBe('modified');
    t = setValue(t, 'repeat', 2, { kind: 'text', text: '' });
    expect(automaticStatus(s, t)).toBe('complete');
    expect(statusOf(s, { ...t, manualStatus: 'original' })).toBe('original');
    expect(statusOf(s, { ...t, manualStatus: null })).toBe('complete');
    t = setValue(t, 'repeat', 1, null);
    expect(automaticStatus(s, t)).toBe('modified');
    t = setValue(t, 'repeat', 'default', { kind: 'keep' });
    expect(automaticStatus(s, t)).toBe('complete');
    const history = new History(p.translations[0]); history.push(t);
    expect(history.undo()).toEqual(p.translations[0]); expect(history.redo()).toEqual(t);
  });
  it('rejects unknown keys, out-of-range ordinals and duplicate classes', () => {
    const p = project();
    p.translations[0] = setValue(p.translations[0], 'bad', 0, { kind: 'keep' });
    expect(() => validateProject(p)).toThrow();
    p.translations[0] = setValue(project().translations[0], 'hello', 2, { kind: 'keep' });
    expect(() => pack(p, 'zh-CN')).toThrow();
    const duplicate = project([source('Class'), source('Class')]);
    expect(() => pack(duplicate, 'zh-CN')).toThrow();
  });
});
describe('deterministic packs', () => {
  it('contains only runtime records with absent and empty values distinguished', () => {
    const p = project();
    let t = setValue(p.translations[0], 'hello', 'default', { kind: 'text', text: '' });
    t = setValue(t, 'repeat', 2, { kind: 'keep' }); p.translations = [t];
    const bytes = pack(p, 'zh-CN');
    expect(pack(p, 'zh-CN')).toEqual(bytes);
    const decoded = decode(bytes) as unknown[];
    expect(decoded[0]).toBe('I18nHook');
    expect(decoded[1]).toBe(2);
    expect(decoded[2]).toBe('zh-CN');
    expect(decoded[3]).toEqual([[p.sources[0].id, [
      ['hello', '', []], ['repeat', null, [[2, 'repeat']]],
    ]]]);
    expect(decoded[4]).toEqual(['', null, null, null]);
    expect(typeof decoded[5]).toBe('number');
    expect(pack({ ...p, translations: [{ ...t, manualStatus: 'complete' }] }, 'zh-CN')).toEqual(bytes);
  });
  it('assigns deterministic dense site IDs and a shared layout tag', () => {
    const p = project([source('Zed', ['z']), source('Alpha', ['a', 'repeat'])]);
    const layout = buildSiteLayout(p);
    const alpha = p.sources.find(source => source.className === 'Alpha')!;
    const zed = p.sources.find(source => source.className === 'Zed')!;
    expect(layout.totalSites).toBe(5);
    const alphaBase = layout.siteId(alpha.id, 'a', 0);
    expect(layout.siteId(alpha.id, 'repeat', 2) - alphaBase).toBe(3);
    expect([0, 4]).toContain(layout.siteId(zed.id, 'z', 0));
    expect(layout.siteToken(alpha.id, 'a', 0)).toBe((BigInt(layout.layoutTag) << 32n) | BigInt(alphaBase));
    expect(() => layout.siteId(alpha.id, 'repeat', 3)).toThrow(/站点/);
    const reordered = project([p.sources[0], p.sources[1]]);
    const second = buildSiteLayout(reordered);
    expect(second.layoutTag).toBe(layout.layoutTag);
    expect(second.ranges).toEqual(layout.ranges);
  });
  it('places defaults, keep, empty text and ordinal overrides at each site', () => {
    const p = project();
    let t = setValue(p.translations[0], 'hello', 'default', { kind: 'text', text: '默认' });
    t = setValue(t, 'repeat', 'default', { kind: 'keep' });
    t = setValue(t, 'repeat', 1, { kind: 'text', text: '' });
    t = setValue(t, 'repeat', 2, { kind: 'text', text: '覆盖' });
    p.translations = [t];
    const decoded = decode(pack(p, 'zh-CN')) as unknown[];
    expect(decoded[4]).toEqual(['默认', null, '', '覆盖']);
  });
  it('rejects malformed UTF-16 rather than aliasing source keys', () => {
    const p = project([source('A', ['\uD800'])]);
    p.translations[0] = setValue(p.translations[0], '\uD800', 'default', { kind: 'keep' });
    expect(() => pack(p, 'zh-CN')).toThrow(/UTF-16/);
  });
});
describe('cross-version migration', () => {
  it('moves only contexts unique on both sides, preserving local values and review stages', () => {
    const old = project(), target = source('renamed', ['extra', 'repeat']);
    const next = project([target]);
    old.sources[0].entries[1].occurrences[0].context = ['unique'];
    target.entries[1].occurrences[2].context = ['unique'];
    let previous = setValue(old.translations[0], 'repeat', 0, { kind: 'text', text: 'move' });
    previous = setValue(previous, 'repeat', 1, { kind: 'text', text: 'ambiguous' });
    old.translations[0] = setValue(previous, 'repeat', 'default', { kind: 'keep' });
    next.translations[0] = setValue(next.translations[0], 'repeat', 'default', { kind: 'text', text: '' });
    entryFor(next.translations[0], 'repeat').stages.default = 3;
    const snapshot = structuredClone([old, next]);
    const result = migrate(old, next, 'zh-CN');
    const confirmed = confirmMigration(old, next, result.plan, target.id, old.sources[0].id)!;
    expect(entryFor(confirmed, 'repeat')).toEqual({ key: 'repeat', default: { kind: 'text', text: '' },
      overrides: { '2': { kind: 'text', text: 'move' } }, stages: { default: 3 } });
    expect([old, next]).toEqual(snapshot);
  });
  it('survives renamed classes and structural code changes via primary identity', () => {
    const old = project(), next = project([source('Obfuscated', undefined, oldPrimary(), h('changed-code'))]);
    function oldPrimary() { return old.sources[0].primaryFingerprint; }
    old.translations[0] = setValue(old.translations[0], 'repeat', 2, { kind: 'text', text: '译文' });
    const result = migrate(old, next, 'zh-CN');
    expect(result.plan.items[0].automatic).toBe(true);
    expect(result.translations[0].classId).toBe(next.sources[0].id);
    expect(entryFor(result.translations[0], 'repeat').overrides['2']).toEqual({ kind: 'text', text: '译文' });
  });
  it('survives collision suffix changes but refuses unresolved identical structures', () => {
    const a = source('A'), b = source('B', undefined, a.primaryFingerprint, h('different'));
    const old = project([a, b]); old.translations[0] = setValue(old.translations[0], 'hello', 'default', { kind: 'keep' });
    const next = project([{ ...a, id: `test:${a.primaryFingerprint}`, className: 'Renamed' }]);
    expect(migrate(old, next, 'zh-CN').plan.items[0].automatic).toBe(true);
    const ambiguous = project([a, { ...a, id: a.id + ':another', className: 'Another' }]);
    ambiguous.translations[0] = old.translations[0];
    const result = migrate(ambiguous, next, 'zh-CN');
    expect(result.plan.items[0].automatic).toBe(false);
    expect(result.plan.items[0].candidates.length).toBeGreaterThan(0);
    expect(result.translations[0].entries).toEqual([]);
    const confirmed = confirmMigration(ambiguous, next, result.plan, next.sources[0].id, a.id)!;
    expect(entryFor(confirmed, 'hello').default).toEqual({ kind: 'keep' });
  });
  it('keeps changed classes pending; confirmation never blindly copies displaced ordinals', () => {
    const old = project(), target = source('new', ['extra', 'hello', 'repeat'], h('new-primary'));
    target.entries.find(e => e.key === 'repeat')!.occurrences.forEach(o => { o.context = ['different']; });
    const next = project([target]);
    old.translations[0] = setValue(old.translations[0], 'repeat', 'default', { kind: 'text', text: '重复' });
    old.translations[0] = setValue(old.translations[0], 'repeat', 2, { kind: 'text', text: '覆盖' });
    const result = migrate(old, next, 'zh-CN');
    expect(result.plan.items[0].candidates.length).toBeLessThanOrEqual(5);
    expect(result.translations[0].entries).toEqual([]);
    const confirmed = confirmMigration(old, next, result.plan, target.id, old.sources[0].id)!;
    expect(entryFor(confirmed, 'repeat').default).toEqual({ kind: 'text', text: '重复' });
    expect(entryFor(confirmed, 'repeat').overrides).toEqual({});
    const again = migrate(old, next, 'zh-CN');
    expect(confirmMigration(old, next, again.plan, target.id, null)).toBeNull();
    expect(again.plan.items[0].decision).toBe('rejected');
    next.manifest.namespace = 'other';
    expect(() => migrate(old, next, 'zh-CN')).toThrow();
  });
});
describe('Paratranz round trips', () => {
  it('applies interleaved edits once without mutating the input or losing sibling overrides', async () => {
    const p = project();
    const { rows, snapshot } = await paratranzExport(p, 'zh-CN');
    const saved = structuredClone(p);
    const changes = [3, 0, 5].map(i => ({ ...rows[i], translation: 'row' + i, stage: 2 }));
    const result = paratranzImport(p, snapshot, changes);
    expect(result.report.applied).toBe(3);
    expect(result.translations[0].entries.map(entry => entry.key)).toEqual(['hello', 'repeat']);
    expect(entryFor(result.translations[0], 'repeat').overrides).toEqual({
      '0': { kind: 'text', text: 'row3' }, '2': { kind: 'text', text: 'row5' },
    });
    expect(p).toEqual(saved);
  });
  it('round trips defaults, overrides, empty values, keep and stages through ZIP', async () => {
    const p = project();
    let t = setValue(p.translations[0], 'hello', 'default', { kind: 'text', text: '' });
    t = setValue(t, 'repeat', 'default', { kind: 'keep' });
    t = setValue(t, 'repeat', 1, { kind: 'text', text: '覆盖' });
    t.manualStatus = 'original'; p.translations = [t];
    const { rows, snapshot } = await paratranzExport(p, 'zh-CN');
    expect(new Set(rows.map(r => r.key)).size).toBe(rows.length);
    const zip = zipSync({ 'strings.json': strToU8(JSON.stringify(rows)) });
    const imported = paratranzImport(p, snapshot, readParatranz(zip));
    expect(imported.report.conflicts).toEqual([]);
    expect(imported.translations[0].manualStatus).toBe('original');
    expect(entryFor(imported.translations[0], 'hello').default).toEqual({ kind: 'text', text: '' });
    expect(entryFor(imported.translations[0], 'repeat').default).toEqual({ kind: 'keep' });
    expect(entryFor(imported.translations[0], 'repeat').overrides['0']).toBeUndefined();
    expect(entryFor(imported.translations[0], 'repeat').overrides['1']).toEqual({ kind: 'text', text: '覆盖' });
  });
  it('performs a three-way merge and reports conflicts, unknown keys and original mismatch', async () => {
    const p = project();
    p.translations[0] = setValue(p.translations[0], 'hello', 'default', { kind: 'text', text: 'base' });
    const { rows, snapshot } = await paratranzExport(p, 'zh-CN');
    p.translations[0] = setValue(p.translations[0], 'hello', 'default', { kind: 'text', text: 'local' });
    rows[0].translation = 'remote'; rows[0].stage = 3;
    const imported = paratranzImport(p, snapshot, [...rows, { ...rows[0], key: 'unknown' }, { ...rows[1], key: rows[1].key + 'x', original: 'wrong' }]);
    expect(imported.report.conflicts).toHaveLength(1);
    expect(entryFor(imported.translations[0], 'hello').default).toEqual({ kind: 'text', text: 'local' });
    const resolved = resolveImport(imported.translations[0], imported.report.conflicts[0], 'incoming');
    expect(entryFor(resolved, 'hello').default).toEqual({ kind: 'text', text: 'remote' });
    expect(entryFor(resolved, 'hello').stages.default).toBe(3);
    expect(imported.report.rejected).toHaveLength(2);
    const mismatch = paratranzImport(p, snapshot, [{ ...rows[1], original: 'bad' }]);
    expect(mismatch.report.rejected[0].reason).toBe('原文不一致');
  });
  it('keeps local review stages when only local text changed; rejects a different language or invalid snapshot slot', async () => {
    const p = project();
    p.translations[0] = setValue(p.translations[0], 'hello', 'default', { kind: 'text', text: 'base' });
    entryFor(p.translations[0], 'hello').stages.default = 3;
    const { rows, snapshot } = await paratranzExport(p, 'zh-CN');
    p.translations[0] = setValue(p.translations[0], 'hello', 'default', { kind: 'text', text: 'local' });
    const result = paratranzImport(p, snapshot, rows);
    expect(result.report.conflicts).toHaveLength(0);
    expect(entryFor(result.translations[0], 'hello').default).toEqual({ kind: 'text', text: 'local' });
    expect(entryFor(result.translations[0], 'hello').stages.default).toBeUndefined();
    expect(() => paratranzImport(p, { ...snapshot, locale: 'ru-RU' }, rows)).toThrow(/语言/);
    const invalid = structuredClone(snapshot); invalid.entries[0].slot = 999;
    expect(() => paratranzImport(p, invalid, rows)).toThrow(/使用点/);
  });
});
