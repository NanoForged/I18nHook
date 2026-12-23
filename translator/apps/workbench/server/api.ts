import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { LocalWorkspace } from './workspace.js';

const project = z.object({ path: z.string().min(1) }).strict();
const read = z.object({ root: z.string().min(1), relative: z.string().min(1) }).strict();
const save = read.extend({ text: z.string(), expected: z.string().nullable() }).strict();
const bodyLimit = 128 * 1024 * 1024;

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

export function createApi() {
  const workspace = new LocalWorkspace();
  return async (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    const route = request.url?.split('?')[0] ?? '';
    if (!route.startsWith('/api/')) { next(); return; }
    const host = request.headers.host;
    const port = request.socket.localPort;
    if (![ `127.0.0.1:${port}`, `localhost:${port}` ].includes(host ?? '') ||
      (request.headers.origin !== undefined && request.headers.origin !== `http://${host}`) ||
      request.headers['sec-fetch-site'] === 'cross-site' ||
      request.headers['x-i18nhook-client'] !== 'workbench') {
      json(response, 403, { error: '仅允许本地工作台访问工程文件' }); return;
    }
    if (request.method !== 'POST') { json(response, 405, { error: '请使用 POST 请求' }); return; }
    if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
      json(response, 415, { error: '请求需要 JSON 内容' }); return;
    }
    if (!['/api/project/open', '/api/document/read', '/api/document/save'].includes(route)) {
      json(response, 404, { error: '未知工作台接口' }); return;
    }
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > bodyLimit) { json(response, 413, { error: '请求超过 128 MiB' }); return; }
        chunks.push(bytes);
      }
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      let result: unknown;
      if (route === '/api/project/open') result = await workspace.open(project.parse(body).path);
      else if (route === '/api/document/read') {
        const { root, relative } = read.parse(body);
        result = await workspace.read(root, relative);
      } else {
        const { root, relative, text, expected } = save.parse(body);
        result = await workspace.save(root, relative, text, expected);
      }
      json(response, 200, result);
    } catch (error) {
      json(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
  };
}
