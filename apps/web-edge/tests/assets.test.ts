import { describe, expect, it } from 'vitest';
import { readFile, readdir, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createServer, preview } from 'vite';

const root = resolve(import.meta.dirname, '..');
const types = {
  '/assets/pillclear.db.gz': 'application/gzip',
  '/assets/sql-wasm.wasm': 'application/wasm',
  '/assets/sql-wasm.js': 'text/javascript',
  '/manifest.webmanifest': 'application/manifest+json',
};

describe('web-edge static assets', () => {
  it('ships only the gzip SQLite asset, never an uncompressed .db', async () => {
    const manifest = JSON.parse(await readFile(resolve(root, 'public/manifest.webmanifest'), 'utf8')) as {
      name?: string; start_url?: string; display?: string;
      icons?: { src: string; sizes: string; type: string; purpose?: string }[];
    };
    expect(manifest.name).toContain('PillClear'); expect(manifest.start_url).toBe('/'); expect(manifest.display).toBe('standalone');
    expect(manifest.icons).toEqual(expect.arrayContaining([
      expect.objectContaining({ src: '/icons/icon-192.png', sizes: '192x192' }),
      expect.objectContaining({ src: '/icons/icon-512.png', sizes: '512x512', purpose: 'maskable' }),
    ]));
    for (const icon of manifest.icons ?? []) {
      const info = await stat(resolve(root, 'public', icon.src.replace(/^\//, '')));
      expect(info.size).toBeGreaterThan(0);
    }
    const assets = await readdir(resolve(root, 'public/assets'));
    expect(assets.filter((entry) => entry.endsWith('.db'))).toEqual([]);
    const info = await stat(resolve(root, 'public/assets/pillclear.db.gz'));
    expect(info.size).toBeGreaterThan(16);
    expect(info.size).toBeLessThan(10 * 1024 * 1024);
    const gz = await readFile(resolve(root, 'public/assets/pillclear.db.gz'));
    expect([gz[0], gz[1]]).toEqual([0x1f, 0x8b]);
    const bytes = gunzipSync(gz);
    expect(bytes.subarray(0, 16).toString('latin1')).toBe('SQLite format 3\u0000');
  });

  it.each(['dev', 'preview'] as const)('serves assets and API in Vite %s', async (mode) => {
    const server = mode === 'dev'
      ? await (await createServer({ root, server: { host: '127.0.0.1', port: 0 } })).listen()
      // Exercise the preview middleware against the same files without depending on an earlier build.
      : await preview({ root, build: { outDir: 'public' }, preview: { host: '127.0.0.1', port: 0 } });
    try {
      const address = server.httpServer?.address();
      if (!address || typeof address === 'string') throw new Error('No local HTTP listener');
      const base = `http://127.0.0.1:${address.port}`;
      for (const [path, type] of Object.entries(types)) {
        const asset = await fetch(`${base}${path}`, { method: 'HEAD' });
        expect(asset.status).toBe(200);
        expect(asset.headers.get('Content-Type')).toBe(type);
        // The .gz payload is application data, never an HTTP transfer encoding the browser should remove.
        if (path.endsWith('.gz')) expect(asset.headers.get('Content-Encoding')).toBeNull();
      }
      const gz = await fetch(`${base}/assets/pillclear.db.gz`);
      expect(gz.headers.get('Content-Encoding')).toBeNull();
      expect(gunzipSync(new Uint8Array(await gz.arrayBuffer())).subarray(0, 16).toString('latin1')).toBe('SQLite format 3\u0000');
      const health = await fetch(`${base}/health`);
      expect(await health.json()).toEqual({ ok: true, service: 'pillclear-web-edge' });
      const invalid = await fetch(`${base}/api/knowledge/openfda/label`);
      expect(invalid.status).toBe(400);
      await invalid.body?.cancel();
    } finally {
      await server.close();
    }
  });
});
