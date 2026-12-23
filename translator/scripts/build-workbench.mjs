import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

await build({
  entryPoints: [fileURLToPath(new URL('../apps/workbench/server/main.ts', import.meta.url))],
  outfile: fileURLToPath(new URL('../apps/workbench/dist/server.mjs', import.meta.url)),
  alias: { '@i18nhook/data': fileURLToPath(new URL('../packages/data/src/index.ts', import.meta.url)) },
  bundle: true, platform: 'node', format: 'esm', target: 'node22', legalComments: 'eof',
});
