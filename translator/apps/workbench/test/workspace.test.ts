import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { project } from '../../../packages/data/test/fixtures.js';
import { setValue, stableJson } from '@i18nhook/data';
import type { Document, ExternalConflict } from '../src/workspace';

const fetchLocal = vi.fn();
vi.stubGlobal('fetch', fetchLocal);
const { Workspace } = await import('../src/workspace');
let disk: Document;
let version: number;
beforeEach(() => {
  disk = { text: null, revision: null, conflict: false }; version = 0;
  fetchLocal.mockImplementation(async (route: string, options: RequestInit) => {
    expect(options.method).toBe('POST');
    expect(options.headers).toEqual({ 'Content-Type': 'application/json', 'X-I18nHook-Client': 'workbench' });
    const args = JSON.parse(String(options.body));
    let result: Document;
    if (route === '/api/document/read') result = structuredClone(disk);
    else if (route === '/api/document/save') {
      if (args.expected !== disk.revision) result = { ...disk, conflict: true };
      else {
        disk = { text: String(args.text), revision: 'revision-' + ++version, conflict: false };
        result = structuredClone(disk);
      }
    } else {
      throw new Error('Unexpected local route ' + route);
    }
    return { ok: true, json: async () => result };
  });
});
it('reports errors returned by the local service', async () => {
  fetchLocal.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ error: '工程尚未打开' }) });
  await expect(Workspace.open('missing-project', 'zh-CN')).rejects.toThrow('工程尚未打开');
});
afterEach(() => vi.clearAllMocks());
function workspace() {
  const p = project(), source = p.sources[0];
  const result = new Workspace('E:/test-project', p.manifest, 'zh-CN');
  result.sources.set(source.id, source);
  result.summaries.set(source.id, { id: source.id, entries: source.entries.map(e => ({ key: e.key, count: e.occurrences.length })) });
  result.translations.set(source.id, p.translations[0]);
  return { result, source, initial: p.translations[0] };
}
it('blocks conflicting writes and packing, then saves the reviewed local value and reopens it', async () => {
  const { result, source, initial } = workspace();
  await result.save(initial);
  const remote = setValue(initial, 'hello', 'default', { kind: 'text', text: 'external' });
  disk = { text: stableJson(remote), revision: 'external-1', conflict: false };
  const conflicts: ExternalConflict[] = [];
  result.onConflict = c => conflicts.push(c);
  const local = setValue(initial, 'hello', 'default', { kind: 'text', text: 'local' });
  await result.save(local);
  expect(conflicts).toHaveLength(1);
  expect(disk.text).toBe(stableJson(remote));
  await expect(result.pack()).rejects.toThrow(/冲突/);
  await result.resolveExternal(conflicts[0], 'local');
  await result.flush();
  expect(JSON.parse(disk.text!).entries[0].default.text).toBe('local');
  const reopened = await result.read(result.translationPath(source.id));
  expect(JSON.parse(reopened.text!).classId).toBe(source.id);
});
it('refreshes a changed conflict and rejects remote files for a different class', async () => {
  const { result, source, initial } = workspace();
  await result.save(initial);
  disk = { text: stableJson(initial), revision: 'external-1', conflict: false };
  const conflicts: ExternalConflict[] = [];
  result.onConflict = c => conflicts.push(c);
  await result.checkExternal(source.id);
  disk = { text: stableJson({ ...initial, classId: 'wrong-class' }), revision: 'external-2', conflict: false };
  await expect(result.resolveExternal(conflicts[0], 'local')).rejects.toThrow(/再次发生变化/);
  expect(conflicts).toHaveLength(2);
  await expect(result.resolveExternal(conflicts[1], 'remote')).rejects.toThrow(/类身份/);
  expect(result.translations.has('wrong-class')).toBe(false);
  expect(disk.revision).toBe('external-2');
  await expect(result.flush()).rejects.toThrow(/冲突/);
});
