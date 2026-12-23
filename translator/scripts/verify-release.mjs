import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { unzipSync } from 'fflate';

const root = fileURLToPath(new URL('../../', import.meta.url));
const version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
const name = `I18nHook-${version}`;
const release = path.join(root, 'dist', name);
const integration = JSON.parse(await readFile(path.join(root, 'artifacts/integration-latest.json'), 'utf8'));
const java = process.env.JAVA_HOME
  ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
function run(command, args) {
  if (command === java) args = ['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8', ...args];
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout || result.error?.message);
  return result.stdout.replaceAll('\r\n', '\n');
}
const cli = path.join(release, 'data/i18nhook-data.mjs');
assert.match(run(process.execPath, [cli, '--help']), /I18nHook data CLI/);
const pack = path.join(root, 'artifacts/release-smoke.msgpack');
run(process.execPath, [cli, 'pack', '--project', path.join(integration.output, 'catalog'),
  '--locale', 'zh-CN', '--output', pack]);
assert.deepEqual(await readFile(pack), await readFile(path.join(integration.output, 'zh-CN.msgpack')));
const tools = path.join(release, 'java/i18nhook-tools.jar');
assert.match(run(java, ['-jar', tools, '--help']), /extract/);
const hooked = path.join(root, 'artifacts/release-smoke.jar');
run(java, ['-jar', tools, 'instrument', '--input', path.join(integration.output, 'original.jar'),
  '--project', path.join(integration.output, 'catalog'), '--output', hooked]);
const output = run(java, ['-Xverify:all', '-cp',
  [hooked, path.join(integration.output, 'classes'), path.join(release, 'java/i18nhook-runtime.jar')].join(path.delimiter),
  'Host', pack]);
assert.equal(output, integration.translatedOutput);

// Run a copied workbench outside the npm workspace to catch accidental runtime dependencies.
const smoke = await mkdtemp(path.join(root, 'artifacts/release-workbench-'));
let web;
try {
  await cp(path.join(release, 'web'), path.join(smoke, 'web'), { recursive: true });
  await cp(path.join(integration.output, 'catalog'), path.join(smoke, 'catalog'), { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(smoke, 'catalog/project.json'), 'utf8'));
  let errors = '';
  web = spawn(process.execPath, ['web/server.mjs'], { cwd: smoke, env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  web.stderr.on('data', bytes => { errors += bytes.toString(); });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Workbench startup timed out: ${errors}`)), 15_000);
    let output = '';
    web.stdout.on('data', bytes => {
      output += bytes.toString();
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) { clearTimeout(timer); resolve(match[0]); }
    });
    web.once('error', error => { clearTimeout(timer); reject(error); });
    web.once('exit', code => { clearTimeout(timer); reject(new Error(`Workbench exited (${code}): ${errors}`)); });
  });
  const page = await fetch(url);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /I18nHook/);
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)];
  assert(assets.length >= 2, 'Built JavaScript and CSS were not referenced');
  for (const [, asset] of assets) assert.equal((await fetch(url + asset)).status, 200);
  const post = async (route, body) => {
    const response = await fetch(url + '/api/' + route, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-I18nHook-Client': 'workbench', Origin: url },
      body: JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, 200, result.error);
    return result;
  };
  const opened = await post('project/open', { path: path.join(smoke, 'catalog') });
  const relative = `translations/zh-CN/${manifest.classes[0].translationFile}`;
  const previous = await post('document/read', { root: opened.root, relative });
  const translation = JSON.parse(previous.text);
  translation.manualStatus = 'complete';
  const text = JSON.stringify(translation);
  const saved = await post('document/save', { root: opened.root, relative, text, expected: previous.revision });
  assert.equal(saved.conflict, false);
  assert.equal(await readFile(path.join(opened.root, relative), 'utf8'), text);
  const conflict = await post('document/save', { root: opened.root, relative, text: previous.text, expected: previous.revision });
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.text, text);
  assert.equal((await post('project/open', { path: opened.root })).root, opened.root);
} finally {
  if (web && web.exitCode === null) {
    const exited = new Promise(resolve => web.once('exit', resolve));
    web.kill();
    await exited;
  }
  await rm(smoke, { recursive: true, force: true });
}

const sums = await readFile(path.join(release, 'SHA256SUMS.txt'));
const files = sums.toString('utf8').trim().split('\n');
const archive = unzipSync(await readFile(path.join(root, 'dist', name + '.zip')));
assert(!Object.keys(archive).some(file => /\.(exe|msi|rs)$/i.test(file)), 'Unexpected native application in the release');
for (const line of files) {
  assert.match(line, /^[a-f0-9]{64} {2}.+$/);
  const relative = line.slice(66);
  assert(!path.isAbsolute(relative) && !relative.split('/').includes('..'), 'Unsafe release path');
  const bytes = await readFile(path.join(release, relative));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), line.slice(0, 64), relative);
  assert.deepEqual(Buffer.from(archive[`${name}/${relative}`] ?? []), bytes, relative);
}
assert.equal(Object.keys(archive).length, files.length + 1);
assert.deepEqual(Buffer.from(archive[`${name}/SHA256SUMS.txt`]), sums);
const report = { standaloneWorkbench: true, localFileSave: true, externalEditConflict: true,
  standaloneCli: true, javaCli: true, translatedOutput: output,
  jvmVerification: true, checksumFiles: files.length, archiveFiles: Object.keys(archive).length };
await writeFile(path.join(root, 'artifacts/release-check.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
