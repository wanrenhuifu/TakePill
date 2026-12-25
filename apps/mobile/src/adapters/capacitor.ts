import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import { Clipboard } from '@capacitor/clipboard';
import { Capacitor, CapacitorHttp, type HttpResponse as CapHttpResponse } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { Share } from '@capacitor/share';
import {
  assertApprovedPublicSourceRequest,
  decodeDrugDatabase,
  MAX_EXTERNAL_RESPONSE_BYTES,
} from '@takepill/core/browser';
import {
  EncryptedSyncEnvelopeSchema,
  migrateModelSettings,
  SafetyPreferencesSchema,
  type EmergencyActionAdapter,
  type EmergencyHandoverCard,
  type HttpAdapter,
  type HttpRequest,
  type HttpResponse,
  type MediaAdapter,
  type MediaSource,
  type MedicationImage,
  type StorageAdapter,
} from '@takepill/shared';
import {
  BrowserHttpAdapter,
  BrowserMediaAdapter,
  compressMedicationImage,
  repository,
  type ModelSettingsStore,
  type SafetyPreferencesStore,
  type ShellHostOptions,
} from '@takepill/ui';
import { z } from 'zod';

const SAFE_TEL_RE = /^[\d+*#-]{3,32}$/;
const MAX_WEBDAV_RESPONSE_BYTES = 10 * 1024 * 1024;
const PREFS_SETTINGS_KEY = 'takepill.modelSettings';
const PREFS_SAFETY_KEY = 'takepill.safetyPrefs';

const ManifestOutputSchema = z.object({
  bytes: z.number().int().positive().optional(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
});

const MobileManifestSchema = z.object({
  outputs: z.object({
    gz: ManifestOutputSchema,
  }),
});

export interface CapacitorAdapterDeps {
  readonly isNative?: () => boolean;
  readonly fetchFn?: typeof globalThis.fetch;
  readonly capHttpRequest?: (options: {
    url: string;
    method: 'GET' | 'HEAD' | 'PUT';
    headers?: Record<string, string>;
    data?: string;
    connectTimeout?: number;
    readTimeout?: number;
    responseType?: 'text';
  }) => Promise<Pick<CapHttpResponse, 'status' | 'headers' | 'data'>>;
  readonly cameraGetPhoto?: (source: 'CAMERA' | 'GALLERY') => Promise<{ base64String?: string; format?: string }>;
  readonly compressImage?: (blob: Blob) => Promise<MedicationImage>;
  readonly clipboardWrite?: (text: string) => Promise<void>;
  readonly shareText?: (payload: { title: string; text: string }) => Promise<void>;
  readonly preferencesGet?: (key: string) => Promise<string | null>;
  readonly preferencesSet?: (key: string, value: string) => Promise<void>;
  readonly openDialerUrl?: (telUrl: string) => void;
}

function defaultIsNative(): boolean {
  return Capacitor.isNativePlatform();
}

function normalizeHeaders(raw: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (value !== undefined && value !== null) {
      out[key.toLowerCase()] = String(value);
    }
  }
  return out;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('当前环境不支持 Web Crypto API，无法校验本地药库完整性。');
  }
  const digestInput = bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer
    : new Uint8Array(bytes).buffer;
  const digest = await subtle.digest('SHA-256', digestInput);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function serializeResponseData(data: unknown): string {
  if (typeof data === 'string') return data;
  if (data === null || data === undefined) return '';
  return JSON.stringify(data);
}

const boundGlobalFetch: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, init);

export class CapacitorDrugDbStorageAdapter implements StorageAdapter {
  private readonly fetchFn: typeof globalThis.fetch;

  public constructor(
    // 使用 .gz.bin 后缀避免 Android AAPT2 在打包 APK assets 时自动解压并剥离 .gz 扩展名
    private readonly dbUrl = './assets/takepill.db.gz.bin',
    private readonly manifestUrl = './assets/takepill.manifest.json',
    fetchFn: typeof globalThis.fetch = boundGlobalFetch,
  ) {
    this.fetchFn = fetchFn;
  }

