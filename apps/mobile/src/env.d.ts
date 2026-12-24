import type { SqlJsStatic } from 'sql.js';

declare global {
  interface Window {
    initSqlJs?: (options?: { wasmBinary?: ArrayBuffer | Uint8Array }) => Promise<SqlJsStatic>;
  }
}

export {};
