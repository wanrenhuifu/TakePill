import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const kitDir = join(repoRoot, 'agent-kit');
const workspaceTemplateDir = join(kitDir, 'workspace');
const distDir = join(repoRoot, 'apps', 'mcp-server', 'dist');

const USAGE = [
  '用法: node scripts/init-workspace.mjs <目标目录> [--db <path>] [--upgrade] [--dry-run] [--help]',
  '',
  '说明:',
  '  创建一个与 TakePill 源码仓库分离的专用家庭用药工作区（Open Folder 即用）。',
  '  <目标目录> 必须显式指定，且不能位于 TakePill 源码仓库内部。',
  '',
  '选项:',
  '  --db <path>   指定本机 takepill.db.gz 或 takepill.db 路径（默认引用本仓库 packages/core/assets/takepill.db.gz；绝不复制进工作区）',
  '  --upgrade     安全升级已有工作区的工具、规则与技能（绝不删除或覆盖 data/、views/family-cabinet.md、reports/、handoffs/、inbox/）',
  '  --dry-run     仅打印计划写入的文件清单，不修改磁盘',
  '  --help, -h    显示本帮助',
  '',
].join('\n');

function parseArgs(argv) {
  let rawTarget = null;
  let dbPath = join(repoRoot, 'packages', 'core', 'assets', 'takepill.db.gz');
  let upgrade = false;
  let dryRun = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      process.stdout.write(USAGE);
      process.exit(0);
    } else if (arg === '--upgrade') {
      upgrade = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--db') {
      const next = argv[index + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('参数 --db 需要提供药库文件路径。');
      }
      dbPath = resolve(next);
      index += 1;
    } else if (arg.startsWith('--db=')) {
      const value = arg.slice(5);
      if (!value) throw new Error('参数 --db= 不能为空。');
      dbPath = resolve(value);
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数：${arg}\n\n${USAGE}`);
    } else if (rawTarget === null) {
      rawTarget = arg;
    } else {
      throw new Error(`只接受一个目标目录参数，收到多余参数：${arg}\n\n${USAGE}`);
    }
  }

  if (!rawTarget || !rawTarget.trim()) {
    throw new Error(`缺少必填参数 <目标目录>。\n\n${USAGE}`);
  }
  if (rawTarget.includes('\0')) {
    throw new Error('目标目录路径包含非法空字节。');
  }

  return { targetDir: resolve(rawTarget), dbPath, upgrade, dryRun };
}

function isInsideOrEqual(parentDir, childDir) {
  const normParent = process.platform === 'win32' ? resolve(parentDir).toLowerCase() : resolve(parentDir);
  const normChild = process.platform === 'win32' ? resolve(childDir).toLowerCase() : resolve(childDir);
  const rel = relative(normParent, normChild);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function statOrNull(path) {
  try {
    return await stat(path);
  } catch {
    return null;
  }
}

function toForwardSlash(value) {
  return value.replaceAll('\\', '/');
}

function replacePlaceholders(node, replacements) {
  if (typeof node === 'string') {
    let out = node;
    for (const [token, value] of Object.entries(replacements)) {
      out = out.replaceAll(token, value);
    }
    return out;
  }
  if (Array.isArray(node)) {
    return node.map((item) => replacePlaceholders(item, replacements));
  }
  if (node && typeof node === 'object') {
    const result = {};
    for (const [key, value] of Object.entries(node)) {
      result[key] = replacePlaceholders(value, replacements);
    }
    return result;
  }
  return node;
}

async function writeIfMissing(filePath, contentOrSource, isCopy) {
  if (await statOrNull(filePath)) return false;
  if (isCopy) {
    await cp(contentOrSource, filePath);
  } else {
    await writeFile(filePath, contentOrSource, 'utf8');
  }
  return true;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const { targetDir, dbPath, upgrade, dryRun } = options;

  if (isInsideOrEqual(repoRoot, targetDir)) {
    throw new Error(
      `为防止把家庭私密药箱误提交到开源 Git 仓库，拒绝在 TakePill 源码仓库内初始化工作区：${targetDir}\n请改用仓库外部路径（例如 D:/MyFamilyMeds）。`,
    );
  }

  const builtServer = join(distDir, 'server.mjs');
  const builtWasm = join(distDir, 'sql-wasm.wasm');
  if (!(await statOrNull(builtServer)) || !(await statOrNull(builtWasm))) {
    throw new Error('尚未构建 @takepill/mcp-server。请先运行：pnpm --filter @takepill/mcp-server build');
  }

  const existingStat = await statOrNull(targetDir);
  if (existingStat && !existingStat.isDirectory()) {
    throw new Error(`目标路径已存在且不是目录：${targetDir}`);
  }
  if (existingStat) {
    const entries = await readdir(targetDir);
    if (entries.length > 0 && !upgrade) {
      throw new Error(
        `目标目录已存在且非空：${targetDir}\n为保护你的家庭药箱与历史报告，若要安全更新工具与技能，请显式传入 --upgrade。`,
      );
    }
  }

  const installedServerPath = join(targetDir, 'server', 'server.mjs');
  const workspaceJsonPath = join(targetDir, 'data', 'workspace.json');
  const summaryViewPath = join(targetDir, 'views', 'family-cabinet.md');
  const pluginDir = join(targetDir, '.agents', 'plugins', 'takepill');
  const claudeSkillsDir = join(targetDir, '.claude', 'skills');

  const rawTemplate = JSON.parse(await readFile(join(kitDir, 'mcp_config.template.json'), 'utf8'));
  const mcpConfigObject = replacePlaceholders(rawTemplate, {
    __SERVER_PATH__: toForwardSlash(installedServerPath),
    __DB_PATH__: toForwardSlash(dbPath),
    __WORKSPACE_PATH__: toForwardSlash(workspaceJsonPath),
    __SUMMARY_VIEW_PATH__: toForwardSlash(summaryViewPath),
  });
  const mcpConfigContent = `${JSON.stringify(mcpConfigObject, null, 2)}\n`;
  JSON.parse(mcpConfigContent);

  if (!(await statOrNull(dbPath))) {
    process.stderr.write(
      `[warn] 指定的药库文件当前不存在：${dbPath}（仍将写入配置；运行前请先构建或放入该路径，本脚本不会复制混合药库）\n`,
    );
  }

  const planned = [
    `[refresh] ${join(targetDir, 'AGENTS.md')}`,
    `[refresh] ${join(targetDir, 'CLAUDE.md')}`,
    `[refresh] ${join(targetDir, 'README.md')}`,
    `[refresh] ${join(targetDir, '.gitignore')}`,
    `[refresh] ${join(targetDir, '.mcp.json')}`,
    `[refresh] ${installedServerPath}`,
    `[refresh] ${join(targetDir, 'server', 'sql-wasm.wasm')}`,
    `[refresh] ${pluginDir} (plugin.json, README.md, assets/, skills/, mcp_config.json)`,
    `[refresh] ${claudeSkillsDir}`,
    `[keep-if-exists] ${join(targetDir, 'data')}`,
    `[keep-if-exists] ${summaryViewPath}`,
    `[keep-if-exists] ${join(targetDir, 'reports')}`,
    `[keep-if-exists] ${join(targetDir, 'handoffs')}`,
    `[keep-if-exists] ${join(targetDir, 'inbox')}`,
  ];

  if (dryRun) {
    process.stdout.write(`[dry-run] 模式：${upgrade ? 'upgrade' : 'init'}｜目标目录：${targetDir}\n${planned.map((line) => `- ${line}`).join('\n')}\n`);
    return;
  }

  // Ensure workspace and user data directories exist without deleting any existing user files.
  await Promise.all([
    mkdir(join(targetDir, 'data'), { recursive: true }),
    mkdir(join(targetDir, 'views'), { recursive: true }),
    mkdir(join(targetDir, 'reports'), { recursive: true }),
    mkdir(join(targetDir, 'handoffs'), { recursive: true }),
    mkdir(join(targetDir, 'inbox'), { recursive: true }),
    mkdir(join(targetDir, 'server'), { recursive: true }),
  ]);

  // Refresh system/tool/skill files only.
  await cp(join(workspaceTemplateDir, 'AGENTS.md'), join(targetDir, 'AGENTS.md'));
  await cp(join(workspaceTemplateDir, 'CLAUDE.md'), join(targetDir, 'CLAUDE.md'));
  await cp(join(workspaceTemplateDir, 'README.md'), join(targetDir, 'README.md'));
  await cp(join(workspaceTemplateDir, 'gitignore.template'), join(targetDir, '.gitignore'));
  await cp(builtServer, installedServerPath);
  await cp(builtWasm, join(targetDir, 'server', 'sql-wasm.wasm'));

  // Rebuild plugin directory cleanly (intentionally omitting rules/ to avoid duplicate AGENTS.md injection).
  await rm(pluginDir, { recursive: true, force: true });
  await mkdir(pluginDir, { recursive: true });
  await cp(join(kitDir, 'plugin.json'), join(pluginDir, 'plugin.json'));
  await cp(join(kitDir, 'README.md'), join(pluginDir, 'README.md'));
  await cp(join(kitDir, 'assets'), join(pluginDir, 'assets'), { recursive: true });
  await cp(join(kitDir, 'skills'), join(pluginDir, 'skills'), { recursive: true });
  await writeFile(join(pluginDir, 'mcp_config.json'), mcpConfigContent, 'utf8');

  // Mirror skills for Claude Code workspace discovery (Antigravity does not scan .claude/skills/).
  await rm(claudeSkillsDir, { recursive: true, force: true });
  await mkdir(dirname(claudeSkillsDir), { recursive: true });
  await cp(join(kitDir, 'skills'), claudeSkillsDir, { recursive: true });

  // Write root .mcp.json for Claude Code and compatible harnesses.
  await writeFile(join(targetDir, '.mcp.json'), mcpConfigContent, 'utf8');

  // Seed user-facing placeholders only when missing so --upgrade never touches user data.
  await writeIfMissing(join(targetDir, 'data', '.gitkeep'), '', false);
  await writeIfMissing(join(targetDir, 'reports', '.gitkeep'), '', false);
  await writeIfMissing(join(targetDir, 'handoffs', '.gitkeep'), '', false);
  await writeIfMissing(join(targetDir, 'inbox', '.gitkeep'), '', false);
  await writeIfMissing(summaryViewPath, join(workspaceTemplateDir, 'family-cabinet.empty.md'), true);

  process.stdout.write(
    [
      upgrade
        ? `已安全升级 TakePill 家庭用药工作区：${targetDir}（data/、views/、reports/、handoffs/、inbox/ 均已保留）`
        : `已初始化 TakePill 家庭用药工作区：${targetDir}`,
      `药库路径引用：${toForwardSlash(dbPath)}（未复制混合药库进工作区）`,
      `下一步：用 Antigravity、Claude Code 或 Codex 直接「打开文件夹」${targetDir} 即可开始使用。`,
      '提示：若在 Antigravity 首次打开时提示确认启用工作区插件 takepill，请在插件页允许启用。',
      '',
    ].join('\n'),
  );
}

main().catch((error) => {
  process.stderr.write(`[init-workspace] 失败：${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
