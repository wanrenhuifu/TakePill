import { access, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encryptWorkspaceBackup } from '@takepill/core';
import { emptyModelSettings, MAX_MEDICATION_IMAGE_EDGE_PX } from '@takepill/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  CapacitorDrugDbStorageAdapter,
  CapacitorEmergencyActionAdapter,
  CapacitorHttpAdapter,
  CapacitorMediaAdapter,
  createCapacitorSafetyPrefsStore,
  createCapacitorSettingsStore,
  createCapacitorWebDavFetch,
} from '../src/adapters/capacitor';

const mobileRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const assetsDir = resolve(mobileRoot, 'public/assets');

describe('Capacitor mobile adapters', () => {
  it('verifies prepared takepill.db.gz.bin SHA-256 against manifest and rejects tampered bytes', async () => {
    const gzBytes = new Uint8Array(await readFile(resolve(assetsDir, 'takepill.db.gz.bin')));
    const manifestBytes = await readFile(resolve(assetsDir, 'takepill.manifest.json'), 'utf8');
    await expect(access(resolve(assetsDir, 'takepill.db.gz'))).rejects.toThrow();

    const okFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('.manifest.json')) {
        return new Response(manifestBytes, { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(gzBytes, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
    }) as unknown as typeof globalThis.fetch;

    const adapter = new CapacitorDrugDbStorageAdapter('./assets/takepill.db.gz.bin', './assets/takepill.manifest.json', okFetch);
    const sqliteBytes = await adapter.loadDrugDatabase();
    expect(new TextDecoder().decode(sqliteBytes.slice(0, 15))).toBe('SQLite format 3');

    const tampered = new Uint8Array(gzBytes);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
    const badFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('.manifest.json')) {
        return new Response(manifestBytes, { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(tampered, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
    }) as unknown as typeof globalThis.fetch;

    const badAdapter = new CapacitorDrugDbStorageAdapter('./assets/takepill.db.gz.bin', './assets/takepill.manifest.json', badFetch);
    await expect(badAdapter.loadDrugDatabase()).rejects.toThrow(/SHA-256/);
  });

  it('keeps globalThis receiver bound when using default fetch in strict WebView environments', async () => {
    const gzBytes = new Uint8Array(await readFile(resolve(assetsDir, 'takepill.db.gz.bin')));
    const manifestBytes = await readFile(resolve(assetsDir, 'takepill.manifest.json'), 'utf8');
    const originalFetch = globalThis.fetch;
    globalThis.fetch = function strictWindowFetch(this: unknown, input: string | URL | Request) {
      if (this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
      }
      const url = String(input);
      if (url.endsWith('.manifest.json')) {
        return Promise.resolve(new Response(manifestBytes, { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      expect(url).toBe('./assets/takepill.db.gz.bin');
      return Promise.resolve(new Response(gzBytes, { status: 200, headers: { 'content-type': 'application/octet-stream' } }));
    } as typeof globalThis.fetch;
    try {
      const adapter = new CapacitorDrugDbStorageAdapter();
      const sqliteBytes = await adapter.loadDrugDatabase();
      expect(new TextDecoder().decode(sqliteBytes.slice(0, 15))).toBe('SQLite format 3');

      const webDavFetch = createCapacitorWebDavFetch({ isNative: () => false });
      const resp = await webDavFetch('https://dav.example.com/takepill/takepill.manifest.json', { method: 'GET' });
      expect(resp.status).toBe(200);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('enforces public-source allowlist and routes native requests via CapacitorHttp', async () => {
    const capHttpRequest = vi.fn(async () => ({
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      data: JSON.stringify({ idGroup: { rxnormId: ['11289'] } }),
    }));
    const adapter = new CapacitorHttpAdapter({ isNative: () => true, capHttpRequest });

    await expect(adapter.request({
      url: 'https://evil.example.com/steal',
      method: 'GET',
      timeoutMs: 3000,
    })).rejects.toThrow(/仅支持已知公共药学数据源/);

    const resp = await adapter.request({
      url: 'https://rxnav.nlm.nih.gov/REST/rxcui.json?name=warfarin',
      method: 'GET',
      timeoutMs: 5000,
    });
    expect(capHttpRequest).toHaveBeenCalledTimes(1);
    expect(resp.status).toBe(200);
    expect(new TextDecoder().decode(resp.body)).toContain('11289');

    const oversize = new CapacitorHttpAdapter({
      isNative: () => true,
      capHttpRequest: vi.fn(async () => ({
        status: 200,
        headers: { 'Content-Type': 'application/json' },
        data: 'a'.repeat(2_000_001),
      })),
    });
    await expect(oversize.request({
      url: 'https://rxnav.nlm.nih.gov/REST/rxcui.json?name=warfarin',
      method: 'GET',
      timeoutMs: 5000,
    })).rejects.toThrow(/超出大小限制/);
  });

  it('blocks insecure URLs and plaintext PUT on native WebDAV fetch, and passes encrypted envelopes', async () => {
    const capHttpRequest = vi.fn(async (opts: { method: string }) => ({
      status: opts.method === 'PUT' ? 201 : 200,
      headers: { ETag: '"mob-rev-1"', 'Content-Type': 'application/json' },
      data: opts.method === 'PUT' ? '' : '{"version":1}',
    }));
    const webDavFetch = createCapacitorWebDavFetch({ isNative: () => true, capHttpRequest });

    await expect(webDavFetch('http://dav.example.com/takepill/sync.enc.json', { method: 'GET' }))
      .rejects.toThrow(/HTTPS/);

    await expect(webDavFetch('https://dav.example.com/takepill/sync.enc.json', {
      method: 'PUT',
      body: JSON.stringify({ profiles: [{ displayName: '明文' }] }),
    })).rejects.toThrow();

    const envelope = await encryptWorkspaceBackup({
      version: 1,
      exportedAt: '2026-12-25T04:45:00Z',
      profiles: [],
      cabinetItems: [],
    }, 'MobilePass2026!');

    const putResp = await webDavFetch('https://dav.example.com/takepill/sync.enc.json', {
      method: 'PUT',
      body: JSON.stringify(envelope),
    });
    expect(putResp.status).toBe(201);
    expect(putResp.headers.get('etag')).toBe('"mob-rev-1"');
    expect(capHttpRequest).toHaveBeenCalledTimes(1);
  });

  it('validates dialer numbers and delegates clipboard/share to native plugins', async () => {
    const opened: string[] = [];
    const clipboardWrite = vi.fn(async () => undefined);
    const shareText = vi.fn(async () => undefined);
    const adapter = new CapacitorEmergencyActionAdapter({
      isNative: () => true,
      openDialerUrl: (url) => opened.push(url),
      clipboardWrite,
      shareText,
    });

    await adapter.openDialer('138-0000-0000');
    expect(opened).toEqual(['tel:13800000000']);
    await expect(adapter.openDialer('javascript:alert(1)')).rejects.toThrow(/无效的拨号号码/);

    await adapter.copyHandoverText('急救交接卡内容');
    expect(clipboardWrite).toHaveBeenCalledWith('急救交接卡内容');

    await adapter.shareHandoverCard({
      generatedAt: '2026-12-25T04:45:00Z',
      profileDisplayName: '测试成员',
      reason: 'ACUTE_SYMPTOMS',
      triggerSummary: '呼吸不畅',
      activeMedications: [],
      allergiesSummary: '青霉素',
      chronicConditionsSummary: '无',
      emergencyContacts: [],
      plainTextForWeChat: '请拨打 120',
    });
    expect(shareText).toHaveBeenCalledWith({ title: '紧急用药交接卡', text: '请拨打 120' });
  });

  it('persists model settings and safety preferences via Capacitor Preferences', async () => {
    const mem = new Map<string, string>();
    const deps = {
      isNative: () => true,
      preferencesGet: async (key: string) => mem.get(key) ?? null,
      preferencesSet: async (key: string, value: string) => { mem.set(key, value); },
    };
    const settingsStore = createCapacitorSettingsStore(deps);
    await settingsStore.write({ ...emptyModelSettings, model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1', providerId: 'openai' });
    expect(await settingsStore.read()).toMatchObject({ model: 'gpt-4o-mini' });

    const prefsStore = createCapacitorSafetyPrefsStore(deps);
    await prefsStore.write({ personaMode: 'clinical', supervisorEnabled: true, allowGreenFromModelMemory: false });
    expect(await prefsStore.read()).toMatchObject({ personaMode: 'clinical' });
  });

  it('handles native camera capture and user cancellation cleanly', async () => {
    const fakeBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const compressImage = vi.fn(async () => ({
      bytes: fakeBytes,
      mediaType: 'image/jpeg' as const,
      width: Math.min(800, MAX_MEDICATION_IMAGE_EDGE_PX),
      height: 600,
    }));
    const adapter = new CapacitorMediaAdapter({
      isNative: () => true,
      cameraGetPhoto: vi.fn(async () => ({
        base64String: Buffer.from(fakeBytes).toString('base64'),
        format: 'jpeg',
      })),
      compressImage,
    });

    const image = await adapter.acquireMedicationImage('CAMERA');
    expect(image?.mediaType).toBe('image/jpeg');
    expect(compressImage).toHaveBeenCalledTimes(1);

    const cancelled = new CapacitorMediaAdapter({
      isNative: () => true,
      cameraGetPhoto: vi.fn(async () => { throw new Error('User cancelled photos app'); }),
      compressImage,
    });
    expect(await cancelled.acquireMedicationImage('GALLERY')).toBeNull();
  });
});
