import { assertApprovedPublicSourceRequest, decodeDrugDatabase, MAX_EXTERNAL_RESPONSE_BYTES, openDatabase, type SqlJsLoader } from '@takepill/core/browser';
import type {
  DatabaseReader,
  DrugDbAdapter,
  EmergencyActionAdapter,
  EmergencyHandoverCard,
  ExternalDrugSourceAdapter,
  HttpAdapter,
  HttpResponse,
  MediaAdapter,
  MediaSource,
  MedicationImage,
  PlatformAdapters,
  StorageAdapter,
  SyncAdapter,
  WorkspaceStorageAdapter,
} from '@takepill/shared';
import { MAX_MEDICATION_IMAGE_EDGE_PX, MedicationImageSchema } from '@takepill/shared';
import { clearAllLocalData, exportLocalBackup, repository, restoreLocalBackup } from '../storage/repository';

export { decodeDrugDatabase };

export class BrowserStorageAdapter implements StorageAdapter {
  public constructor(private readonly dbUrl = '/assets/takepill.db.gz') {}
  public async loadDrugDatabase(): Promise<Uint8Array> {
    const response = await fetch(this.dbUrl);
    if (!response.ok) throw new Error(`本地药库加载失败：HTTP ${response.status}`);
    // 仅用于诊断：浏览器可能已按 Content-Encoding 透明解压，解压判断始终以字节魔数为准。
    const contentEncoding = response.headers.get('content-encoding');
    const bytes = new Uint8Array(await response.arrayBuffer());
    try {
      return await decodeDrugDatabase(bytes);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(contentEncoding ? `${detail}（响应 Content-Encoding: ${contentEncoding}）` : detail, { cause: error });
    }
  }
  public readConfig(key: string): Promise<unknown> { return repository.config.read(key); }
  public writeConfig(key: string, value: unknown): Promise<void> { return repository.config.write(key, value).then(() => undefined); }
  public deleteConfig(key: string): Promise<void> { return repository.config.remove(key).then(() => undefined); }
}

// Public reference reads only; private model traffic never uses this adapter.
export class BrowserHttpAdapter implements HttpAdapter {
  public async request(request: Parameters<HttpAdapter['request']>[0]): Promise<HttpResponse> {
    const url = assertApprovedPublicSourceRequest(request);
    const timeoutSignal = AbortSignal.timeout(request.timeoutMs);
    let abortCleanup: (() => void) | undefined;
    let signal: AbortSignal = timeoutSignal;
    if (request.signal) {
      if (typeof AbortSignal.any === 'function') {
        signal = AbortSignal.any([timeoutSignal, request.signal]);
      } else {
        const controller = new AbortController();
        const abort = (reason: unknown) => controller.abort(reason);
        const onTimeout = () => abort(timeoutSignal.reason);
        const onExternal = () => abort(request.signal?.reason);
        if (request.signal.aborted) onExternal();
        else request.signal.addEventListener('abort', onExternal, { once: true });
        timeoutSignal.addEventListener('abort', onTimeout, { once: true });
        abortCleanup = () => {
          timeoutSignal.removeEventListener('abort', onTimeout);
          request.signal?.removeEventListener('abort', onExternal);
        };
        signal = controller.signal;
      }
    }
    let response: Response;
    try {
      response = await fetch(url.href, {
        method: request.method,
        headers: { Accept: 'application/json' },
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal,
      });
    } finally {
      abortCleanup?.();
    }
    const headers = Object.fromEntries(response.headers.entries());
    const empty = { status: response.status, headers, body: new Uint8Array() };
    if (!response.ok || request.method === 'HEAD' || !response.body) {
      await response.body?.cancel();
      return empty;
    }
    const limit = MAX_EXTERNAL_RESPONSE_BYTES;
    if (!/^application\/json(?:\s*;|$)/i.test(headers['content-type'] ?? '') || Number(headers['content-length']) > limit) {
      await response.body.cancel();
      throw new Error('公共资料响应不是 JSON 或超出大小限制');
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
          await reader.cancel();
          throw new Error('公共资料响应超出大小限制');
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
    return { status: response.status, headers, body };
  }
}

export async function compressMedicationImage(blob: Blob): Promise<MedicationImage> {
  if (!blob.size) throw new Error('图片为空，请重新选择');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('无法解码图片，请改用浏览器支持的图片或手动输入');
  }

