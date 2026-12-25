import { copyFile, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCAL_WARNING, PUBLIC_NONCOMMERCIAL_NOTICE, readBundle, resolvePreferredDbPath, ROOT, verifyWebCopy } from '../../../scripts/build-db/src/artifacts';

const desktopRoot = resolve(ROOT, 'apps/desktop');
const resourcesDir = resolve(desktopRoot, 'resources');
const rendererAssetsDir = resolve(desktopRoot, 'src/renderer/public/assets');
const iconSource = resolve(ROOT, 'apps/web-edge/public/icons/icon-512.png');
const iconIcoSource = resolve(desktopRoot, 'build/icon.ico');
const kitSvgSource = resolve(ROOT, 'apps/web-edge/public/medicine-kit.svg');

const jsSource = createRequire(import.meta.url).resolve('sql.js/dist/sql-wasm.js');
const wasmSource = resolve(dirname(jsSource), 'sql-wasm.wasm');

export function assertLocalDistribution(env: NodeJS.ProcessEnv = process.env): void {
  if ((env.TAKEPILL_DISTRIBUTION ?? 'local') !== 'local' || env.CF_PAGES === '1' || env.VERCEL === '1') {
    throw new Error(LOCAL_WARNING);
  }
}

export async function prepareDesktopAssets(
  targetResourcesDir = resourcesDir,
  targetRendererAssetsDir = rendererAssetsDir,
  dbPath = resolvePreferredDbPath(),
): Promise<void> {
  assertLocalDistribution();
  const { gz, manifest } = await readBundle(dbPath);
  const manifestPath = dbPath.replace(/\.db$/i, '.manifest.json');
  const notice = manifest.distribution === 'NONCOMMERCIAL_DDINTER_ONLY' ? PUBLIC_NONCOMMERCIAL_NOTICE : LOCAL_WARNING;
  console.warn(notice, manifest.manifestVersion === 1 ? '旧清单来源日期未核实。' : '');

  await mkdir(targetResourcesDir, { recursive: true });
  await mkdir(targetRendererAssetsDir, { recursive: true });

  // Never ship an uncompressed raw SQLite database inside desktop resources.
  if ((await readdir(targetResourcesDir)).some((entry) => /\.db$/i.test(entry))) {
    throw new Error('请先将未压缩 .db 移出 apps/desktop/resources 目录，再重试');
  }

  const targetGz = resolve(targetResourcesDir, 'takepill.db.gz');
  const alreadyValid = await verifyWebCopy(targetGz, gz, false);
  if (!alreadyValid) {
    const stage = await mkdtemp(resolve(targetResourcesDir, '.takepill-'));
    try {
      const stagedGz = resolve(stage, 'takepill.db.gz');
      await writeFile(stagedGz, gz);
      await verifyWebCopy(stagedGz, gz, true);
      await rm(targetGz, { force: true });
      await rename(stagedGz, targetGz);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  await verifyWebCopy(targetGz, gz, true);

  await copyFile(manifestPath, resolve(targetResourcesDir, 'takepill.manifest.json'));
  await copyFile(wasmSource, resolve(targetResourcesDir, 'sql-wasm.wasm'));
  await copyFile(iconSource, resolve(targetResourcesDir, 'icon.png'));
  await copyFile(iconIcoSource, resolve(targetResourcesDir, 'icon.ico'));
  await copyFile(jsSource, resolve(targetRendererAssetsDir, 'sql-wasm.js'));
  await copyFile(kitSvgSource, resolve(dirname(targetRendererAssetsDir), 'medicine-kit.svg'));

  console.log(`Prepared desktop assets: takepill.db.gz (${gz.length} bytes), manifest, sql-wasm, icon`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  await prepareDesktopAssets();
}
