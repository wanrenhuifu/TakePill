import { z } from 'zod';
import {
  EncryptedSyncEnvelopeSchema,
  LocalWorkspaceBackupSchema,
  NonBlankTextSchema,
  type EncryptedSyncEnvelope,
  type LocalWorkspaceBackup,
  type SyncAdapter,
} from '@takepill/shared';

export const MIN_SYNC_PASSPHRASE_LENGTH = 8;
export const DEFAULT_PBKDF2_ITERATIONS = 310_000;
export const DEFAULT_WEBDAV_SYNC_FILENAME = 'takepill-sync.enc.json';
const DEFAULT_WEBDAV_TIMEOUT_MS = 15_000;
const BASE64_CHUNK_SIZE = 8192;
const SAFE_FILENAME_RE = /^[A-Za-z0-9._-]{1,120}$/;

function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('当前运行环境不支持 Web Crypto API，无法执行端到端加密或解密。');
  }
  return subtle;
}

function toArrayBufferBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK_SIZE) {
    const chunk = bytes.subarray(offset, Math.min(offset + BASE64_CHUNK_SIZE, bytes.byteLength));
    let part = '';
    for (let i = 0; i < chunk.byteLength; i += 1) {
      part += String.fromCharCode(chunk[i]!);
    }
    binary += part;
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  try {
    const binary = atob(value.trim());
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    throw new Error('加密备份字段不是有效的 Base64 数据，文件可能已损坏。');
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await getSubtleCrypto().digest('SHA-256', toArrayBufferBytes(bytes));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function assertValidPassphrase(passphrase: string): void {
  if (passphrase.trim().length === 0 || passphrase.length < MIN_SYNC_PASSPHRASE_LENGTH) {
    throw new Error(`加密口令至少需要 ${MIN_SYNC_PASSPHRASE_LENGTH} 个字符，且不能全为空白。`);
  }
}

async function deriveAesGcmKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
  usage: 'encrypt' | 'decrypt',
): Promise<CryptoKey> {
  const subtle = getSubtleCrypto();
  const encoder = new TextEncoder();
  const keyMaterial = await subtle.importKey(
    'raw',
    toArrayBufferBytes(encoder.encode(passphrase)),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: toArrayBufferBytes(salt),
      iterations,
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}

export async function encryptWorkspaceBackup(
  backup: LocalWorkspaceBackup,
  passphrase: string,
  options?: { readonly exportedAt?: string; readonly iterations?: number },
): Promise<EncryptedSyncEnvelope> {
  const validated = LocalWorkspaceBackupSchema.parse(backup);
  assertValidPassphrase(passphrase);

  const subtle = getSubtleCrypto();
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);

  const key = await deriveAesGcmKey(
    passphrase,
    salt,
    options?.iterations ?? DEFAULT_PBKDF2_ITERATIONS,
    'encrypt',
  );
  const plaintext = new TextEncoder().encode(JSON.stringify(validated));
  const encryptedBuffer = await subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBufferBytes(iv) },
    key,
    toArrayBufferBytes(plaintext),
  );
  const ciphertext = new Uint8Array(encryptedBuffer);
  const checksumSha256 = await sha256Hex(ciphertext);

  return EncryptedSyncEnvelopeSchema.parse({
    version: 1,
    algorithm: 'AES-GCM',
    kdf: 'PBKDF2',
    saltBase64: bytesToBase64(salt),
    ivBase64: bytesToBase64(iv),
    ciphertextBase64: bytesToBase64(ciphertext),
    exportedAt: options?.exportedAt ?? validated.exportedAt,
    checksumSha256,
  });
}

export async function decryptWorkspaceBackup(
  rawEnvelope: unknown,
  passphrase: string,
  options?: { readonly iterations?: number },
): Promise<LocalWorkspaceBackup> {
  const envelope = EncryptedSyncEnvelopeSchema.parse(rawEnvelope);
  if (envelope.kdf !== 'PBKDF2') {
    throw new Error('当前版本仅支持 PBKDF2 加密信封，请使用兼容版本解密。');
  }
  assertValidPassphrase(passphrase);

  const salt = base64ToBytes(envelope.saltBase64);
  const iv = base64ToBytes(envelope.ivBase64);
  const ciphertext = base64ToBytes(envelope.ciphertextBase64);
  const actualChecksum = await sha256Hex(ciphertext);
  if (actualChecksum.toLowerCase() !== envelope.checksumSha256.toLowerCase()) {
    throw new Error('加密备份校验和不一致，文件可能已损坏或被篡改。');
  }

  let decryptedBuffer: ArrayBuffer;
  try {
    const key = await deriveAesGcmKey(
      passphrase,
      salt,
      options?.iterations ?? DEFAULT_PBKDF2_ITERATIONS,
      'decrypt',
    );
    decryptedBuffer = await getSubtleCrypto().decrypt(
      { name: 'AES-GCM', iv: toArrayBufferBytes(iv) },
      key,
      ciphertext,
    );
  } catch {
    throw new Error('口令错误或加密备份已损坏，无法解密（现有本地资料保持不变）。');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(new TextDecoder().decode(decryptedBuffer));
  } catch {
    throw new Error('解密后的内容不是有效的 JSON 备份文件，现有本地资料保持不变。');
  }
  return LocalWorkspaceBackupSchema.parse(parsedJson);
}

