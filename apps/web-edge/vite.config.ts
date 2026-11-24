import { getRequestListener } from '@hono/node-server';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { type Connect, defineConfig, type Plugin } from 'vite';
import { app } from './src/server.ts';

const assetTypes: ReadonlyMap<string, string> = new Map([
  ['/assets/pillclear.db.gz', 'application/gzip'],
  ['/assets/sql-wasm.wasm', 'application/wasm'],
  ['/assets/sql-wasm.js', 'text/javascript'],
  ['/manifest.webmanifest', 'application/manifest+json'],
]);

// Vite/sirv treat *.gz as a transfer encoding and pass Content-Encoding: gzip to writeHead, which
// would make the browser silently inflate the payload. The gzip container is application data here.
function stripContentEncoding(headers: unknown): void {
  if (Array.isArray(headers)) {
    for (let index = headers.length - 1; index >= 0; index -= 1) {
      const pair: unknown = headers[index];
      if (Array.isArray(pair) && String(pair[0]).toLowerCase() === 'content-encoding') headers.splice(index, 1);
    }
    return;
  }
  if (headers && typeof headers === 'object') {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'content-encoding') delete (headers as Record<string, unknown>)[key];
    }
  }
}

function serveAsOpaqueGzip(response: ServerResponse): void {
  const writeHead = response.writeHead.bind(response) as (statusCode: number, ...args: unknown[]) => ServerResponse;
  response.writeHead = ((statusCode: number, ...args: unknown[]) => {
    response.removeHeader('Content-Encoding');
    for (const argument of args) stripContentEncoding(argument);
    return writeHead(statusCode, ...args);
  }) as typeof response.writeHead;
}

function webEdge(): Plugin {
  const handleApi = getRequestListener(app.fetch, {
    overrideGlobalObjects: false,
    errorHandler: () => new Response('服务暂不可用', { status: 500 }),
  });
  const middleware: Connect.NextHandleFunction = (request, response, next) => {
    const path = request.url?.split('?', 1)[0] ?? '';
    if (path === '/health' || path === '/api' || path.startsWith('/api/')) {
      void handleApi(request, response);
      return;
    }
    const contentType = assetTypes.get(path);
    if (contentType) {
      response.setHeader('Content-Type', contentType);
      if (path.endsWith('.gz')) serveAsOpaqueGzip(response);
    }
    next();
  };
  return {
    name: 'pillclear-web-edge',
    configureServer(server) { server.middlewares.use(middleware); },
    configurePreviewServer(server) { server.middlewares.use(middleware); },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), webEdge()],
  resolve: { alias: { '@pillclear/ui': resolve(import.meta.dirname, '../../packages/ui/src') } },
  optimizeDeps: { exclude: ['sql.js'] },
  build: { target: 'es2022', sourcemap: false },
});
