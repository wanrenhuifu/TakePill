import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IDISK_DIR = join(ROOT, 'fixtures', 'idisk');
const LOCAL_BASE = join(ROOT, 'packages', 'core', 'assets', 'takepill.local');
const LOCAL_FILES = [`${LOCAL_BASE}.db`, `${LOCAL_BASE}.db.gz`, `${LOCAL_BASE}.manifest.json`];

const UPSTREAM_FILES = [
  {
    name: 'DSI.csv',
    fileId: '1gfKdbmF2F_PRpNw01D7ox3m-kwbVBueD',
    folderUrl: 'https://drive.google.com/drive/folders/10mpvyHbRhhsrylw2o3xToT8RihvSWIA4',
    expectedHeaderPrefix: 'iDISK_ID,Name,CUI',
  },
  {
    name: 'dsi_d.csv',
    fileId: '1oBirvQQoCmPBVVX3_7rn4Bh3HznpdF6O',
    folderUrl: 'https://drive.google.com/drive/folders/1XTtb4KKxUXfqG8tZTbvxtwv7IDUHe424',
    expectedHeaderPrefix: 'DSI,Relation,D,Source',
  },
];

const APP_ASSET_TARGETS = [
  {
    dir: join(ROOT, 'apps', 'web-edge', 'public', 'assets'),
    staleFiles: ['takepill.db.gz'],
    pkgFilter: 'web-edge',
  },
  {
    dir: join(ROOT, 'apps', 'desktop', 'resources'),
    staleFiles: ['takepill.db.gz', 'takepill.manifest.json'],
    pkgFilter: '@takepill/desktop',
  },
  {
    dir: join(ROOT, 'apps', 'mobile', 'public', 'assets'),
    staleFiles: ['takepill.db.gz', 'takepill.db.gz.bin', 'takepill.manifest.json'],
    pkgFilter: '@takepill/mobile',
  },
];

const args = new Set(process.argv.slice(2));
const autoYes = args.has('--yes') || args.has('-y');
const removeMode = args.has('--remove');
const forceDownload = args.has('--force-download');
const noSync = args.has('--no-sync');

function runPnpm(pnpmArgs, extraEnv = {}) {
  const isWin = process.platform === 'win32';
  const result = spawnSync(isWin ? 'pnpm.cmd' : 'pnpm', pnpmArgs, {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
    shell: isWin,
  });
  if (result.status !== 0) {
    throw new Error(`命令执行失败：pnpm ${pnpmArgs.join(' ')}（退出码 ${result.status ?? 'unknown'}）`);
  }
}

async function syncExistingAppAssets() {
  if (noSync) return;
  for (const target of APP_ASSET_TARGETS) {
    if (!existsSync(target.dir)) continue;
    for (const file of target.staleFiles) {
      await rm(join(target.dir, file), { force: true });
    }
    console.log(`正在同步本机药库资源到 ${target.pkgFilter} ...`);
    runPnpm(['--filter', target.pkgFilter, 'run', 'assets:prepare']);
  }
}

function validateCsvHeader(text, spec) {
  const firstLine = text.split(/\r?\n/, 1)[0]?.replace(/^\uFEFF/, '') ?? '';
  if (!firstLine.startsWith(spec.expectedHeaderPrefix)) {
    throw new Error(`${spec.name} 表头不符合预期（实际：${firstLine.slice(0, 80) || '空'}）`);
  }
}

async function resolveGoogleDriveIdFromFolder(spec) {
  const resp = await fetch(spec.folderUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!resp.ok) throw new Error(`访问官方目录失败（HTTP ${resp.status}）`);
  const html = await resp.text();
  const escaped = spec.name.replaceAll('.', '\\.');
  const re = new RegExp(`\\\\x22([a-zA-Z0-9_-]{25,45})\\\\x22,\\\\x5b\\\\x22[^\\\\]*\\\\x22\\\\x5d,\\\\x22${escaped}\\\\x22`);
  const match = html.match(re);
  if (!match?.[1]) throw new Error(`未在官方目录中找到 ${spec.name} 的下载标识`);
  return match[1];
}