  const canvas = document.createElement('canvas');
  try {
    const scale = Math.min(1, MAX_MEDICATION_IMAGE_EDGE_PX / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('当前浏览器无法处理图片，请手动输入');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    // Only raster pixels are passed to the encoder; input EXIF, GPS and other metadata are discarded.
    const encoded = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => result ? resolve(result) : reject(new Error('图片重新编码失败，请手动输入')), 'image/jpeg', 0.9);
    });
    return MedicationImageSchema.parse({ bytes: new Uint8Array(await encoded.arrayBuffer()), mediaType: encoded.type, width, height });
  } finally {
    bitmap.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}

export class BrowserMediaAdapter implements MediaAdapter {
  public readonly supportedSources: readonly MediaSource[] = ['FILE', 'CLIPBOARD'];
  public async acquireMedicationImage(source: MediaSource): Promise<MedicationImage | null> {
    if (source !== 'FILE' && source !== 'CLIPBOARD') throw new Error('当前浏览器仅支持文件上传或剪贴板粘贴');
    const file = await this.pickFile(source);
    return file ? compressMedicationImage(file) : null;
  }
  private async pickFile(source: MediaSource): Promise<Blob | null> {
    if (source === 'CLIPBOARD') {
      if (!navigator.clipboard?.read) throw new Error('当前浏览器不支持读取剪贴板，请粘贴截图或选择文件');
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) for (const type of item.types) if (type.startsWith('image/')) return await item.getType(type);
      } catch {
        throw new Error('无法读取剪贴板图片，请确认浏览器权限或选择文件');
      }
      return null;
    }
    return await new Promise<File | null>((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.oncancel = () => resolve(null);
      input.onchange = () => resolve(input.files?.[0] ?? null);
      input.click();
    });
  }
}

export class BrowserDrugDbAdapter implements DrugDbAdapter {
  public readonly kind = 'SQL_JS' as const;
  public constructor(
    private readonly storage: StorageAdapter,
    private readonly loadSqlJs: SqlJsLoader,
  ) {}
  public open(): Promise<DatabaseReader> {
    return openDatabase(this.storage, this.loadSqlJs);
  }
}

export class BrowserWorkspaceStorageAdapter implements WorkspaceStorageAdapter {
  public async loadWorkspace() {
    const backup = await exportLocalBackup();
    if (backup.profiles.length === 0 && backup.cabinetItems.length === 0) return null;
    return backup;
  }
  public async saveWorkspace(backup: Parameters<WorkspaceStorageAdapter['saveWorkspace']>[0]): Promise<void> {
    await restoreLocalBackup(backup, 'replace');
  }
  public async clearWorkspace(): Promise<void> {
    await clearAllLocalData({ includeSettings: false });
  }
}

const SAFE_TEL_RE = /^[\d+*#-]{3,32}$/;

export class BrowserEmergencyActionAdapter implements EmergencyActionAdapter {
  public async openDialer(phoneNumber: string): Promise<void> {
    const cleaned = phoneNumber.replace(/[\s()-]+/g, '');
    if (!SAFE_TEL_RE.test(cleaned)) {
      throw new Error('无效的拨号号码格式，已拒绝唤起拨号盘。');
    }
    if (typeof document === 'undefined') {
      throw new Error('当前环境不支持唤起系统拨号盘。');
    }
    const link = document.createElement('a');
    link.href = `tel:${cleaned}`;
    link.rel = 'noopener noreferrer';
    document.body.append(link);
    try {
      link.click();
    } finally {
      link.remove();
    }
  }
  public async copyHandoverText(text: string): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      throw new Error('当前浏览器不支持自动复制，请展开全文手动复制。');
    }
    await navigator.clipboard.writeText(text);
  }
  public async shareHandoverCard(card: EmergencyHandoverCard): Promise<void> {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      await navigator.share({
        title: '紧急用药交接卡',
        text: card.plainTextForWeChat,
      });
      return;
    }
    await this.copyHandoverText(card.plainTextForWeChat);
  }
}

export function createBrowserPlatformAdapters(options: {
  readonly loadSqlJs: SqlJsLoader;
  readonly dbUrl?: string;
  readonly sync?: SyncAdapter;
  readonly externalDrugSources?: readonly ExternalDrugSourceAdapter[];
}): PlatformAdapters {
  const storage = new BrowserStorageAdapter(options.dbUrl);
  return {
    drugDb: new BrowserDrugDbAdapter(storage, options.loadSqlJs),
    storage,
    workspaceStorage: new BrowserWorkspaceStorageAdapter(),
    media: new BrowserMediaAdapter(),
    http: new BrowserHttpAdapter(),
    emergency: new BrowserEmergencyActionAdapter(),
    ...(options.sync ? { sync: options.sync } : {}),
    ...(options.externalDrugSources ? { externalDrugSources: options.externalDrugSources } : {}),
  };
}