export const WebDavSyncConfigSchema = z.strictObject({
  endpointUrl: NonBlankTextSchema.max(500),
  fileName: z.string().trim().min(1).max(120).optional(),
  username: z.string().max(200).optional(),
  password: z.string().max(500).optional(),
  timeoutMs: z.int().min(1000).max(120_000).optional(),
});
export type WebDavSyncConfig = z.infer<typeof WebDavSyncConfigSchema>;

function resolveWebDavTargetUrl(endpointUrl: string, rawFileName?: string): string {
  let url: URL;
  try {
    url = new URL(endpointUrl.trim());
  } catch {
    throw new Error('WebDAV 目录地址不是有效的 URL。');
  }
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  let decodedPath = url.pathname;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    throw new Error('WebDAV 目录地址路径编码无效。');
  }
  if (url.protocol !== 'https:' && !(isLoopback && url.protocol === 'http:')) {
    throw new Error('WebDAV 地址必须使用 HTTPS（本机测试允许 localhost/127.0.0.1 HTTP）。');
  }
  if (url.username || url.password) {
    throw new Error('不要在 WebDAV URL 中直接嵌入用户名或密码，请使用单独输入框填写。');
  }
  if (url.search || url.hash) {
    throw new Error('WebDAV 目录地址不能包含查询参数或锚点。');
  }
  if (/(?:^|\/)api\/proxy(?:\/|$)/i.test(decodedPath)) {
    throw new Error('WebDAV 同步必须直连你自己的网盘，不能经过本站代理路径。');
  }

  const fileName = (rawFileName ?? DEFAULT_WEBDAV_SYNC_FILENAME).trim();
  if (!SAFE_FILENAME_RE.test(fileName) || fileName === '.' || fileName === '..' || fileName.includes('..')) {
    throw new Error('同步文件名只允许字母、数字、点、下划线和短横线，且不能包含路径分隔符或 ..。');
  }

  return `${url.href.replace(/\/+$/, '')}/${fileName}`;
}

function buildAbortSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, externalSignal]);
  }
  return externalSignal;
}

export function createWebDavSyncAdapter(
  rawConfig: WebDavSyncConfig,
  options?: { readonly fetch?: typeof globalThis.fetch },
): SyncAdapter {
  const config = WebDavSyncConfigSchema.parse(rawConfig);
  const targetUrl = resolveWebDavTargetUrl(config.endpointUrl, config.fileName);
  const timeoutMs = config.timeoutMs ?? DEFAULT_WEBDAV_TIMEOUT_MS;
  const rawFetch = options?.fetch ?? globalThis.fetch;
  if (typeof rawFetch !== 'function') {
    throw new Error('当前环境缺少 fetch，无法连接 WebDAV。');
  }
  const fetchFn: typeof globalThis.fetch = options?.fetch ?? ((input, init) => globalThis.fetch(input, init));

  const headers: Record<string, string> = {};
  const username = config.username ?? '';
  const password = config.password ?? '';
  if (username.length > 0 || password.length > 0) {
    const basicToken = bytesToBase64(new TextEncoder().encode(`${username}:${password}`));
    headers.Authorization = `Basic ${basicToken}`;
  }

  return {
    kind: 'WEBDAV',
    async pushEncryptedSnapshot(envelope, callOptions) {
      const validated = EncryptedSyncEnvelopeSchema.parse(envelope);
      const response = await fetchFn(targetUrl, {
        method: 'PUT',
        headers: {
          ...headers,
          'Content-Type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify(validated, null, 2),
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: buildAbortSignal(timeoutMs, callOptions?.signal),
      });
      if (!response.ok) {
        throw new Error(`WebDAV 上传失败（HTTP ${response.status}）。请检查目录权限、应用密码或浏览器跨域（CORS）设置。`);
      }
      const remoteRevision = response.headers.get('etag') ?? validated.checksumSha256;
      return {
        remoteRevision,
        syncedAt: new Date().toISOString(),
      };
    },
    async pullEncryptedSnapshot(callOptions) {
      const response = await fetchFn(targetUrl, {
        method: 'GET',
        headers: {
          ...headers,
          Accept: 'application/json',
        },
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: buildAbortSignal(timeoutMs, callOptions?.signal),
      });
      if (response.status === 404) {
        return null;
      }
      if (!response.ok) {
        throw new Error(`WebDAV 拉取失败（HTTP ${response.status}）。请检查网盘地址、应用密码或浏览器跨域（CORS）设置。`);
      }
      let raw: unknown;
      try {
        raw = await response.json();
      } catch {
        throw new Error('WebDAV 返回的内容不是有效的加密备份 JSON。');
      }
      const envelope = EncryptedSyncEnvelopeSchema.parse(raw);
      const remoteRevision = response.headers.get('etag') ?? envelope.checksumSha256;
      return { envelope, remoteRevision };
    },
  };
}
