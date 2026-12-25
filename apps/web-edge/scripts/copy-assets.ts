import { copyFile, link, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCAL_WARNING, PUBLIC_NONCOMMERCIAL_NOTICE, readBundle, resolvePreferredDbPath, ROOT, verifyWebCopy } from '../../../scripts/build-db/src/artifacts';

const assetsDir = resolve(ROOT, 'apps/web-edge/public/assets');
const jsSource = createRequire(import.meta.url).resolve('sql.js/dist/sql-wasm.js');
const wasmSource = resolve(dirname(jsSource), 'sql-wasm.wasm');

export function assertLocalDistribution(env: NodeJS.ProcessEnv = process.env): void {
  if ((env.TAKEPILL_DISTRIBUTION ?? 'local') !== 'local' || env.CF_PAGES === '1' || env.VERCEL === '1') {
    throw new Error(LOCAL_WARNING);
  }
}

export async function checkWebDatabase(target: string, required: boolean, dbPath = resolvePreferredDbPath()) {
  assertLocalDistribution();
  const { gz, manifest } = await readBundle(dbPath);
  const notice = manifest.distribution === 'NONCOMMERCIAL_DDINTER_ONLY' ? PUBLIC_NONCOMMERCIAL_NOTICE : LOCAL_WARNING;
  console.warn(notice, manifest.manifestVersion === 1 ? '旧清单来源日期未核实。' : '');
  return { gz, present: await verifyWebCopy(target, gz, required) };
}

export async function copyAssets(dir = assetsDir, dbPath = resolvePreferredDbPath()): Promise<void> {
  const target = resolve(dir, 'takepill.db.gz');
  const { gz, present } = await checkWebDatabase(target, false, dbPath);
  await mkdir(dir, { recursive: true });
  // Never delete a user's existing database, or overwrite a mismatched copy.
  if ((await readdir(dir)).some((entry) => /\.db$/i.test(entry))) {
    throw new Error('请先将未压缩 .db 移出 Web 资源目录，再重试');
  }
  await copyFile(wasmSource, resolve(dir, 'sql-wasm.wasm'));
  await copyFile(jsSource, resolve(dir, 'sql-wasm.js'));
  if (!present) {
    const stage = await mkdtemp(resolve(dir, '.takepill-'));
    try {
      const staged = resolve(stage, 'takepill.db.gz');
      await writeFile(staged, gz);
      await verifyWebCopy(staged, gz, true);
      await link(staged, target);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  await verifyWebCopy(target, gz, true);
  console.log(`Verified local gzip SQLite asset: ${gz.length} bytes`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  await copyAssets();
}
