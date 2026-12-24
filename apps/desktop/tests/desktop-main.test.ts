import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encryptWorkspaceBackup } from '@takepill/core';
import { emptyModelSettings } from '@takepill/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { loadDesktopSqlWasm, loadVerifiedDesktopDrugDatabase } from '../src/main/drug-db';
import { renderSafeHandoffPrintHtml, validateDialerNumber } from '../src/main/print-and-emergency';
import { executeApprovedPublicHttp } from '../src/main/public-http';
import { DesktopSafetyPrefsStore, DesktopSecretSettingsStore, type SafeStorageLike } from '../src/main/secure-store';
import { executeEncryptedWebDavRequest } from '../src/main/webdav-sync';

const desktopRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const resourcesDir = resolve(desktopRoot, 'resources');
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(resolve(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('Electron desktop main-process guards', () => {
  it('loads and verifies prepared takepill.db.gz and sql-wasm.wasm, and rejects tampering', async () => {
    const loaded = await loadVerifiedDesktopDrugDatabase(resourcesDir);
    expect(loaded.databaseVersion).toMatch(/^db-/);
    expect(new TextDecoder().decode(loaded.sqliteBytes.slice(0, 15))).toBe('SQLite format 3');

    const wasm = await loadDesktopSqlWasm(resourcesDir);
    expect(wasm.byteLength).toBeGreaterThan(100_000);
    expect([...wasm.slice(0, 4)]).toEqual([0x00, 0x61, 0x73, 0x6d]);

    const tamperedDir = await makeTempDir('takepill-desktop-tamper-');
    await cp(resourcesDir, tamperedDir, { recursive: true });
    const gzPath = resolve(tamperedDir, 'takepill.db.gz');
    const bytes = new Uint8Array(await readFile(gzPath));
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0xff;
    await writeFile(gzPath, bytes);
    await expect(loadVerifiedDesktopDrugDatabase(tamperedDir)).rejects.toThrow(/SHA-256|校验和/);
  });

  it('encrypts model settings via safeStorage and fails closed when encryption is unavailable', async () => {
    const userDataDir = await makeTempDir('takepill-desktop-store-');
    const xorKey = 0x5a;
    const mockSafeStorage: SafeStorageLike = {
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(Buffer.from(plain, 'utf8').map((byte) => byte ^ xorKey)),
      decryptString: (encrypted) => Buffer.from(encrypted.map((byte) => byte ^ xorKey)).toString('utf8'),
    };
    const store = new DesktopSecretSettingsStore(userDataDir, mockSafeStorage);
    expect(await store.read()).toBeUndefined();

    const settings = {
      ...emptyModelSettings,
      providerId: 'openai' as const,
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-desktop-secret-check',
    };
    await store.write(settings);
    const rawDisk = await readFile(resolve(userDataDir, 'takepill-model-settings.enc.bin'));
    expect(rawDisk.toString('utf8')).not.toContain('sk-desktop-secret-check');

    const loaded = await store.read();
    expect(loaded).toMatchObject({ apiKey: 'sk-desktop-secret-check', model: 'gpt-4o-mini' });

    const unavailableDir = await makeTempDir('takepill-desktop-noenc-');
    const unavailableStore = new DesktopSecretSettingsStore(unavailableDir, {
      isEncryptionAvailable: () => false,
      encryptString: () => { throw new Error('should not call'); },
      decryptString: () => { throw new Error('should not call'); },
    });
    await expect(unavailableStore.write(settings)).rejects.toThrow(/拒绝以明文保存/);

    const prefsStore = new DesktopSafetyPrefsStore(userDataDir);
    await prefsStore.write({
      personaMode: 'clinical',
      supervisorEnabled: true,
      allowGreenFromModelMemory: false,
    });
    expect(await prefsStore.read()).toMatchObject({ personaMode: 'clinical' });
  });

  it('enforces public pharmacology allowlist in main-process HTTP adapter', async () => {
    await expect(executeApprovedPublicHttp({
      url: 'https://evil.example.com/steal',
      method: 'GET',
      timeoutMs: 3000,
    })).rejects.toThrow(/仅支持已知公共药学数据源/);

    const okResp = await executeApprovedPublicHttp(
      {
        url: 'https://rxnav.nlm.nih.gov/REST/rxcui.json?name=warfarin',
        method: 'GET',
        timeoutMs: 5000,
      },
      async () => new Response(JSON.stringify({ idGroup: { rxnormId: ['11289'] } }), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      }),
    );
    expect(okResp.status).toBe(200);
    expect(new TextDecoder().decode(okResp.body)).toContain('11289');
  });

  it('blocks insecure URLs and plaintext uploads on WebDAV bridge, and completes loopback E2EE round-trip', async () => {
    await expect(executeEncryptedWebDavRequest({
      url: 'http://dav.example.com/takepill/sync.enc.json',
      method: 'GET',
    })).rejects.toThrow(/HTTPS/);

    await expect(executeEncryptedWebDavRequest({
      url: 'https://dav.example.com/takepill/sync.enc.json',
      method: 'PUT',
      body: JSON.stringify({ profiles: [{ displayName: '明文不应上传' }] }),
    })).rejects.toThrow();

    const stored = new Map<string, string>();
    const server = http.createServer((req, res) => {
      if (req.method === 'PUT') {
        const chunks: Buffer[] = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
          stored.set(req.url ?? '/', Buffer.concat(chunks).toString('utf8'));
          res.statusCode = 201;
          res.setHeader('ETag', '"desk-rev-1"');
          res.end();
        });
        return;
      }
      if (req.method === 'GET') {
        const data = stored.get(req.url ?? '/');
        res.statusCode = data ? 200 : 404;
        if (data) {
          res.setHeader('ETag', '"desk-rev-1"');
          res.setHeader('Content-Type', 'application/json');
          res.end(data);
          return;
        }
        res.end();
      }
    });

    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('expected tcp address');
      const url = `http://127.0.0.1:${addr.port}/takepill-sync.enc.json`;
      const envelope = await encryptWorkspaceBackup({
        version: 1,
        exportedAt: '2026-12-25T04:30:00Z',
        profiles: [],
        cabinetItems: [],
      }, 'DesktopPass2026!');

      const put = await executeEncryptedWebDavRequest({
        url,
        method: 'PUT',
        body: JSON.stringify(envelope),
      });
      expect(put.status).toBe(201);
      expect(put.headers.etag).toBe('"desk-rev-1"');

      const get = await executeEncryptedWebDavRequest({ url, method: 'GET' });
      expect(get.status).toBe(200);
      expect(JSON.parse(get.bodyText)).toMatchObject({ algorithm: 'AES-GCM', kdf: 'PBKDF2' });
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });

  it('escapes HTML in handoff print view and validates emergency dialer numbers', () => {
    const html = renderSafeHandoffPrintHtml({
      title: '门诊复诊单 <script>alert(1)</script>',
      sections: [{ heading: '过敏史', lines: ['青霉素 & "头孢"'] }],
      footer: '仅供参考',
    });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('青霉素 &amp; &quot;头孢&quot;');

    expect(validateDialerNumber('120')).toBe('120');
    expect(validateDialerNumber('138-0000-0000')).toBe('13800000000');
    expect(() => validateDialerNumber('javascript:alert(1)')).toThrow(/无效的拨号号码/);
  });
});