  public async loadDrugDatabase(): Promise<Uint8Array> {
    const [dbResponse, manifestResponse] = await Promise.all([
      this.fetchFn(this.dbUrl),
      this.fetchFn(this.manifestUrl),
    ]);
    if (!dbResponse.ok) {
      throw new Error(`移动端本地药库加载失败：HTTP ${dbResponse.status}`);
    }
    if (!manifestResponse.ok) {
      throw new Error(`移动端药库清单加载失败：HTTP ${manifestResponse.status}`);
    }
    const manifest = MobileManifestSchema.parse(await manifestResponse.json());
    const rawBytes = new Uint8Array(await dbResponse.arrayBuffer());
    const actualSha = await sha256Hex(rawBytes);
    if (actualSha.toLowerCase() !== manifest.outputs.gz.sha256.toLowerCase()) {
      throw new Error('移动端药库 SHA-256 校验和不匹配，文件可能已损坏。');
    }
    if (manifest.outputs.gz.bytes !== undefined && rawBytes.byteLength !== manifest.outputs.gz.bytes) {
      throw new Error('移动端药库文件大小与清单不匹配。');
    }
    return decodeDrugDatabase(rawBytes);
  }

  public readConfig(key: string): Promise<unknown> {
    return repository.config.read(key);
  }

  public writeConfig(key: string, value: unknown): Promise<void> {
    return repository.config.write(key, value).then(() => undefined);
  }

  public deleteConfig(key: string): Promise<void> {
    return repository.config.remove(key).then(() => undefined);
  }
}

export class CapacitorHttpAdapter implements HttpAdapter {
  private readonly isNative: () => boolean;
  private readonly capHttpRequest: NonNullable<CapacitorAdapterDeps['capHttpRequest']>;
  private readonly fallback = new BrowserHttpAdapter();

  public constructor(deps: CapacitorAdapterDeps = {}) {
    this.isNative = deps.isNative ?? defaultIsNative;
    this.capHttpRequest = deps.capHttpRequest ?? ((options) => CapacitorHttp.request(options));
  }

  public async request(request: HttpRequest): Promise<HttpResponse> {
    const url = assertApprovedPublicSourceRequest(request);
    if (!this.isNative()) {
      return this.fallback.request(request);
    }
    const response = await this.capHttpRequest({
      url: url.href,
      method: request.method as 'GET' | 'HEAD',
      headers: { Accept: 'application/json' },
      connectTimeout: request.timeoutMs,
      readTimeout: request.timeoutMs,
      responseType: 'text',
    });
    const headers = normalizeHeaders(response.headers);
    if (response.status < 200 || response.status >= 300 || request.method === 'HEAD') {
      return { status: response.status, headers, body: new Uint8Array() };
    }
    const contentType = headers['content-type'] ?? '';
    if (contentType && !/^application\/json(?:\s*;|$)/i.test(contentType)) {
      throw new Error('公共资料响应不是 JSON。');
    }
    const text = serializeResponseData(response.data);
    const body = new TextEncoder().encode(text);
    if (body.byteLength > MAX_EXTERNAL_RESPONSE_BYTES) {
      throw new Error('公共资料响应超出大小限制。');
    }
    return { status: response.status, headers, body };
  }
}

function validateWebDavUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new Error('WebDAV 地址不是有效的 URL。');
  }
  let decodedPath = url.pathname;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    throw new Error('WebDAV 地址路径编码无效。');
  }
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(isLoopback && url.protocol === 'http:')) {
    throw new Error('WebDAV 地址必须使用 HTTPS（本机测试允许 localhost/127.0.0.1 HTTP）。');
  }
  if (url.username || url.password) {
    throw new Error('禁止在 WebDAV URL 中直接嵌入账号或密码。');
  }
  if (url.search || url.hash) {
    throw new Error('WebDAV 地址不能包含查询参数或锚点。');
  }
  if (/(?:^|\/)api\/proxy(?:\/|$)/i.test(decodedPath)) {
    throw new Error('WebDAV 同步必须直连网盘，不能经过代理路径。');
  }
  return url;
}

