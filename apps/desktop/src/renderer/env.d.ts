import type { SqlJsStatic } from 'sql.js';
import type { DesktopBridgeApi } from '../shared/ipc';

declare global {
  interface Window {
    takepillDesktop?: DesktopBridgeApi;
    initSqlJs?: (options?: { wasmBinary?: ArrayBuffer | Uint8Array }) => Promise<SqlJsStatic>;
  }
}

export {};
