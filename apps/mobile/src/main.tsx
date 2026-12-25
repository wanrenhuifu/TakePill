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
import '../../web-edge/src/styles.css';
import './mobile.css';
import { CapacitorDrugDbStorageAdapter, createMobileHostOptions } from './adapters/capacitor';

type DatabaseState =
  | { status: 'loading' }
  | { status: 'ready'; db: DatabaseReader }
  | { status: 'failed'; message: string };

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

async function initializeSqlJs(): Promise<SqlJsStatic> {
  const script = document.createElement('script');
  script.src = './assets/sql-wasm.js';
  script.async = true;
  const scriptLoaded = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('sql-wasm.js 加载超时')), 15_000);
    script.onload = () => { clearTimeout(timer); resolve(); };
    script.onerror = () => { clearTimeout(timer); reject(new Error('sql-wasm.js 加载失败')); };
    document.head.appendChild(script);
  });
  const wasmFetched = fetch('./assets/sql-wasm.wasm', { signal: AbortSignal.timeout(15_000) }).then(async (wasm) => {
    if (!wasm.ok) throw new Error(`sql-wasm.wasm 加载失败（HTTP ${wasm.status}）`);
    return wasm.arrayBuffer();
  });
  try {
    const [wasmBinary] = await Promise.all([wasmFetched, scriptLoaded]);
    const init = window.initSqlJs;
    if (!init) throw new Error('sql.js 未注册初始化函数');
    return await init({ wasmBinary });
  } finally {
    script.remove();
  }
}

function loadSqlJs(): Promise<SqlJsStatic> {
  return sqlJsPromise ??= initializeSqlJs().catch((error: unknown) => {
    sqlJsPromise = null;
    throw error;
  });
}

let bootDbPromise: Promise<DatabaseReader> | null = null;

function openMobileDatabase(fresh = false): Promise<DatabaseReader> {
  if (!fresh && bootDbPromise) {
    const shared = bootDbPromise;
    bootDbPromise = null;
    return shared;
  }
  const storage = new CapacitorDrugDbStorageAdapter();
  const drugDb = new BrowserDrugDbAdapter(storage, loadSqlJs);
  return drugDb.open();
}

function MobileApp({ storageWarning }: { storageWarning: string | null }) {
  const [database, setDatabase] = useState<DatabaseState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const host = useMemo(() => createMobileHostOptions(), []);

  useEffect(() => {
    let disposed = false;
    let reader: DatabaseReader | undefined;
    void (async () => {
      try {
        const opened = await openMobileDatabase(attempt > 0);
        if (disposed) { opened.close(); return; }
        reader = opened;
        reader.findDrugsByName('');
        reader.findInteractions(0, 0);
        setDatabase({ status: 'ready', db: reader });
      } catch (error) {
        reader?.close();
        reader = undefined;
        if (!disposed) {
          setDatabase({
            status: 'failed',
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    })();
    return () => { disposed = true; reader?.close(); };
  }, [attempt]);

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
          <span>可以继续使用当前药箱；如需保留旧数据，请勿清除应用数据后重试。</span>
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
  // 在旧版存储迁移的同时抢跑本地药库加载，消除串行等待
  bootDbPromise = openMobileDatabase(true);
  bootDbPromise.catch(() => undefined);
  let storageWarning: string | null = null;
  try {
    await migrateLegacyStorage(readDemoSessionId() ? 'demo' : 'all');
  } catch (error) {
    storageWarning = error instanceof Error ? error.message : String(error);
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode><MobileApp storageWarning={storageWarning} /></StrictMode>,
  );
})();
