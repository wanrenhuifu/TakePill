import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { DatabaseReader } from '@takepill/core/browser';
import {
  BrowserDrugDbAdapter,
  Shell,
  migrateLegacyStorage,
  readDemoSessionId,
} from '@takepill/ui';
import type { SqlJsStatic } from 'sql.js';
import '@fontsource-variable/geist';
import '../../../web-edge/src/styles.css';
import type { DesktopBridgeApi } from '../shared/ipc';
import { createDesktopHostOptions, DesktopStorageAdapter } from './adapters';

type DatabaseState =
  | { status: 'loading' }
  | { status: 'ready'; db: DatabaseReader; databaseVersion: string; warnings: readonly string[] }
  | { status: 'failed'; message: string };

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

async function initializeSqlJs(bridge: DesktopBridgeApi): Promise<SqlJsStatic> {
  const rawWasm = await bridge.loadSqlWasm();
  const wasmBytes = rawWasm instanceof Uint8Array ? rawWasm : new Uint8Array(rawWasm);
  const wasmBinary = wasmBytes.buffer.slice(
    wasmBytes.byteOffset,
    wasmBytes.byteOffset + wasmBytes.byteLength,
  ) as ArrayBuffer;

  const script = document.createElement('script');
  script.src = './assets/sql-wasm.js';
  script.async = true;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('sql-wasm.js 加载超时')), 15_000);
      script.onload = () => { clearTimeout(timer); resolve(); };
      script.onerror = () => { clearTimeout(timer); reject(new Error('sql-wasm.js 加载失败')); };
      document.head.appendChild(script);
    });
    const init = window.initSqlJs;
    if (!init) throw new Error('sql.js 未注册初始化函数');
    return await init({ wasmBinary });
  } finally {
    script.remove();
  }
}

function loadSqlJs(bridge: DesktopBridgeApi): Promise<SqlJsStatic> {
  return sqlJsPromise ??= initializeSqlJs(bridge).catch((error: unknown) => {
    sqlJsPromise = null;
    throw error;
  });
}

function DesktopApp({ bridge, storageWarning }: { bridge: DesktopBridgeApi; storageWarning: string | null }) {
  const [database, setDatabase] = useState<DatabaseState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const host = useMemo(() => createDesktopHostOptions(bridge), [bridge]);

  useEffect(() => {
    let disposed = false;
    let reader: DatabaseReader | undefined;
    document.documentElement.dataset.takepillSmoke = 'loading';
    void (async () => {
      try {
        const storage = new DesktopStorageAdapter(bridge);
        const drugDb = new BrowserDrugDbAdapter(storage, () => loadSqlJs(bridge));
        const opened = await drugDb.open();
        if (disposed) {
          opened.close();
          return;
        }
        reader = opened;
        const warfarinMatches = reader.findDrugsByName('warfarin');
        reader.findInteractions(0, 0);
        const dbVersion = reader.getMetadata?.()?.databaseVersion ?? '';
        document.documentElement.dataset.takepillDbVersion = dbVersion;
        document.documentElement.dataset.takepillWarfarinCount = String(warfarinMatches.length);
        document.documentElement.dataset.takepillSmoke = 'ready';
        setDatabase({ status: 'ready', db: reader, databaseVersion: dbVersion, warnings: [] });
      } catch (error) {
        reader?.close();
        reader = undefined;
        const message = error instanceof Error ? error.message : String(error);
        if (!disposed) {
          document.documentElement.dataset.takepillSmokeError = message;
          document.documentElement.dataset.takepillSmoke = 'failed';
          setDatabase({ status: 'failed', message });
        }
      }
    })();
    return () => {
      disposed = true;
      reader?.close();
    };
  }, [bridge, attempt]);

  return (
    <>
      {database.status === 'loading' && (
        <div className="db-error" role="status">正在校验并加载本地药库，加载完成前无法进行冲突检查。</div>
      )}
      {database.status === 'failed' && (
        <div className="db-error" role="alert">
          <strong>本地药库未加载</strong>
          <span>{database.message}</span>
          <span>当前无法进行冲突检查，不能据此判断安全。</span>
          <button type="button" onClick={() => { setDatabase({ status: 'loading' }); setAttempt((value) => value + 1); }}>
            重试加载药库
          </button>
        </div>
      )}
      {storageWarning && (
        <div className="db-error" role="alert">
          <strong>旧版本地数据迁移未完成</strong>
          <span>{storageWarning}</span>
          <span>可以继续使用当前药箱；如需保留旧数据，请勿清空本地数据后重试。</span>
        </div>
      )}
      <Shell
        publicDemo={false}
        db={database.status === 'ready' ? database.db : null}
        host={host}
      />
    </>
  );
}

void (async () => {
  const bridge = window.takepillDesktop;
  const rootEl = document.getElementById('root')!;
  if (!bridge) {
    document.documentElement.dataset.takepillSmokeError = '缺少桌面端安全桥接对象（window.takepillDesktop）。';
    document.documentElement.dataset.takepillSmoke = 'failed';
    rootEl.textContent = '桌面端环境初始化失败：缺少安全桥接接口，请从正式 TakePill 桌面端启动。';
    return;
  }

  let storageWarning: string | null = null;
  try {
    await migrateLegacyStorage(readDemoSessionId() ? 'demo' : 'all');
  } catch (error) {
    storageWarning = error instanceof Error ? error.message : String(error);
  }

  createRoot(rootEl).render(
    <StrictMode><DesktopApp bridge={bridge} storageWarning={storageWarning} /></StrictMode>,
  );
})();
