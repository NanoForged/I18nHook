import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApi } from './api.js';

const client = fileURLToPath(new URL('./client/', import.meta.url));
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2',
};
const api = createApi();
const server = createServer((request, response) => {
  void api(request, response, () => {
    void (async () => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405); response.end(); return;
      }
      try {
        const relative = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname).slice(1) || 'index.html';
        if (relative.split(/[\\/]/).some(part => part === '..' || part.includes(':') || part.includes('\0')))
          throw new Error('Invalid asset path');
        const file = path.resolve(client, relative);
        if (!file.startsWith(client)) throw new Error('Invalid asset path');
        const bytes = await readFile(file);
        response.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream',
          'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
        response.end(request.method === 'HEAD' ? undefined : bytes);
      } catch {
        response.writeHead(404); response.end('Not found');
      }
    })();
  });
});
const port = Number(process.env.PORT ?? 1420);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be an integer between 0 and 65535');
server.on('error', error => { console.error(`无法启动本地工作台: ${error.message}`); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => {
  const address = server.address();
  if (!address || typeof address === 'string') return;
  const url = `http://127.0.0.1:${address.port}`;
  console.log(`I18nHook 翻译工作台: ${url}\n按 Ctrl+C 停止服务。`);
  if (process.argv.includes('--open')) {
    const command = process.platform === 'win32' ? 'rundll32' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
    const browser = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    browser.on('error', () => console.log(`请在浏览器打开 ${url}`));
    browser.unref();
  }
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => { server.close(); server.closeIdleConnections(); });
}