export function createCapacitorWebDavFetch(deps: CapacitorAdapterDeps = {}): typeof globalThis.fetch {
  const isNative = deps.isNative ?? defaultIsNative;
  const webFetch = deps.fetchFn ?? boundGlobalFetch;
  const capHttpRequest = deps.capHttpRequest ?? ((options) => CapacitorHttp.request(options));

  return async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (method !== 'GET' && method !== 'PUT') {
      throw new Error('移动端 WebDAV 同步仅允许 GET 或 PUT 请求。');
    }
    const url = validateWebDavUrl(rawUrl);

    let validatedBody: string | undefined;
    if (method === 'PUT') {
      if (typeof init?.body !== 'string') {
        throw new Error('移动端 WebDAV 上传仅允许合法的端到端加密信封 JSON。');
      }
      const parsed = EncryptedSyncEnvelopeSchema.parse(JSON.parse(init.body));
      validatedBody = JSON.stringify(parsed, null, 2);
    }

    const reqHeaders = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const outgoingHeaders: Record<string, string> = {};
    const auth = reqHeaders.get('authorization');
    if (auth) outgoingHeaders.Authorization = auth;
    if (method === 'PUT') {
      outgoingHeaders['Content-Type'] = 'application/json; charset=utf-8';
    } else {
      outgoingHeaders.Accept = 'application/json';
    }

    if (!isNative()) {
      return webFetch(url.href, {
        ...init,
        method,
        headers: outgoingHeaders,
        ...(validatedBody !== undefined ? { body: validatedBody } : {}),
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      });
    }

    const response = await capHttpRequest({
      url: url.href,
      method,
      headers: outgoingHeaders,
      ...(validatedBody !== undefined ? { data: validatedBody } : {}),
      connectTimeout: 15_000,
      readTimeout: 15_000,
      responseType: 'text',
    });
    const text = serializeResponseData(response.data);
    if (new TextEncoder().encode(text).byteLength > MAX_WEBDAV_RESPONSE_BYTES) {
      throw new Error('WebDAV 响应超过大小上限。');
    }
    const outHeaders = new Headers(normalizeHeaders(response.headers));
    return new Response(response.status === 204 || response.status === 304 ? null : text, {
      status: response.status,
      headers: outHeaders,
    });
  };
}

export class CapacitorMediaAdapter implements MediaAdapter {
  public readonly supportedSources: readonly MediaSource[] = ['CAMERA', 'GALLERY', 'FILE', 'CLIPBOARD'];
  private readonly isNative: () => boolean;
  private readonly cameraGetPhoto: NonNullable<CapacitorAdapterDeps['cameraGetPhoto']>;
  private readonly compressImage: NonNullable<CapacitorAdapterDeps['compressImage']>;
  private readonly fallback = new BrowserMediaAdapter();

  public constructor(deps: CapacitorAdapterDeps = {}) {
    this.isNative = deps.isNative ?? defaultIsNative;
    this.compressImage = deps.compressImage ?? compressMedicationImage;
    this.cameraGetPhoto = deps.cameraGetPhoto ?? (async (source) => {
      const photo = await Camera.getPhoto({
        quality: 90,
        allowEditing: false,
        resultType: CameraResultType.Base64,
        source: source === 'CAMERA' ? CameraSource.Camera : CameraSource.Photos,
      });
      return {
        ...(photo.base64String ? { base64String: photo.base64String } : {}),
        ...(photo.format ? { format: photo.format } : {}),
      };
    });
  }

  public async acquireMedicationImage(source: MediaSource): Promise<MedicationImage | null> {
    if (!this.isNative() || (source !== 'CAMERA' && source !== 'GALLERY')) {
      return this.fallback.acquireMedicationImage(source);
    }
    try {
      const photo = await this.cameraGetPhoto(source);
      if (!photo.base64String) return null;
      const mimeType = photo.format === 'png'
        ? 'image/png'
        : photo.format === 'webp'
          ? 'image/webp'
          : 'image/jpeg';
      const bytes = base64ToUint8Array(photo.base64String);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy], { type: mimeType });
      return await this.compressImage(blob);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/cancel/i.test(message)) return null;
      throw error;
    }
  }
}

export class CapacitorEmergencyActionAdapter implements EmergencyActionAdapter {
  private readonly isNative: () => boolean;
  private readonly clipboardWrite: NonNullable<CapacitorAdapterDeps['clipboardWrite']>;
  private readonly shareText: NonNullable<CapacitorAdapterDeps['shareText']>;
  private readonly openDialerUrl: NonNullable<CapacitorAdapterDeps['openDialerUrl']>;

