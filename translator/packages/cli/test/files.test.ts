import { it, expect } from 'vitest';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { atomic, digest, within } from '../src/files.js';
it('atomically saves/reopens and rejects a stale revision without overwriting external changes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'i18nhook-'));
  try {
    const file = path.join(root, 'translations', 'zh-CN', 'a.json');
    await atomic(file, '{"value":""}', null);
    expect(await readFile(file, 'utf8')).toBe('{"value":""}');
    const revision = digest(await readFile(file));
    await writeFile(file, 'external');
    await expect(atomic(file, 'local', revision)).rejects.toThrow(/External edit/);
    expect(await readFile(file, 'utf8')).toBe('external');
    await expect(within(root, '../escape')).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});
