import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const temp = path.join(root, 'benchmarks/build/tmp');
await mkdir(temp, { recursive: true });
await mkdir(path.join(root, 'artifacts'), { recursive: true });
const mode = process.argv[2] ?? 'lookup';
if (!['lookup', 'load', 'footprint'].includes(mode)) throw new Error('Use lookup, load or footprint');
const base = ['-Dfile.encoding=UTF-8', `-Djava.io.tmpdir=${temp}`, '-cp', path.join(root, 'benchmarks/build/install/benchmarks/lib/*')];
let args;
if (mode === 'footprint') args = [...base, '-Djol.magicFieldOffset=true', 'io.github.nanoforged.i18nhook.bench.TableFootprint'];
else {
  const output = path.join(root, `artifacts/${mode}-jmh-final`);
  console.log(`JMH log: ${output}.log`);
  args = [...base, 'org.openjdk.jmh.Main', 'LookupBenchmark',
    ...(mode === 'lookup' ? ['-e', 'loadPack'] : ['-e', 'immutableIndex', '-e', 'hashMaps', '-p', 'scenario=defaultHit', '-bm', 'avgt', '-tu', 'ms']),
    '-wi', '3', '-i', '5', '-w', '1s', '-r', '1s', '-f', '2', '-t', '1',
    '-jvmArgs', '-Xms512m -Xmx512m', '-prof', 'gc', '-rf', 'json', '-rff', output + '.json', '-o', output + '.log'];
}
const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
const footprintOutput = [];
const child = spawn(java, args, { cwd: root, stdio: mode === 'footprint' ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  env: { ...process.env, TMP: temp, TEMP: temp, TMPDIR: temp } });
if (mode === 'footprint') {
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => {
    footprintOutput.push(data);
    (stream === child.stdout ? process.stdout : process.stderr).write(data);
  });
}
child.on('error', error => { console.error(error); process.exitCode = 1; });
child.on('exit', async code => {
  process.exitCode = code ?? 1;
  if (code === 0 && mode === 'footprint') {
    const text = Buffer.concat(footprintOutput).toString('utf8');
    await writeFile(path.join(root, 'artifacts/footprint-final.txt'), text);
    const metrics = Object.fromEntries(text.split(/\r?\n/).flatMap(line => {
      const match = /^(languagePack|immutableTable|hashMapTable|classes|keys|overrides),(\d+)$/.exec(line);
      return match ? [[match[1], Number(match[2])]] : [];
    }));
    await writeFile(path.join(root, 'artifacts/footprint-final.json'), JSON.stringify(metrics, null, 2) + '\n');
  }
  if (code === 0 && mode !== 'footprint') {
    const results = JSON.parse(await readFile(path.join(root, `artifacts/${mode}-jmh-final.json`), 'utf8'));
    console.table(results.map(row => ({ method: row.benchmark.split('.').pop(), scenario: row.params.scenario,
      score: row.primaryMetric.score, error: row.primaryMetric.scoreError, unit: row.primaryMetric.scoreUnit,
      allocation: row.secondaryMetrics['gc.alloc.rate.norm']?.score })));
  }
});
