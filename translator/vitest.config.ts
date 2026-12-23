import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  resolve: { alias: { '@i18nhook/data': fileURLToPath(new URL('./packages/data/src/index.ts', import.meta.url)) } },
  test: { include: ['packages/**/*.test.ts', 'apps/workbench/test/**/*.test.ts'], maxWorkers: 2 },
});
