import { describe, expect, it, vi } from 'vitest';
import type { LocalWorkspaceBackup } from '@takepill/shared';
import {
  createWebDavSyncAdapter,
  decryptWorkspaceBackup,
  encryptWorkspaceBackup,
} from '../src/index';

const now = '2026-12-24T12:00:00Z';
const sampleBackup: LocalWorkspaceBackup = {
  version: 1,
  exportedAt: now,
  profiles: [{
    id: 'member-1',
    displayName: '张大爷',
    ageGroup: 'OLDER_ADULT',
    sex: 'MALE',
    pregnancy: 'NOT_APPLICABLE',
    breastfeeding: 'NOT_APPLICABLE',
    allergies: { status: 'REPORTED', entries: ['青霉素'] },
    liverFunction: 'NORMAL',
    kidneyFunction: 'NORMAL',
    chronicConditions: { status: 'REPORTED', entries: ['高血压'] },
    emergencyContacts: [{ name: '女儿', relation: '女儿', phone: '13800000000' }],
  }],
  cabinetItems: [{
    id: 'item-1',
    profileId: 'member-1',
    productName: '氨氯地平片',
    chineseGenericName: '苯磺酸氨氯地平',
    category: 'MEDICATION',
    frequency: { kind: 'DAILY', dosesPerDay: 1 },
    contraindicationExcerpts: [],
    ingredients: [{
      labelName: '苯磺酸氨氯地平',
      inn: 'amlodipine',
      rxcui: null,
      dosePerIntake: { amount: 5, unit: 'mg' },
      provenance: 'PACKAGE_INSERT_PHOTO',
      labelMaxDailyDose: {
        dose: { amount: 10, unit: 'mg' },
        provenance: 'PACKAGE_INSERT_PHOTO',
        populationScope: 'ADULT',
        excerpt: '成人每日最大剂量10mg',
      },
    }],
    confirmation: { cardId: 'card-1', confirmedBy: 'USER', confirmedAt: now },
  }],
};

describe('端到端加密备份（encryptWorkspaceBackup / decryptWorkspaceBackup）', () => {
  it('使用默认 PBKDF2-310000 + AES-256-GCM 完整往返且密文不含明文隐私', async () => {
    const envelope = await encryptWorkspaceBackup(sampleBackup, 'strong-family-passphrase-2026');
    expect(envelope.version).toBe(1);
    expect(envelope.algorithm).toBe('AES-GCM');
    expect(envelope.kdf).toBe('PBKDF2');
    expect(envelope.ciphertextBase64).not.toContain('张大爷');
    expect(envelope.ciphertextBase64).not.toContain('氨氯地平');
    expect(envelope.ciphertextBase64).not.toContain('青霉素');

    const restored = await decryptWorkspaceBackup(envelope, 'strong-family-passphrase-2026');
    expect(restored).toEqual(sampleBackup);
  });

  it('拒绝短口令、错口令、篡改密文、破坏校验和与不支持的 KDF', async () => {
    await expect(encryptWorkspaceBackup(sampleBackup, 'short')).rejects.toThrow('至少需要 8 个字符');
    await expect(encryptWorkspaceBackup(sampleBackup, '        ')).rejects.toThrow('至少需要 8 个字符');

    const envelope = await encryptWorkspaceBackup(sampleBackup, 'correct-passphrase', { iterations: 1000 });
    await expect(decryptWorkspaceBackup(envelope, 'wrong-passphrase', { iterations: 1000 })).rejects.toThrow('口令错误');

    const badChecksum = { ...envelope, checksumSha256: '0'.repeat(64) };
    await expect(decryptWorkspaceBackup(badChecksum, 'correct-passphrase', { iterations: 1000 })).rejects.toThrow('校验和不一致');

    const tamperedCipher = {
      ...envelope,
      ciphertextBase64: envelope.ciphertextBase64.slice(0, -4) + (envelope.ciphertextBase64.endsWith('AAAA') ? 'BBBB' : 'AAAA'),
    };
    await expect(decryptWorkspaceBackup(tamperedCipher, 'correct-passphrase', { iterations: 1000 })).rejects.toThrow('校验和不一致');

    const argonEnvelope = { ...envelope, kdf: 'ARGON2ID' as const };
    await expect(decryptWorkspaceBackup(argonEnvelope, 'correct-passphrase', { iterations: 1000 })).rejects.toThrow('PBKDF2');
  });
});

describe('自带网盘 WebDAV 端到端加密同步适配器', () => {
  it('push 发送 PUT + Basic Auth + 密文信封，pull 支持正常拉取与 404 返回 null', async () => {
    const envelope = await encryptWorkspaceBackup(sampleBackup, 'sync-passphrase-123', { iterations: 1000 });
    const fetchMock = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 201, headers: { ETag: '"rev-1"' } }))
      .mockResolvedValueOnce(Response.json(envelope, { status: 200, headers: { ETag: '"rev-1"' } }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));

    const adapter = createWebDavSyncAdapter({
      endpointUrl: 'https://dav.example.com/takepill/',
      username: 'family',
      password: 'app-password',
      fileName: 'family.enc.json',
    }, { fetch: fetchMock });

    expect(adapter.kind).toBe('WEBDAV');
    const receipt = await adapter.pushEncryptedSnapshot(envelope);
    expect(receipt.remoteRevision).toBe('"rev-1"');
    const [putUrl, putInit] = fetchMock.mock.calls[0]!;
    expect(putUrl).toBe('https://dav.example.com/takepill/family.enc.json');
    expect(putInit?.method).toBe('PUT');
    expect(putInit?.credentials).toBe('omit');
    expect(putInit?.redirect).toBe('error');
    expect((putInit?.headers as Record<string, string>).Authorization).toMatch(/^Basic /);
    expect(String(putInit?.body)).not.toContain('张大爷');

    const pulled = await adapter.pullEncryptedSnapshot();
    expect(pulled?.remoteRevision).toBe('"rev-1"');
    expect(pulled?.envelope).toEqual(envelope);

    const missing = await adapter.pullEncryptedSnapshot();
    expect(missing).toBeNull();
  });

  it('拒绝非 HTTPS 非本机地址、内嵌凭据、代理路径与路径穿越文件名', () => {
    expect(() => createWebDavSyncAdapter({ endpointUrl: 'http://dav.example.com/sync' })).toThrow('HTTPS');
    expect(() => createWebDavSyncAdapter({ endpointUrl: 'https://user:pass@dav.example.com/sync' })).toThrow('嵌入用户名或密码');
    expect(() => createWebDavSyncAdapter({ endpointUrl: 'https://dav.example.com/api/proxy/dav' })).toThrow('代理路径');
    expect(() => createWebDavSyncAdapter({ endpointUrl: 'https://dav.example.com/sync', fileName: '../evil.json' })).toThrow('同步文件名');
    expect(() => createWebDavSyncAdapter({ endpointUrl: 'http://127.0.0.1:8080/dav' })).not.toThrow();
  });
});
