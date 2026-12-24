import { describe, expect, it } from 'vitest';
import { cp, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { assertLocalDistribution, checkWebDatabase, copyAssets } from '../scripts/copy-assets';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createServer, preview } from 'vite';

const root = resolve(import.meta.dirname, '..');
const types = {
  '/assets/takepill.db.gz': 'application/gzip',
  '/assets/sql-wasm.wasm': 'application/wasm',
  '/assets/sql-wasm.js': 'text/javascript',
  '/manifest.webmanifest': 'application/manifest+json',
};

describe('local drug database distribution', () => {
  it('rejects public, unknown and hosted distribution modes', () => {
    expect(() => assertLocalDistribution({})).not.toThrow();
    for (const env of [{ TAKEPILL_DISTRIBUTION: 'public' }, { TAKEPILL_DISTRIBUTION: 'typo' }, { CF_PAGES: '1' }, { VERCEL: '1' }]) {
      expect(() => assertLocalDistribution(env)).toThrow('LOCAL_ONLY');
    }
  });

  it('requires the manifest and preserves bad copies until explicitly quarantined', async () => {
    const dir = await mkdtemp(resolve(tmpdir(), 'takepill-assets-'));
    try {
      const db = resolve(dir, 'takepill.db');
      const dest = resolve(dir, 'assets');
      const target = resolve(dest, 'takepill.db.gz');
      const manifest = resolve(dir, 'takepill.manifest.json');
      const core = resolve(root, '../../packages/core/assets');
      await cp(resolve(core, 'takepill.db.gz'), `${db}.gz`);
      await expect(copyAssets(dest, db)).rejects.toMatchObject({ code: 'ENOENT' });
      await writeFile(manifest, '{"outputs":{"gz":{}}}');
      await expect(copyAssets(dest, db)).rejects.toThrow();
      await cp(resolve(core, 'takepill.manifest.json'), manifest);
      await copyAssets(dest, db);
      expect((await checkWebDatabase(target, true, db)).present).toBe(true);
      await writeFile(target, 'bad');
      await expect(copyAssets(dest, db)).rejects.toThrow('Web 端拷贝');
      await expect(checkWebDatabase(target, true, db)).rejects.toThrow('Web 端拷贝');
      expect(await readFile(target, 'utf8')).toBe('bad');
      await rm(target);
      await copyAssets(dest, db);
      await writeFile(`${db}.gz`, 'corrupt');
      await expect(copyAssets(dest, db)).rejects.toThrow();
      expect((await readFile(target)).equals(await readFile(resolve(core, 'takepill.db.gz')))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('web-edge static assets', () => {
  it('ships only the gzip SQLite asset, never an uncompressed .db', async () => {
    const manifest = JSON.parse(await readFile(resolve(root, 'public/manifest.webmanifest'), 'utf8')) as {
      name?: string; start_url?: string; display?: string;
      icons?: { src: string; sizes: string; type: string; purpose?: string }[];
    };
    expect(manifest.name).toContain('TakePill'); expect(manifest.start_url).toBe('/'); expect(manifest.display).toBe('standalone');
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
    const info = await stat(resolve(root, 'public/assets/takepill.db.gz'));
    expect(info.size).toBeGreaterThan(16);
    expect(info.size).toBeLessThan(10 * 1024 * 1024);
    const gz = await readFile(resolve(root, 'public/assets/takepill.db.gz'));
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
      const gz = await fetch(`${base}/assets/takepill.db.gz`);
      expect(gz.headers.get('Content-Encoding')).toBeNull();
      expect(gunzipSync(new Uint8Array(await gz.arrayBuffer())).subarray(0, 16).toString('latin1')).toBe('SQLite format 3\u0000');
      const health = await fetch(`${base}/health`);
      expect(await health.json()).toEqual({ ok: true, service: 'takepill-web-edge' });
      const invalid = await fetch(`${base}/api/knowledge/openfda/label`);
      expect(invalid.status).toBe(400);
      await invalid.body?.cancel();
    } finally {
      await server.close();
    }
  });

  it('points wrangler.jsonc assets directory to noncommercial/current rather than root dist', async () => {
    const config = JSON.parse(await readFile(resolve(root, 'wrangler.jsonc'), 'utf8')) as { assets?: { directory?: string } };
    expect(config.assets?.directory).toBe('./dist/noncommercial/current');
    expect(config.assets?.directory).not.toBe('./dist');
    expect(config.assets?.directory).not.toBe('dist');
  });
});
