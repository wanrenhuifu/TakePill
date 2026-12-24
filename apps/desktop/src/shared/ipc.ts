import { z } from 'zod';
import {
  NonBlankTextSchema,
  type ModelSettings,
  type SafetyPreferences,
} from '@takepill/shared';

export const IPC_CHANNELS = {
  LOAD_DRUG_DB: 'takepill:load-drug-db',
  LOAD_SQL_WASM: 'takepill:load-sql-wasm',
  SETTINGS_READ: 'takepill:settings-read',
  SETTINGS_WRITE: 'takepill:settings-write',
  SAFETY_PREFS_READ: 'takepill:safety-prefs-read',
  SAFETY_PREFS_WRITE: 'takepill:safety-prefs-write',
  PUBLIC_HTTP: 'takepill:public-http',
  WEBDAV_REQUEST: 'takepill:webdav-request',
  PRINT_HANDOFF: 'takepill:print-handoff',
  OPEN_DIALER: 'takepill:open-dialer',
  COPY_TEXT: 'takepill:copy-text',
  APP_INFO: 'takepill:app-info',
} as const;

export const PublicHttpIpcRequestSchema = z.strictObject({
  url: NonBlankTextSchema.max(2048),
  method: z.enum(['GET', 'HEAD']),
  timeoutMs: z.int().min(500).max(60_000),
});
export type PublicHttpIpcRequest = z.infer<typeof PublicHttpIpcRequestSchema>;

export interface PublicHttpIpcResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

export const WebDavIpcRequestSchema = z.strictObject({
  url: NonBlankTextSchema.max(1024),
  method: z.enum(['GET', 'PUT']),
  authorization: z.string().max(1024).optional(),
  body: z.string().max(10_000_000).optional(),
  timeoutMs: z.int().min(1000).max(120_000).optional(),
});
export type WebDavIpcRequest = z.infer<typeof WebDavIpcRequestSchema>;

export interface WebDavIpcResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyText: string;
}

export const HandoffDocumentIpcSchema = z.strictObject({
  title: z.string().max(200),
  sections: z.array(z.strictObject({
    heading: z.string().max(200),
    lines: z.array(z.string().max(2000)).max(500),
  })).max(50),
  footer: z.string().max(500),
});
export type HandoffDocumentIpc = z.infer<typeof HandoffDocumentIpcSchema>;

export const OpenDialerIpcSchema = z.strictObject({
  phoneNumber: z.string().min(1).max(64),
});

export const CopyTextIpcSchema = z.strictObject({
  text: z.string().max(200_000),
});

export interface DesktopDrugDbPayload {
  readonly sqliteBytes: Uint8Array;
  readonly databaseVersion: string;
  readonly schemaVersion: string;
  readonly distribution: string;
  readonly warnings: readonly string[];
}

export interface DesktopAppInfo {
  readonly version: string;
  readonly electronVersion: string;
  readonly platform: string;
  readonly isPackaged: boolean;
  readonly smokeTest: boolean;
}

export interface DesktopBridgeApi {
  loadDrugDatabase(): Promise<DesktopDrugDbPayload>;
  loadSqlWasm(): Promise<Uint8Array>;
  readModelSettings(): Promise<unknown>;
  writeModelSettings(settings: ModelSettings): Promise<void>;
  readSafetyPrefs(): Promise<unknown>;
  writeSafetyPrefs(prefs: SafetyPreferences): Promise<void>;
  publicHttp(request: PublicHttpIpcRequest): Promise<PublicHttpIpcResponse>;
  webdavRequest(request: WebDavIpcRequest): Promise<WebDavIpcResponse>;
  printHandoff(document: HandoffDocumentIpc): Promise<void>;
  openDialer(phoneNumber: string): Promise<void>;
  copyText(text: string): Promise<void>;
  getAppInfo(): Promise<DesktopAppInfo>;
}
