import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const temp = fileURLToPath(new URL('../.tmp/', import.meta.url));
mkdirSync(temp, { recursive: true });
const command = process.argv[2], args = process.argv.slice(3);
const result = spawnSync(process.execPath, [command, ...args], {
  cwd: process.cwd(), stdio: 'inherit', env: { ...process.env, TMP: temp, TEMP: temp, TMPDIR: temp },
});
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
