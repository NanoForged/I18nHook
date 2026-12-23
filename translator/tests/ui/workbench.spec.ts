import { test, expect } from '@playwright/test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { project, source } from '../../packages/data/test/fixtures.js';
import { setValue, stableJson } from '../../packages/data/src/index.js';

test('edit, empty/keep/clear, override, manual status, undo/redo, reload and pack', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('/');
  await page.getByText('浏览示例工程', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'RelayDialog', exact: true })).toBeVisible();
  const source = page.getByRole('textbox', { name: '默认译文：Incoming transmission', exact: true });
  await source.fill('新的通讯');
  await source.blur();
  await expect(page.getByText('编辑已保存', { exact: true })).toBeVisible();
  await page.getByLabel('撤销 Ctrl Z', { exact: true }).click();
  await expect(source).toHaveValue('收到通讯');
  await page.getByLabel('重做 Ctrl Shift Z', { exact: true }).click();
  await expect(source).toHaveValue('新的通讯');
  await page.locator('.translation-row').filter({ has: source }).getByText('空译文', { exact: true }).click();
  await expect(source).toHaveValue('');
  await page.locator('.translation-row').filter({ has: source }).getByText('保留原文', { exact: true }).first().click();
  await expect(source).toHaveValue('Incoming transmission');
  await page.locator('.translation-row').filter({ has: source }).getByText('清除', { exact: true }).click();
  await expect(source).toHaveValue('');
  await source.fill('最终通讯'); await source.blur();
  const repeated = page.locator('.translation-row').filter({ has: page.getByRole('textbox', { name: '默认译文：Accept', exact: true }) });
  await repeated.getByRole('button', { name: '3 处使用' }).click();
  await expect(page.getByRole('textbox', { name: '序号 1：Accept', exact: true })).toHaveValue('接听通讯');
  await page.getByRole('textbox', { name: '序号 2：Accept', exact: true }).fill('接受邀请');
  await page.getByRole('textbox', { name: '序号 2：Accept', exact: true }).blur();
  await page.getByLabel('工作状态', { exact: true }).selectOption('complete');
  await expect(page.locator('.status-pill')).toContainText('手动');
  await page.getByLabel('工作状态', { exact: true }).selectOption('auto');
  await expect(page.locator('.status-pill')).toHaveText('修改');
  const downloaded = page.waitForEvent('download');
  await page.getByText('生成语言包', { exact: true }).click();
  expect((await downloaded).suggestedFilename()).toBe('zh-CN.msgpack');
  await page.locator('.table-scroll').evaluate(element => element.scrollTop = 0);
  await page.getByRole('button', { name: 'Incoming transmission', exact: true }).click();
  await page.screenshot({ path: 'artifacts/workbench-light.png', fullPage: true });
  await page.getByLabel('切换深色主题').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.screenshot({ path: 'artifacts/workbench-dark.png', fullPage: true });
  await page.reload();
  await page.getByText('浏览示例工程', { exact: true }).click();
  await expect(page.getByRole('textbox', { name: '默认译文：Incoming transmission', exact: true })).toHaveValue('最终通讯');
  expect(errors).toEqual([]);
});
test('search, next untranslated, all three category trees and narrow layout', async ({ page }) => {
  await page.goto('/'); await page.getByText('浏览示例工程', { exact: true }).click();
  await expect(page.locator('.category')).toHaveCount(3);
  await page.getByRole('textbox', { name: '搜索原文或类名' }).fill('No signal');
  await expect(page.locator('.source-text')).toHaveText('No signal');
  await page.getByRole('textbox', { name: '搜索原文或类名' }).fill('');
  await page.getByText('下一未填项', { exact: true }).click();
  await expect(page.locator('.translation-row.active .source-text')).toHaveText('Decline');
  await page.setViewportSize({ width: 650, height: 850 });
  await page.getByLabel('展开使用上下文', { exact: true }).click();
  await expect(page.getByLabel('工作状态', { exact: true })).toBeVisible();
  await page.getByLabel('收起使用上下文', { exact: true }).click();
  await page.screenshot({ path: 'artifacts/workbench-narrow.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('opens local directories, saves and reopens files, resolves external edits, exchanges files and migrates', async ({ page }) => {
  const temporary = await mkdtemp(path.join(tmpdir(), 'i18nhook-browser-'));
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  async function fixture(name: string, className: string) {
    const root = path.join(temporary, name), data = project([source(className)]);
    for (const folder of ['', 'sources', 'summaries']) await mkdir(path.join(root, folder), { recursive: true });
    await writeFile(path.join(root, 'project.json'), stableJson(data.manifest));
    await writeFile(path.join(root, 'sources/0.json'), stableJson(data.sources[0]));
    await writeFile(path.join(root, 'summaries/0.json'), stableJson({ id: data.sources[0].id,
      entries: data.sources[0].entries.map(entry => ({ key: entry.key, count: entry.occurrences.length })) }));
    return root;
  }
  const original = await fixture('旧版 工程', 'LocalTable');
  const updated = await fixture('新版 工程', 'RenamedTable');
  const translationFile = path.join(original, 'translations/zh-CN/0.json');
  async function diskJson(file: string) {
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  }
  async function open(directory: string) {
    await page.getByText('打开工程', { exact: true }).click();
    await page.getByRole('textbox', { name: '工程目录', exact: true }).fill(directory);
    await page.getByRole('button', { name: '打开目录', exact: true }).click();
  }
  try {
    await page.goto('/');
    await page.getByText('打开本地工程', { exact: true }).click();
    await page.getByRole('textbox', { name: '工程目录', exact: true }).fill(`"${original}"`);
    await page.screenshot({ path: 'artifacts/workbench-local-directory.png', fullPage: true });
    await page.getByRole('button', { name: '打开目录', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'LocalTable', exact: true })).toBeVisible();
    const hello = page.getByRole('textbox', { name: '默认译文：hello', exact: true });
    await hello.fill('本地译文'); await hello.blur();
    await expect.poll(async () => (await diskJson(translationFile))?.entries[0]?.default?.text).toBe('本地译文');
    await page.reload();
    await open(original);
    await expect(hello).toHaveValue('本地译文');

    const saved = JSON.parse(await readFile(translationFile, 'utf8'));
    await writeFile(translationFile, stableJson(setValue(saved, 'hello', 'default', { kind: 'text', text: '外部译文' })));
    await expect(page.getByRole('heading', { name: /文件在外部发生了修改/ })).toBeVisible({ timeout: 10_000 });
    await page.getByText('使用磁盘版本', { exact: true }).click();
    await expect(hello).toHaveValue('外部译文');

    await page.getByText('Paratranz', { exact: true }).click();
    const downloadEvent = page.waitForEvent('download');
    await page.getByText('导出词条', { exact: true }).click();
    const exported = await downloadEvent;
    const terms = JSON.parse(await readFile((await exported.path())!, 'utf8'));
    const repeated = terms.find((row: { original: string }) => row.original === 'repeat');
    repeated.translation = '平台译文'; repeated.stage = 1;
    const chooser = page.waitForEvent('filechooser');
    await page.getByText('选择文件', { exact: true }).click();
    await (await chooser).setFiles({ name: 'returned.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(terms)) });
    await expect(page.getByRole('textbox', { name: '默认译文：repeat', exact: true })).toHaveValue('平台译文');
    await expect.poll(async () => (await diskJson(path.join(original, 'exchange/zh-CN/import-report.json')))?.applied).toBe(terms.length);

    const packed = page.waitForEvent('download');
    await page.getByText('生成语言包', { exact: true }).click();
    expect((await readFile((await (await packed).path())!)).length).toBeGreaterThan(0);

    await open(updated);
    await expect(page.getByRole('heading', { name: 'RenamedTable', exact: true })).toBeVisible();
    await page.getByText('迁移译文', { exact: true }).click();
    await page.getByRole('textbox', { name: '工程目录', exact: true }).fill(original);
    await page.getByRole('button', { name: '打开目录', exact: true }).click();
    await expect(hello).toHaveValue('外部译文');
    await expect(page.getByRole('textbox', { name: '默认译文：repeat', exact: true })).toHaveValue('平台译文');
    await expect.poll(async () => (await diskJson(path.join(updated, 'migration/zh-CN/session.json')))?.oldProjectPath).toBe(original);

    await page.locator('.locale-button').click();
    await page.getByPlaceholder('zh-CN').fill('fr');
    await page.getByText('打开此语言', { exact: true }).click();
    await expect(hello).toHaveValue('');
    await hello.fill('bonjour'); await hello.blur();
    await expect.poll(async () => (await diskJson(path.join(updated, 'translations/fr/0.json')))?.locale).toBe('fr');
    await page.screenshot({ path: 'artifacts/workbench-local-project.png', fullPage: true });
    expect(errors).toEqual([]);
  } finally {
    await page.goto('about:blank');
    await rm(temporary, { recursive: true, force: true });
  }
});
