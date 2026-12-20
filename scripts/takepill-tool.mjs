import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const toolBundle = join(repoRoot, 'apps', 'mcp-server', 'dist', 'tool.mjs');

if (!existsSync(toolBundle)) {
  process.stdout.write(
    `${JSON.stringify(
      {
        isError: true,
        error:
          '后台确定性引擎尚未构建（缺少 apps/mcp-server/dist/tool.mjs）。请先在项目根目录执行 pnpm install 与 pnpm run build:engine。',
      },
      null,
      2,
    )}\n`,
  );
  process.exit(1);
}

const args = process.argv.slice(2);
const needsStdin = args.includes('--stdin');

const env = {
  ...process.env,
  TAKEPILL_DB_PATH:
    process.env.TAKEPILL_DB_PATH?.trim() || join(repoRoot, 'packages', 'core', 'assets', 'takepill.db.gz'),
  TAKEPILL_WORKSPACE_PATH:
    process.env.TAKEPILL_WORKSPACE_PATH?.trim() || join(repoRoot, '家庭药箱', 'workspace.json'),
  TAKEPILL_SUMMARY_VIEW_PATH:
    process.env.TAKEPILL_SUMMARY_VIEW_PATH?.trim() || join(repoRoot, '家庭药箱', '全家药箱总览.md'),
  TAKEPILL_PENDING_STORE: process.env.TAKEPILL_PENDING_STORE?.trim() || 'file',
};

const result = spawnSync(process.execPath, [toolBundle, ...args], {
  stdio: [needsStdin ? 'inherit' : 'ignore', 'inherit', 'inherit'],
  env,
});

if (result.error) {
  process.stderr.write(`${result.error.message}\n`);
  process.exit(1);
}
process.exit(result.status ?? 1);
