import { afterEach, beforeEach, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { project } from '../../../packages/data/test/fixtures.js';
import { LocalWorkspace } from '../server/workspace.js';
import { createApi } from '../server/api.js';

let temporary: string, root: string, workspace: LocalWorkspace;
let server: Server | undefined;
beforeEach(async () => {
  temporary = await mkdtemp(path.join(tmpdir(), 'i18nhook-local-'));
  root = path.join(temporary, '工程 with spaces');
  await mkdir(root);
  await writeFile(path.join(root, 'project.json'), JSON.stringify(project().manifest));
  root = await realpath(root);
  workspace = new LocalWorkspace();
});
afterEach(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    server = undefined;
  }
  await rm(temporary, { recursive: true, force: true });
});

it('opens quoted paths, creates and atomically replaces files, and preserves external changes', async () => {
  expect((await workspace.open(`"${root}"`)).root).toBe(root);
  const relative = 'translations/zh-CN/table.json';
  expect(await workspace.read(root, relative)).toEqual({ text: null, revision: null, conflict: false });
  const first = await workspace.save(root, relative, '第一份', null);
  expect(first.revision).toMatch(/^[a-f0-9]{64}$/);
  const second = await workspace.save(root, relative, '第二份', first.revision);
  expect(second.conflict).toBe(false);
  await writeFile(path.join(root, relative), '外部编辑');
  const conflict = await workspace.save(root, relative, '本地编辑', second.revision);
  expect(conflict).toMatchObject({ text: '外部编辑', conflict: true });
  expect(await readFile(path.join(root, relative), 'utf8')).toBe('外部编辑');
  const resolved = await workspace.save(root, relative, '确认后的编辑', conflict.revision);
  expect(resolved.conflict).toBe(false);
  expect(await workspace.read(root, relative)).toEqual(resolved);
  expect(await readdir(path.dirname(path.join(root, relative)))).toEqual(['table.json']);
  await expect(workspace.save(root, 'sources/0.json', 'overwrite', null)).rejects.toThrow(/只能编辑/);
});

it('serializes competing saves from separate tabs and keeps one as a conflict', async () => {
  await workspace.open(root);
  const results = await Promise.all([
    workspace.save(root, 'translations/zh-CN/0.json', 'first tab', null),
    workspace.save(root, 'translations/zh-CN/0.json', 'second tab', null),
  ]);
  expect(results.map(result => result.conflict)).toEqual([false, true]);
  expect(await readFile(path.join(root, 'translations/zh-CN/0.json'), 'utf8')).toBe('first tab');
});

it('rejects unopened roots, parent paths, absolute paths and links out of editable directories', async () => {
  await expect(workspace.read(root, 'project.json')).rejects.toThrow(/尚未打开/);
  await workspace.open(root);
  for (const relative of ['../outside', 'translations/../project.json', '/absolute', 'C:\\absolute', 'translations/zh-CN/a.json:stream'])
    await expect(workspace.read(root, relative)).rejects.toThrow(/路径无效/);
  const outside = path.join(temporary, 'outside');
  await mkdir(outside);
  await symlink(outside, path.join(root, 'translations'), process.platform === 'win32' ? 'junction' : 'dir');
  await expect(workspace.save(root, 'translations/zh-CN/0.json', 'escape', null)).rejects.toThrow(/符号链接/);
  await expect(workspace.read(root, 'translations/secret.json')).rejects.toThrow(/符号链接/);
  await rm(path.join(root, 'translations'));
  const sources = path.join(root, 'sources');
  await mkdir(sources);
  await symlink(sources, path.join(root, 'exchange'), process.platform === 'win32' ? 'junction' : 'dir');
  await expect(workspace.save(root, 'exchange/snapshot.json', 'overwrite source', null)).rejects.toThrow(/符号链接/);
});

it('serves the local JSON API and rejects cross-site requests, unknown methods and malformed payloads', async () => {
  const api = createApi();
  server = createServer((request, response) => { void api(request, response, () => { response.writeHead(404); response.end(); }); });
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Server did not bind');
  const url = `http://127.0.0.1:${address.port}`;
  const headers = { 'Content-Type': 'application/json', 'X-I18nHook-Client': 'workbench', Origin: url };
  const post = (route: string, body: unknown, extra = {}) =>
    fetch(url + route, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) });
  const opened = await post('/api/project/open', { path: root });
  expect(opened.status).toBe(200);
  expect((await opened.json()).manifest.namespace).toBe('test');
  const saved = await post('/api/document/save', { root, relative: 'exchange/snapshot.json', text: '{}', expected: null });
  expect(saved.status).toBe(200);
  const loaded = await post('/api/document/read', { root, relative: 'exchange/snapshot.json' });
  expect(await loaded.json()).toEqual(await saved.json());
  expect((await post('/api/project/open', { path: root }, { Origin: 'https://example.com' })).status).toBe(403);
  expect((await post('/api/project/open', { path: root }, { 'X-I18nHook-Client': '' })).status).toBe(403);
  expect((await fetch(url + '/api/project/open', { headers })).status).toBe(405);
  expect((await post('/api/missing', {})).status).toBe(404);
  expect((await post('/api/document/save', { root, relative: 'exchange/snapshot.json', text: 'missing expected' })).status).toBe(400);
  expect((await post('/api/project/open', { path: temporary })).status).toBe(400);
});