async function downloadIdiskFile(spec, targetPath) {
  const candidateIds = [spec.fileId];
  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const id = candidateIds[attempt];
    if (!id) break;
    const url = `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
    try {
      console.log(`正在从官方 iDISK 2.0 下载 ${spec.name} ...`);
      const resp = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        redirect: 'follow',
        signal: AbortSignal.timeout(30_000),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const contentType = resp.headers.get('content-type') ?? '';
      const bytes = new Uint8Array(await resp.arrayBuffer());
      const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 256));
      if (contentType.includes('text/html') || /^\s*<!doctype html/i.test(head) || /^\s*<html/i.test(head)) {
        throw new Error('上游返回了网页而非 CSV（可能触发限流或确认页）');
      }
      validateCsvHeader(head, spec);
      const tmpPath = `${targetPath}.tmp`;
      await writeFile(tmpPath, bytes);
      await rename(tmpPath, targetPath);
      console.log(`已下载 ${spec.name}（${bytes.byteLength.toLocaleString('en-US')} 字节）`);
      return;
    } catch (error) {
      lastError = error;
      if (attempt === 0) {
        try {
          const freshId = await resolveGoogleDriveIdFromFolder(spec);
          if (freshId && freshId !== id) candidateIds.push(freshId);
        } catch (folderError) {
          lastError = new Error(`${error instanceof Error ? error.message : String(error)}；刷新目录标识也失败：${folderError instanceof Error ? folderError.message : String(folderError)}`);
        }
      }
    }
  }
  throw lastError ?? new Error(`下载 ${spec.name} 失败`);
}

async function promptConsent() {
  if (autoYes) return true;
  if (!process.stdin.isTTY) {
    console.error('非交互终端未收到 --yes 参数，已取消下载。确认同意后请重跑：pnpm run db:add-idisk -- --yes');
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question('确认仅在个人本机下载并合成 iDISK 2.0 吗？[y/N] ')).trim().toLowerCase();
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
}

async function main() {
  if (removeMode) {
    let removed = 0;
    for (const file of LOCAL_FILES) {
      if (existsSync(file)) {
        await rm(file, { force: true });
        removed += 1;
      }
    }
    await syncExistingAppAssets();
    console.log(removed > 0
      ? '已移除本机 takepill.local.* 混合药库并恢复为公共 DDInter 2.0 库（fixtures/idisk/ 原始文件已保留）。'
      : '本机当前没有 takepill.local.* 混合药库，已确认各端资源指向公共 DDInter 2.0 库。');
    return;
  }

  console.log([
    '=== TakePill 本机一键补齐 iDISK 2.0 膳食补充剂库 ===',
    '来源：https://github.com/houyurain/iDISK2.0 （仅下载 DSI.csv 与 dsi_d.csv，不下载体积过大的 DSP.csv）',
    '说明：iDISK 2.0 仓库采用 Apache-2.0，但数据汇集了 NIH DSLD、加拿大 LNHPD、MSKCC 等第三方来源。',
    '边界：合成后的 takepill.local.* 已自动加入 .gitignore，仅限个人本机使用，切勿上传到公开仓库或转发他人。',
    '',
  ].join('\n'));

  const accepted = await promptConsent();
  if (!accepted) {
    console.log('已取消，未下载或修改任何文件。');
    return;
  }

  await mkdir(IDISK_DIR, { recursive: true });
  let downloadedAny = false;
  try {
    for (const spec of UPSTREAM_FILES) {
      const targetPath = join(IDISK_DIR, spec.name);
      if (!forceDownload && existsSync(targetPath)) {
        const text = await readFile(targetPath, 'utf8');
        validateCsvHeader(text, spec);
        console.log(`已检测到本地 ${spec.name}，跳过下载（如需重新拉取可加 --force-download）。`);
        continue;
      }
      await downloadIdiskFile(spec, targetPath);
      downloadedAny = true;
    }
  } catch (error) {
    console.error(`\n自动下载失败：${error instanceof Error ? error.message : String(error)}`);
    console.error('你也可以手动从官方链接下载这两个 CSV 并放入以下路径后重跑 pnpm run db:add-idisk：');
    for (const spec of UPSTREAM_FILES) {
      console.error(`- ${spec.name}: ${spec.folderUrl}  ->  fixtures/idisk/${spec.name}`);
    }
    process.exitCode = 1;
    return;
  }

  const extraEnv = downloadedAny ? { TAKEPILL_IDISK_DATE: new Date().toISOString().slice(0, 10) } : {};
  console.log('\n正在将 iDISK 2.0 合入本地药库（无需 8 份 DDInter 原始 CSV）...');
  runPnpm(['--filter', '@takepill/build-db', 'run', 'upgrade:idisk'], extraEnv);
  await syncExistingAppAssets();
  console.log('\n完成！本机已启用含 iDISK 2.0 补充剂的完整本地药库（packages/core/assets/takepill.local.*，已被 gitignore 保护）。');
  console.log('如需恢复为随仓公共 DDInter 2.0 库，可运行：pnpm run db:remove-idisk');
}

main().catch((error) => {
  console.error('[setup-idisk 失败]', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
