import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { DatabaseReader } from '@takepill/core/browser';
import { BrowserDrugDbAdapter, BrowserEmergencyActionAdapter, BrowserStorageAdapter, Shell, migrateLegacyStorage, readDemoSessionId } from '@takepill/ui';
import type { SqlJsStatic } from 'sql.js';
import '@fontsource-variable/geist';
import './styles.css';

declare const __PUBLIC_DATABASE_VERSION__: string | undefined;
const publicVersion = typeof __PUBLIC_DATABASE_VERSION__ === 'string' ? __PUBLIC_DATABASE_VERSION__ : undefined;

type DatabaseState =
  | { status: 'loading' }
  | { status: 'ready'; db: DatabaseReader }
  | { status: 'failed'; message: string };

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

async function initializeSqlJs(): Promise<SqlJsStatic> {
  const wasm = await fetch('/assets/sql-wasm.wasm', { signal: AbortSignal.timeout(15_000), cache: 'no-cache' });
  if (!wasm.ok) throw new Error(`sql-wasm.wasm 加载失败（HTTP ${wasm.status}）`);
  const wasmBinary = await wasm.arrayBuffer();
  const script = document.createElement('script');
  script.src = '/assets/sql-wasm.js';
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

function loadSqlJs(): Promise<SqlJsStatic> {
  // After failure, re-execute the classic script too: sql.js caches its own initialization promise.
  return sqlJsPromise ??= initializeSqlJs().catch((error: unknown) => {
    sqlJsPromise = null;
    throw error;
  });
}

function App({ storageWarning }: { storageWarning: string | null }) {
  const [database, setDatabase] = useState<DatabaseState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const emergencyAdapter = useMemo(() => new BrowserEmergencyActionAdapter(), []);

  useEffect(() => {
    let disposed = false;
    let reader: DatabaseReader | undefined;
    void (async () => {
      try {
        const storage = new BrowserStorageAdapter(publicVersion ? `/assets/takepill.db.gz?v=${publicVersion}` : undefined);
        const drugDb = new BrowserDrugDbAdapter(storage, loadSqlJs);
        const opened = await drugDb.open();
        if (disposed) { opened.close(); return; }
        reader = opened;
        // Opening a SQLite file does not guarantee that the required schema can be read.
        if (publicVersion && reader.getMetadata?.()?.databaseVersion !== publicVersion) {
          throw new Error('药库与网页版本不符，请刷新后重试');
        }
        reader.findDrugsByName('');
        reader.findInteractions(0, 0);
        setDatabase({ status: 'ready', db: reader });
      } catch (error) {
        reader?.close();
        reader = undefined;
        if (!disposed) setDatabase({ status: 'failed', message: error instanceof Error ? error.message : String(error) });
      }
    })();
    return () => { disposed = true; reader?.close(); };
  }, [attempt]);

  return (
    <>
      {database.status === 'loading' && (
        <div className="db-error" role="status">正在加载本地药库，加载完成前无法进行冲突检查。</div>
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
          <span>可以继续使用当前药箱；如需保留旧数据，请先不要清除浏览器站点数据，然后重试。</span>
        </div>
      )}
      <Shell
        publicDemo={Boolean(publicVersion)}
        db={database.status === 'ready' ? database.db : null}
        host={{ emergencyAdapter }}
      />
    </>
  );
}

void (async () => {
  let storageWarning: string | null = null;
  try {
    await migrateLegacyStorage(readDemoSessionId() ? 'demo' : 'all');
  } catch (error) {
    storageWarning = error instanceof Error ? error.message : String(error);
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode><App storageWarning={storageWarning} /></StrictMode>,
  );
})();
