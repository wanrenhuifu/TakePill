import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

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
): string {
  const override = env.TAKEPILL_WORKSPACE_PATH?.trim();
  if (override) return resolveWorkspacePath(override, env, platform, homeDir);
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
): string | null {
  const raw = input?.trim() || env.TAKEPILL_SUMMARY_VIEW_PATH?.trim();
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
  return resolved;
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
  let current = resolve(moduleDir);
  for (let depth = 0; depth < 6; depth += 1) {
    candidates.push(
      join(current, 'packages', 'core', 'assets', 'takepill.db.gz'),
      join(current, 'packages', 'core', 'assets', 'takepill.db'),
    );
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }

  return { explicit: false, candidates: [...new Set(candidates)] };
}
