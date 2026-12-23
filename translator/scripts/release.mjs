import { build } from 'esbuild';
import { zipSync, unzipSync } from 'fflate';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const workspace = fileURLToPath(new URL('../', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const version = JSON.parse(await readFile(path.join(workspace, 'package.json'), 'utf8')).version;
const name = `I18nHook-${version}`;
const output = path.join(root, 'dist', name);
if (path.dirname(output) !== path.join(root, 'dist')) throw new Error('Invalid release directory');
const list = async directory => readdir(directory, { withFileTypes: true }).catch(e => {
  if (e.code === 'ENOENT') return []; throw e;
});
await readFile(path.join(workspace, 'apps/workbench/dist/server.mjs'));
await readFile(path.join(workspace, 'apps/workbench/dist/client/index.html'));
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const copy = async (source, target) => {
  const destination = path.join(output, target);
  await mkdir(path.dirname(destination), { recursive: true });
  await cp(path.join(root, source), destination, { recursive: true, force: true });
};
await copy('runtime/build/libs/i18nhook-runtime-0.1.0-SNAPSHOT.jar', 'java/i18nhook-runtime.jar');
await copy('tools/build/libs/i18nhook-tools-0.1.0-SNAPSHOT.jar', 'java/i18nhook-tools.jar');
await copy('translator/apps/workbench/dist/server.mjs', 'web/server.mjs');
await copy('translator/apps/workbench/dist/client', 'web/client');
await writeFile(path.join(output, 'package.json'), JSON.stringify({
  name: 'i18nhook-local', version, private: true, type: 'module',
  engines: { node: '>=22.12.0' }, scripts: { start: 'node web/server.mjs --open' },
}, null, 2) + '\n');
await copy('README.md', 'README.md');
await copy('docs', 'docs');
await copy('contracts', 'contracts');
await copy('examples', 'examples');
await mkdir(path.join(output, 'data'), { recursive: true });
await build({ entryPoints: [path.join(workspace, 'packages/cli/src/main.ts')], bundle: true,
  outfile: path.join(output, 'data/i18nhook-data.mjs'), platform: 'node', format: 'esm',
  target: 'node22', legalComments: 'eof' });
await writeFile(path.join(output, 'data/README.txt'),
  'Requires Node.js 22+. No npm install needed.\nnode i18nhook-data.mjs --help\n\n' +
  'Java tools: java -jar ../java/i18nhook-tools.jar --help\n' +
  'Run npm start from the release root to open the local workbench without Java.\n');
// Publishable shared package, retaining its declarations and ordinary dependency metadata.
if (!process.env.npm_execpath) throw new Error('Run this script through npm run release');
const packed = spawnSync(process.execPath, [process.env.npm_execpath, 'pack', './packages/data',
  '--pack-destination', path.join(output, 'data'), '--ignore-scripts'],
  { cwd: workspace, encoding: 'utf8' });
if (packed.status !== 0) throw new Error(packed.stderr || 'npm pack failed');

// Collect npm dependency licenses and the Java dependencies in the shaded JARs.
const licenseOutput = path.join(output, 'third-party');
await mkdir(licenseOutput, { recursive: true });
const notices = [];
async function licenses(directory, label) {
  for (const file of await list(directory)) {
    if (!/^(licen[cs]e|copying|notice|copyright|ofl)([._-]|$)/i.test(file.name)) continue;
    const destination = path.join(licenseOutput, label, file.name);
    await mkdir(path.dirname(destination), { recursive: true });
    await cp(path.join(directory, file.name), destination, { recursive: true });
  }
}
const lock = JSON.parse(await readFile(path.join(workspace, 'package-lock.json'), 'utf8'));
for (const [relative, pkg] of Object.entries(lock.packages)) {
  if (!relative.includes('node_modules/') || pkg.link) continue;
  const directory = path.join(workspace, relative);
  const manifest = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8').catch(() => '{}'));
  if (!manifest.name) continue;
  const label = `npm/${manifest.name.replaceAll('/', '_')}-${manifest.version}`;
  notices.push(`npm ${manifest.name}@${manifest.version}: ${manifest.license ?? pkg.license ?? 'see package license'}`);
  await licenses(directory, label);
}
const gradleCaches = [path.join(root, '.gradle-user-home'), process.env.GRADLE_USER_HOME ?? path.join(homedir(), '.gradle')];
for (const [group, artifact, ver] of [
  ['org.msgpack', 'msgpack-core', '0.9.12'], ['org.ow2.asm', 'asm', '9.11.1'],
  ['org.ow2.asm', 'asm-tree', '9.11.1'], ['org.ow2.asm', 'asm-util', '9.11.1'],
  ['org.ow2.asm', 'asm-analysis', '9.11.1'], ['com.google.code.gson', 'gson', '2.13.2'],
  ['info.picocli', 'picocli', '4.7.7'],
]) {
  const isNotice = /(^|\/)(licen[cs]e|notice)([._-]|$)/i;
  findJar: for (const cache of gradleCaches) {
    const base = path.join(cache, 'caches/modules-2/files-2.1', group, artifact, ver);
    for (const hash of await list(base)) if (hash.isDirectory()) {
      const directory = path.join(base, hash.name);
      const file = (await list(directory)).find(item => item.name === `${artifact}-${ver}.jar`);
      if (!file) continue;
      const bundled = unzipSync(await readFile(path.join(directory, file.name)), { filter: item => isNotice.test(item.name) });
      for (const [entry, bytes] of Object.entries(bundled)) {
        const safe = entry.split('/').filter(p => p && p !== '..').join('_');
        const target = path.join(licenseOutput, 'java', `${artifact}-${ver}`, safe);
        await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, bytes);
      }
      const reference = Object.keys(bundled).length ? ` (third-party/java/${artifact}-${ver})` : '';
      notices.push(`Java ${group}:${artifact}:${ver}${reference}`);
      break findJar;
    }
  }
}
await writeFile(path.join(licenseOutput, 'DEPENDENCIES.txt'), notices.sort().join('\n') + '\n');
await writeFile(path.join(output, 'START-HERE.txt'),
  `I18nHook ${version}\n\n` +
  'Local workbench: npm start (no npm install needed)\nOpen http://127.0.0.1:1420 and paste a project directory.\n' +
  `Java CLI: java -jar java/i18nhook-tools.jar --help\n` +
  'Data CLI: node data/i18nhook-data.mjs --help\n\n' +
  'The workbench and data CLI require Node.js 22.12+. Java tools require Java 17.\n' +
  'See docs/translator.md and docs/integration.md. Source-build paths in README refer to the repository.\n');

async function files(directory, prefix = '') {
  const result = [];
  for (const item of (await list(directory)).sort((a, b) => a.name < b.name ? -1 : 1)) {
    const relative = prefix + item.name;
    if (item.isDirectory()) result.push(...await files(path.join(directory, item.name), relative + '/'));
    else result.push([relative, await readFile(path.join(directory, item.name))]);
  }
  return result;
}
const entries = (await files(output)).filter(([p]) => p !== 'SHA256SUMS.txt');
const sums = entries.map(([p, bytes]) => createHash('sha256').update(bytes).digest('hex') + '  ' + p).join('\n') + '\n';
await writeFile(path.join(output, 'SHA256SUMS.txt'), sums);
entries.push(['SHA256SUMS.txt', Buffer.from(sums)]);
const zip = Object.fromEntries(entries.map(([p, bytes]) => [
  `${name}/${p}`, [bytes, { mtime: new Date('1980-01-01T00:00:00Z') }],
]));
const archive = path.join(root, 'dist', name + '.zip');
await writeFile(archive, zipSync(zip, { level: 6 }));
console.log(`Release folder: ${output}\nRelease ZIP: ${archive}`);
