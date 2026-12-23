import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { setValue, stableJson } from '../packages/data/dist/index.js';
import { loadProject, saveTranslations } from '../packages/cli/dist/files.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const output = path.join(root, 'artifacts', 'integration-' + Date.now());
await mkdir(path.join(output, 'classes'), { recursive: true });
const run = (command, args) => {
  if (command === 'java') args = ['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8', ...args];
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')}\n${result.stderr}\n${result.stdout}`);
  return result.stdout.replaceAll('\r\n', '\n');
};
const runtime = path.join(root, 'runtime/build/libs/i18nhook-runtime-0.1.0-SNAPSHOT.jar');
const tools = path.join(root, 'tools/build/libs/i18nhook-tools-0.1.0-SNAPSHOT.jar');
const original = path.join(output, 'original.jar'), hooked = path.join(output, 'hooked.jar');
const catalog = path.join(output, 'catalog'), languagePack = path.join(output, 'zh-CN.msgpack');
run('javac', ['--release', '17', '-encoding', 'UTF-8', '-d', path.join(output, 'classes'), 'examples/demo/Greeter.java']);
run('jar', ['--create', '--file', original, '--date=2020-01-01T00:00:00Z', '-C', path.join(output, 'classes'), '.']);
run('java', ['-jar', tools, 'extract', '--input', original, '--project', catalog, '--namespace', 'example.greeter']);
const project = await loadProject(catalog, 'zh-CN');
let translation = project.translations[0];
for (const [key, text] of [['Hello, ', '你好，'], ['!', '！'], ['Accept', '接受']])
  translation = setValue(translation, key, 'default', { kind: 'text', text });
translation = setValue(translation, 'Accept', 1, { kind: 'text', text: '' });
await saveTranslations(project, [translation]);
const cli = path.join(root, 'translator/packages/cli/dist/main.js');
run(process.execPath, [cli, 'pack', '--project', catalog, '--locale', 'zh-CN', '--output', languagePack]);
run(process.execPath, [cli, 'paratranz-export', '--project', catalog, '--locale', 'zh-CN', '--output', path.join(output, 'paratranz.json')]);
run(process.execPath, [cli, 'paratranz-import', '--project', catalog, '--locale', 'zh-CN', '--input', path.join(output, 'paratranz.json')]);
run('java', ['-jar', tools, 'instrument', '--input', original, '--project', catalog, '--output', hooked]);
const empty = run('java', ['-Xverify:all', '-cp', hooked + path.delimiter + runtime, 'Greeter']);
assert.equal(empty, 'Hello, Ada!\nAccept\nAccept\n');
run('javac', ['--release', '17', '-encoding', 'UTF-8', '-cp', runtime + path.delimiter + hooked,
  '-d', path.join(output, 'classes'), 'examples/demo/Host.java']);
// Host's class directory also contains original Greeter; put hooked JAR first.
const actual = run('java', ['-Xverify:all', '-cp', [hooked, path.join(output, 'classes'), runtime].join(path.delimiter), 'Host', languagePack]);
assert.equal(actual, '你好，Ada！\n接受\n\n');
const again = path.join(output, 'again.jar');
run('java', ['-jar', tools, 'instrument', '--input', hooked, '--project', catalog, '--output', again]);
assert.deepEqual(await readFile(again), await readFile(hooked));
const second = path.join(output, 'second.jar');
run('java', ['-jar', tools, 'instrument', '--input', original, '--project', catalog, '--output', second]);
assert.deepEqual(await readFile(second), await readFile(hooked));
const report = { originalOutput: empty, translatedOutput: actual, packBytes: (await readFile(languagePack)).length,
  deterministic: true, idempotent: true, jvmVerification: true, output };
await writeFile(path.join(output, 'report.json'), stableJson(report));
await writeFile(path.join(root, 'artifacts/integration-latest.json'), stableJson(report));
console.log(stableJson(report));
