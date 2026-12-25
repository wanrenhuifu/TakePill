import type {
  EmergencyActionAdapter,
  EmergencyHandoverCard,
  HttpAdapter,
  HttpRequest,
  HttpResponse,
  StorageAdapter,
} from '@takepill/shared';
import {
  repository,
  type ModelSettingsStore,
  type SafetyPreferencesStore,
  type ShellHostOptions,
} from '@takepill/ui';
import type { DesktopBridgeApi } from '../shared/ipc';

export class DesktopStorageAdapter implements StorageAdapter {
  public constructor(private readonly bridge: DesktopBridgeApi) {}

  public async loadDrugDatabase(): Promise<Uint8Array> {
    const payload = await this.bridge.loadDrugDatabase();
    return payload.sqliteBytes instanceof Uint8Array
      ? payload.sqliteBytes
      : new Uint8Array(payload.sqliteBytes);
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

export class DesktopHttpAdapter implements HttpAdapter {
  public constructor(private readonly bridge: DesktopBridgeApi) {}

  public async request(request: HttpRequest): Promise<HttpResponse> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      throw new Error('公共药学来源仅允许只读 GET/HEAD 请求。');
    }
    const response = await this.bridge.publicHttp({
      url: request.url,
      method: request.method,
      timeoutMs: request.timeoutMs,
    });
    return {
      status: response.status,
      headers: response.headers,
      body: response.body instanceof Uint8Array ? response.body : new Uint8Array(response.body),
    };
  }
}

export class DesktopEmergencyActionAdapter implements EmergencyActionAdapter {
  public constructor(private readonly bridge: DesktopBridgeApi) {}

  public openDialer(phoneNumber: string): Promise<void> {
    return this.bridge.openDialer(phoneNumber);
  }

  public copyHandoverText(text: string): Promise<void> {
    return this.bridge.copyText(text);
  }

  public shareHandoverCard(card: EmergencyHandoverCard): Promise<void> {
    return this.bridge.copyText(card.plainTextForWeChat);
  }
}

export function createDesktopSettingsStore(bridge: DesktopBridgeApi): ModelSettingsStore {
  return {
    storageLabel: '本机系统安全存储（Electron safeStorage）',
    read: () => bridge.readModelSettings(),
    write: (value) => bridge.writeModelSettings(value),
  };
}

export function createDesktopSafetyPrefsStore(bridge: DesktopBridgeApi): SafetyPreferencesStore {
  return {
    storageLabel: '本机桌面安全偏好文件',
    read: () => bridge.readSafetyPrefs(),
    write: (value) => bridge.writeSafetyPrefs(value),
  };
}

export function createDesktopWebDavFetch(bridge: DesktopBridgeApi): typeof globalThis.fetch {
  return async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const rawMethod = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (rawMethod !== 'GET' && rawMethod !== 'PUT') {
      throw new Error('桌面端 WebDAV 同步仅允许 GET 或 PUT 请求。');
    }
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const authorization = headers.get('authorization') ?? undefined;
    const body = typeof init?.body === 'string' ? init.body : undefined;
    const response = await bridge.webdavRequest({
      url: rawUrl,
      method: rawMethod,
      ...(authorization ? { authorization } : {}),
      ...(body !== undefined ? { body } : {}),
    });
    const outHeaders = new Headers();
    for (const [key, value] of Object.entries(response.headers)) {
      outHeaders.set(key, value);
    }
    return new Response(response.status === 204 || response.status === 304 ? null : response.bodyText, {
      status: response.status,
      headers: outHeaders,
    });
  };
}

export function createDesktopHostOptions(bridge: DesktopBridgeApi): ShellHostOptions {
  return {
    httpAdapter: new DesktopHttpAdapter(bridge),
    settingsStore: createDesktopSettingsStore(bridge),
    safetyPrefsStore: createDesktopSafetyPrefsStore(bridge),
    emergencyAdapter: new DesktopEmergencyActionAdapter(bridge),
    webDavFetch: createDesktopWebDavFetch(bridge),
    allowProxy: false,
    allowDemoMode: false,
    onPrintHandoff: (doc) => bridge.printHandoff({
      title: doc.title,
      sections: doc.sections.map((section) => ({
        heading: section.heading,
        lines: [...section.lines],
      })),
      footer: doc.footer,
    }),
  };
}
