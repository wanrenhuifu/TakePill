import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { type Connect, defineConfig, type Plugin } from 'vite';

const assetTypes: ReadonlyMap<string, string> = new Map([
  ['/assets/takepill.db.gz', 'application/gzip'],
  ['/assets/takepill.db.gz.bin', 'application/octet-stream'],
  ['/assets/sql-wasm.wasm', 'application/wasm'],
  ['/assets/sql-wasm.js', 'text/javascript'],
]);

function stripContentEncoding(headers: unknown): void {
  if (Array.isArray(headers)) {
    for (let index = headers.length - 1; index >= 0; index -= 1) {
      const pair: unknown = headers[index];
      if (Array.isArray(pair) && String(pair[0]).toLowerCase() === 'content-encoding') {
        headers.splice(index, 1);
      }
    }
    return;
  }
  if (headers && typeof headers === 'object') {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'content-encoding') {
        delete (headers as Record<string, unknown>)[key];
      }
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

function opaqueGzipAssets(): Plugin {
  const middleware: Connect.NextHandleFunction = (request, response, next) => {
    const path = request.url?.split('?', 1)[0] ?? '';
    const contentType = assetTypes.get(path);
    if (contentType) {
      response.setHeader('Content-Type', contentType);
      if (path.endsWith('.gz')) serveAsOpaqueGzip(response);
    }
    next();
  };
  return {
    name: 'takepill-mobile-opaque-gzip',
    configureServer(server) { server.middlewares.use(middleware); },
    configurePreviewServer(server) { server.middlewares.use(middleware); },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), opaqueGzipAssets()],
  resolve: {
    alias: {
      '@takepill/ui': resolve(import.meta.dirname, '../../packages/ui/src'),
    },
  },
  optimizeDeps: {
    exclude: ['sql.js'],
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    outDir: 'dist',
  },
});
