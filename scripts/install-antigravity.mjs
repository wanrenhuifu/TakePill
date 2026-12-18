import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const kitDir = join(repoRoot, 'agent-kit');
const distDir = join(repoRoot, 'apps', 'mcp-server', 'dist');

function parseArgs(argv) {
  let targetDir = join(homedir(), '.gemini', 'config', 'plugins', 'takepill');
  let dbPath = join(repoRoot, 'packages', 'core', 'assets', 'takepill.db.gz');
  let dryRun = false;
  let force = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') dryRun = true;
    else if (arg === '--force') force = true;
    else if (arg === '--target') {
      const next = argv[index + 1];
      if (!next) throw new Error('参数 --target 需要提供目录路径。');
      targetDir = resolve(next);
      index += 1;
    } else if (arg.startsWith('--target=')) {
      targetDir = resolve(arg.slice(9));
    } else if (arg === '--db') {
      const next = argv[index + 1];
      if (!next) throw new Error('参数 --db 需要提供药库路径。');
      dbPath = resolve(next);
      index += 1;
    } else if (arg.startsWith('--db=')) {
      dbPath = resolve(arg.slice(5));
    } else if (arg === '--help' || arg === '-h') {
      process.stdout.write(
        '用法: node scripts/install-antigravity.mjs [--target <dir>] [--db <path>] [--dry-run] [--force]\n',
      );
      process.exit(0);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }

  return { targetDir, dbPath, dryRun, force };
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function toForwardSlash(value) {
  return value.replaceAll('\\', '/');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const builtServer = join(distDir, 'server.mjs');
  const builtWasm = join(distDir, 'sql-wasm.wasm');

  if (!(await exists(builtServer)) || !(await exists(builtWasm))) {
    throw new Error('尚未构建 @takepill/mcp-server。请先运行：pnpm --filter @takepill/mcp-server build');
  }

  const template = await readFile(join(kitDir, 'mcp_config.template.json'), 'utf8');
  const installedServerPath = join(options.targetDir, 'server', 'server.mjs');
  const mcpConfigContent = template
    .replaceAll('__SERVER_PATH__', toForwardSlash(installedServerPath))
    .replaceAll('__DB_PATH__', toForwardSlash(options.dbPath));

  // Verify generated JSON is valid before touching disk.
  JSON.parse(mcpConfigContent);

  if (!(await exists(options.dbPath))) {
    process.stderr.write(`[warn] 指定的药库文件当前不存在：${options.dbPath}（仍将写入配置；运行前请先构建或放入该路径）\n`);
  }

  const plannedActions = [
    `plugin.json -> ${join(options.targetDir, 'plugin.json')}`,
    `README.md -> ${join(options.targetDir, 'README.md')}`,
    `assets/ -> ${join(options.targetDir, 'assets')}`,
    `rules/ -> ${join(options.targetDir, 'rules')}`,
    `skills/ -> ${join(options.targetDir, 'skills')}`,
    `server/server.mjs -> ${installedServerPath}`,
    `server/sql-wasm.wasm -> ${join(options.targetDir, 'server', 'sql-wasm.wasm')}`,
    `mcp_config.json -> ${join(options.targetDir, 'mcp_config.json')}`,
  ];

  if (options.dryRun) {
    process.stdout.write(`[dry-run] 目标目录：${options.targetDir}\n${plannedActions.map((line) => `- ${line}`).join('\n')}\n`);
    return;
  }

  if (options.force && (await exists(options.targetDir))) {
    await rm(options.targetDir, { recursive: true, force: true });
  }

  await mkdir(join(options.targetDir, 'server'), { recursive: true });
  await cp(join(kitDir, 'plugin.json'), join(options.targetDir, 'plugin.json'));
  await cp(join(kitDir, 'README.md'), join(options.targetDir, 'README.md'));
  await cp(join(kitDir, 'assets'), join(options.targetDir, 'assets'), { recursive: true });
  await cp(join(kitDir, 'rules'), join(options.targetDir, 'rules'), { recursive: true });
  await cp(join(kitDir, 'skills'), join(options.targetDir, 'skills'), { recursive: true });
  await cp(builtServer, installedServerPath);
  await cp(builtWasm, join(options.targetDir, 'server', 'sql-wasm.wasm'));
  await writeFile(join(options.targetDir, 'mcp_config.json'), mcpConfigContent, 'utf8');

  const dirName = basename(options.targetDir);
  process.stdout.write(
    `已安装 TakePill Agent 套件到：${options.targetDir}\n请在 Antigravity 中打开 [${dirName}](customization://${dirName}) 启用（若列表未及时刷新，可刷新或重启桌面端）。\n`,
  );
}

main().catch((error) => {
  process.stderr.write(`[install-antigravity] 失败：${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