  public constructor(deps: CapacitorAdapterDeps = {}) {
    this.isNative = deps.isNative ?? defaultIsNative;
    this.clipboardWrite = deps.clipboardWrite ?? (async (text) => {
      await Clipboard.write({ string: text });
    });
    this.shareText = deps.shareText ?? (async (payload) => {
      await Share.share(payload);
    });
    this.openDialerUrl = deps.openDialerUrl ?? ((telUrl) => {
      if (typeof document === 'undefined') {
        throw new Error('当前环境不支持唤起系统拨号盘。');
      }
      const link = document.createElement('a');
      link.href = telUrl;
      link.rel = 'noopener noreferrer';
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
      }
    });
  }

  public async openDialer(phoneNumber: string): Promise<void> {
    const cleaned = phoneNumber.replace(/[\s()-]+/g, '');
    if (!SAFE_TEL_RE.test(cleaned)) {
      throw new Error('无效的拨号号码格式，已拒绝唤起拨号盘。');
    }
    this.openDialerUrl(`tel:${cleaned}`);
  }

  public async copyHandoverText(text: string): Promise<void> {
    if (this.isNative()) {
      await this.clipboardWrite(text);
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    throw new Error('当前环境不支持自动复制，请展开全文手动复制。');
  }

  public async shareHandoverCard(card: EmergencyHandoverCard): Promise<void> {
    if (this.isNative()) {
      await this.shareText({
        title: '紧急用药交接卡',
        text: card.plainTextForWeChat,
      });
      return;
    }
    await this.copyHandoverText(card.plainTextForWeChat);
  }
}

export function createCapacitorSettingsStore(deps: CapacitorAdapterDeps = {}): ModelSettingsStore {
  const isNative = deps.isNative ?? defaultIsNative;
  const get = deps.preferencesGet ?? (async (key) => (await Preferences.get({ key })).value);
  const set = deps.preferencesSet ?? (async (key, value) => { await Preferences.set({ key, value }); });

  return {
    storageLabel: '本机应用私有存储（Capacitor Preferences）',
    async read() {
      if (!isNative()) return repository.config.read('byok');
      const raw = await get(PREFS_SETTINGS_KEY);
      return raw ? migrateModelSettings(JSON.parse(raw)) : undefined;
    },
    async write(value) {
      const validated = migrateModelSettings(value);
      if (!isNative()) {
        await repository.config.write('byok', validated);
        return;
      }
      await set(PREFS_SETTINGS_KEY, JSON.stringify(validated));
    },
  };
}

export function createCapacitorSafetyPrefsStore(deps: CapacitorAdapterDeps = {}): SafetyPreferencesStore {
  const isNative = deps.isNative ?? defaultIsNative;
  const get = deps.preferencesGet ?? (async (key) => (await Preferences.get({ key })).value);
  const set = deps.preferencesSet ?? (async (key, value) => { await Preferences.set({ key, value }); });

  return {
    storageLabel: '本机应用私有偏好（Capacitor Preferences）',
    async read() {
      if (!isNative()) return repository.config.read('safetyPrefs');
      const raw = await get(PREFS_SAFETY_KEY);
      return raw ? SafetyPreferencesSchema.parse(JSON.parse(raw)) : undefined;
    },
    async write(value) {
      const validated = SafetyPreferencesSchema.parse(value);
      if (!isNative()) {
        await repository.config.write('safetyPrefs', validated);
        return;
      }
      await set(PREFS_SAFETY_KEY, JSON.stringify(validated));
    },
  };
}

export function createMobileHostOptions(deps: CapacitorAdapterDeps = {}): ShellHostOptions {
  return {
    httpAdapter: new CapacitorHttpAdapter(deps),
    mediaCapture: new CapacitorMediaAdapter(deps),
    settingsStore: createCapacitorSettingsStore(deps),
    safetyPrefsStore: createCapacitorSafetyPrefsStore(deps),
    emergencyAdapter: new CapacitorEmergencyActionAdapter(deps),
    webDavFetch: createCapacitorWebDavFetch(deps),
    allowProxy: false,
  };
}
