import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROTECTED_SUMMARY_BASENAMES = new Set([
  'agents.md',
  'claude.md',
  'gemini.md',
  'readme.md',
  '随手记.md',
  '开始查药.md',
  '使用教程.md',
  '工程宪章.md',
  '开发与验收记录.md',
]);

export function findWorkshopRoot(moduleDir?: string): string | null {
  let current = resolve(moduleDir ?? dirname(fileURLToPath(import.meta.url)));
  for (let depth = 0; depth < 6; depth += 1) {
    if (existsSync(join(current, 'AGENTS.md')) && existsSync(join(current, '家庭药箱'))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

export interface ResolveDatabaseOptions {
  readonly cliDbPath?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly moduleDir: string;
  readonly platform?: NodeJS.Platform | undefined;
  readonly homeDir?: string | undefined;
}

export function defaultDataDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  homeDir: string = homedir(),
): string {
  const override = env.TAKEPILL_DATA_DIR?.trim();
  if (override) return resolve(override);

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim() || join(homeDir, 'AppData', 'Local');
    return join(localAppData, 'TakePill');
  }
  if (platform === 'darwin') {
    return join(homeDir, 'Library', 'Application Support', 'TakePill');
  }
  const xdgData = env.XDG_DATA_HOME?.trim() || join(homeDir, '.local', 'share');
  return join(xdgData, 'takepill');
}

export function defaultWorkspacePath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  homeDir: string = homedir(),
  moduleDir?: string,
): string {
  const override = env.TAKEPILL_WORKSPACE_PATH?.trim();
  if (override) return resolveWorkspacePath(override, env, platform, homeDir);
  if (!env.TAKEPILL_DATA_DIR?.trim()) {
    const workshopRoot = findWorkshopRoot(moduleDir);
    if (workshopRoot) {
      return join(workshopRoot, '家庭药箱', 'workspace.json');
    }
  }
  return join(defaultDataDir(env, platform, homeDir), 'workspace.json');
}

export function resolveWorkspacePath(
  input?: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  homeDir: string = homedir(),
): string {
  if (input === undefined || input.trim() === '') {
    return defaultWorkspacePath(env, platform, homeDir);
  }
  const trimmed = input.trim();
  if (trimmed.includes('\0')) {
    throw new Error('工作区文件路径包含非法空字节。');
  }
  if (!isAbsolute(trimmed)) {
    throw new Error('工作区文件路径必须为绝对路径。');
  }
  const resolved = resolve(trimmed);
  if (!/\.json$/i.test(resolved)) {
    throw new Error('工作区文件必须使用 .json 扩展名（与 Web 版备份格式一致）。');
  }
  return resolved;
}

export function resolveSummaryViewPath(
  input?: string,
  env: NodeJS.ProcessEnv = process.env,
  moduleDir?: string,
): string | null {
  let raw = input?.trim() || env.TAKEPILL_SUMMARY_VIEW_PATH?.trim();
  if (!raw) {
    if (!env.TAKEPILL_DATA_DIR?.trim() && !env.TAKEPILL_WORKSPACE_PATH?.trim()) {
      const workshopRoot = findWorkshopRoot(moduleDir);
      if (workshopRoot) {
        raw = join(workshopRoot, '家庭药箱', '全家药箱总览.md');
      }
    }
  }
  if (!raw) return null;
  if (raw.includes('\0')) {
    throw new Error('汇总视图文件路径包含非法空字节。');
  }
  if (!isAbsolute(raw)) {
    throw new Error('汇总视图文件路径必须为绝对路径。');
  }
  const resolved = resolve(raw);
  if (!/\.md$/i.test(resolved)) {
    throw new Error('汇总视图文件必须使用 .md 扩展名。');
  }
  const baseName = basename(resolved).toLowerCase();
  if (PROTECTED_SUMMARY_BASENAMES.has(baseName)) {
    throw new Error(`禁止将汇总视图写入受保护文件：${basename(resolved)}`);
  }
  return resolved;
}

export function assertAllowedSummaryViewTarget(
  summaryViewPath: string,
  workspacePath: string,
  trustedEnvViewPath: string | null,
): void {
  const resolvedView = resolve(summaryViewPath);
  if (trustedEnvViewPath && resolvedView === resolve(trustedEnvViewPath)) {
    return;
  }
  const rel = relative(dirname(resolve(workspacePath)), resolvedView);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`汇总视图路径必须位于工作区目录内，或与 TAKEPILL_SUMMARY_VIEW_PATH 一致：${resolvedView}`);
  }
}

export function resolveDatabaseCandidates({
  cliDbPath,
  env = process.env,
  moduleDir,
  platform = process.platform,
  homeDir = homedir(),
}: ResolveDatabaseOptions): { readonly explicit: boolean; readonly candidates: readonly string[] } {
  const explicitCli = cliDbPath?.trim();
  if (explicitCli) {
    return { explicit: true, candidates: [resolve(explicitCli)] };
  }
  const explicitEnv = env.TAKEPILL_DB_PATH?.trim();
  if (explicitEnv) {
    return { explicit: true, candidates: [resolve(explicitEnv)] };
  }

  const dataDir = defaultDataDir(env, platform, homeDir);
  const candidates = [
    join(dataDir, 'takepill.db.gz'),
    join(dataDir, 'takepill.db'),
  ];

  // Dev fallback: walk upward from moduleDir to locate packages/core/assets in the monorepo.
  // Prefer local iDISK-upgraded DB (gitignored) over the public DDInter-only base DB.
  let current = resolve(moduleDir);
  for (let depth = 0; depth < 6; depth += 1) {
    candidates.push(
      join(current, 'packages', 'core', 'assets', 'takepill.local.db.gz'),
      join(current, 'packages', 'core', 'assets', 'takepill.local.db'),
      join(current, 'packages', 'core', 'assets', 'takepill.db.gz'),
      join(current, 'packages', 'core', 'assets', 'takepill.db'),
    );
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }

  return { explicit: false, candidates: [...new Set(candidates)] };
}
