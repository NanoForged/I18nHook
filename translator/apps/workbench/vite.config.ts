import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { createApi } from './server/api.js';
export default defineConfig({
  plugins: [react(), {
    name: 'i18nhook-local-projects',
    configureServer(server) { server.middlewares.use(createApi()); },
    configurePreviewServer(server) { server.middlewares.use(createApi()); },
  }], clearScreen: false,
  resolve: { alias: { '@i18nhook/data': fileURLToPath(new URL('../../packages/data/src/index.ts', import.meta.url)) } },
  server: { port: 1420, strictPort: true, host: '127.0.0.1' },
  preview: { port: 1420, strictPort: true, host: '127.0.0.1' },
  build: { target: 'es2022', outDir: 'dist/client' },
});
