import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { decodeDrugDatabase, openDatabase, type DatabaseMetadata, type DatabaseReader } from '@takepill/core';
import type { StorageAdapter } from '@takepill/shared';
import { z } from 'zod';
import { resolveDatabaseCandidates, type ResolveDatabaseOptions } from './paths.js';

const require = createRequire(import.meta.url);

const ManifestOutputSchema = z.object({
  path: z.string().optional(),
  bytes: z.number().int().positive().optional(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
});

const ManifestSourceSchema = z.object({
  id: z.string(),
  name: z.string(),
  version: z.string(),
  publishedOrDownloadedAt: z.string().nullable().optional(),
  dateStatus: z.string().optional(),
  license: z.string(),
  commercialUseAllowed: z.boolean(),
  attribution: z.string().optional(),
});

const LEGACY_V1_MANIFEST_DIGEST = '16972a66c5424719db95d48a5e318872822366ad5c59c9a46b8f2056dbafb8f4';
const MAX_DECOMPRESSED_DB_BYTES = 128 * 1024 * 1024;

const DatabaseManifestSchema = z.object({
  manifestVersion: z.number().int().min(1),
  manifestSha256: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
  distribution: z.string().optional(),
  schemaVersion: z.string(),
  databaseVersion: z.string(),
  cleaningScriptVersion: z.string(),
  builtAt: z.string(),
  sources: z.array(ManifestSourceSchema),
  counts: z.object({
    drugs: z.number().int().nonnegative(),
    interactions: z.number().int().nonnegative(),
  }).passthrough(),
  outputs: z.object({
    db: ManifestOutputSchema.optional(),
    gz: ManifestOutputSchema.optional(),
  }),
  coverageAndGaps: z.object({
    covered: z.array(z.string()),
    knownGaps: z.array(z.string()),
  }).optional(),
});

export interface DatabaseManifestSummary {
  readonly manifestPresent: boolean;
  readonly manifestVersion?: number;
  readonly distribution: string;
  readonly schemaVersion?: string;
  readonly databaseVersion?: string;
  readonly builtAt?: string;
  readonly sources: readonly z.infer<typeof ManifestSourceSchema>[];
  readonly counts?: { readonly drugs: number; readonly interactions: number };
  readonly coverageAndGaps?: { readonly covered: readonly string[]; readonly knownGaps: readonly string[] };
  readonly warnings: readonly string[];
}

export type LoadedDatabaseState =
  | {
      readonly status: 'ready';
      readonly db: DatabaseReader;
      readonly dbPath: string;
      readonly manifestPath: string | null;
      readonly manifestSummary: DatabaseManifestSummary;
      readonly metadata: DatabaseMetadata | null;
    }
  | {
      readonly status: 'unavailable';
      readonly reason: string;
      readonly checkedPaths: readonly string[];
      readonly manifestPath: string | null;
    };

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.R_OK);
    return true;
  } catch {
    return false;
  }
}

export function manifestPathForDatabase(dbPath: string): string {
  if (/\.db\.gz$/i.test(dbPath)) return `${dbPath.slice(0, -6)}.manifest.json`;
  if (/\.db$/i.test(dbPath)) return `${dbPath.slice(0, -3)}.manifest.json`;
  return `${dbPath}.manifest.json`;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function resolveWasmDir(moduleDir: string): Promise<string> {
  if (await fileExists(resolve(moduleDir, 'sql-wasm.wasm'))) {
    return resolve(moduleDir);
  }
  return dirname(require.resolve('sql.js'));
}

export class NodeDrugStorageAdapter implements StorageAdapter {
  public constructor(private readonly databaseBytes: Uint8Array) {}

  public async loadDrugDatabase(): Promise<Uint8Array> {
    return this.databaseBytes;
  }

  public async readConfig(): Promise<unknown> {
    return undefined;
  }

  public async writeConfig(): Promise<void> {
    throw new Error('MCP 服务不保存客户端模型配置或 API Key。');
  }

  public async deleteConfig(): Promise<void> {
    throw new Error('MCP 服务不管理客户端模型配置。');
  }
}

export async function loadVerifiedDatabase(options: ResolveDatabaseOptions): Promise<LoadedDatabaseState> {
  const { explicit, candidates } = resolveDatabaseCandidates(options);
  let targetPath: string | null = null;
  for (const candidate of candidates) {
    if (await fileExists(candidate)) {
      targetPath = candidate;
      break;
    }
  }

  if (!targetPath) {
    return {
      status: 'unavailable',
      reason: explicit
        ? `未找到指定的药库文件：${candidates[0] ?? '未指定'}`
        : '未找到本地药库文件（takepill.db.gz 或 takepill.db）。请先运行药库构建脚本，或设置 TAKEPILL_DB_PATH / --db。',
      checkedPaths: candidates,
      manifestPath: null,
    };
  }

  const manifestCandidate = manifestPathForDatabase(targetPath);
  const hasManifest = await fileExists(manifestCandidate);
  if (!hasManifest) {
    return {
      status: 'unavailable',
      reason: `未找到配套的药库清单文件 ${manifestCandidate}，已拒绝加载未经清单校验的本地药库。`,
      checkedPaths: candidates,
      manifestPath: null,
    };
  }

  let rawBytes: Uint8Array;
  try {
    rawBytes = new Uint8Array(await readFile(targetPath));
  } catch (error) {
    return {
      status: 'unavailable',
      reason: `无法读取本地药库文件 ${targetPath}：${error instanceof Error ? error.message : String(error)}`,
      checkedPaths: candidates,
      manifestPath: manifestCandidate,
    };
  }

  let parsedManifest: z.infer<typeof DatabaseManifestSchema>;
  let rawManifestObj: Record<string, unknown>;
  try {
    const rawManifest = JSON.parse(await readFile(manifestCandidate, 'utf8')) as unknown;
    parsedManifest = DatabaseManifestSchema.parse(rawManifest);
    if (!rawManifest || typeof rawManifest !== 'object' || Array.isArray(rawManifest)) {
      throw new Error('清单根节点必须是 JSON 对象。');
    }
    rawManifestObj = rawManifest as Record<string, unknown>;
  } catch (error) {
    return {
      status: 'unavailable',
      reason: `药库清单 ${manifestCandidate} 解析或校验失败：${error instanceof Error ? error.message : String(error)}`,
      checkedPaths: candidates,
      manifestPath: manifestCandidate,
    };
  }

  if (parsedManifest.manifestVersion === 1) {
    const actualManifestDigest = sha256Hex(Buffer.from(JSON.stringify(rawManifestObj), 'utf8'));
    if (actualManifestDigest.toLowerCase() !== LEGACY_V1_MANIFEST_DIGEST) {
      return {
        status: 'unavailable',
        reason: `旧版药库清单（manifestVersion=1）完整性校验失败（期望 ${LEGACY_V1_MANIFEST_DIGEST}，实际 ${actualManifestDigest}）。`,
        checkedPaths: candidates,
        manifestPath: manifestCandidate,
      };
    }
  } else {
    if (!parsedManifest.manifestSha256) {
      return {
        status: 'unavailable',
        reason: `药库清单（manifestVersion=${parsedManifest.manifestVersion}）缺少 manifestSha256 字段，拒绝加载。`,
        checkedPaths: candidates,
        manifestPath: manifestCandidate,
      };
    }
    const { manifestSha256: _ignored, ...payloadWithoutDigest } = rawManifestObj;
    const actualManifestDigest = sha256Hex(Buffer.from(JSON.stringify(payloadWithoutDigest), 'utf8'));
    if (actualManifestDigest.toLowerCase() !== parsedManifest.manifestSha256.toLowerCase()) {
      return {
        status: 'unavailable',
        reason: `药库清单 manifestSha256 校验和不匹配（期望 ${parsedManifest.manifestSha256}，实际 ${actualManifestDigest}）。`,
        checkedPaths: candidates,
        manifestPath: manifestCandidate,
      };
    }
  }

  const isGz = /\.gz$/i.test(targetPath);
  const expectedOutput = isGz ? parsedManifest.outputs.gz : parsedManifest.outputs.db;
  if (!expectedOutput) {
    return {
      status: 'unavailable',
      reason: `药库清单 ${manifestCandidate} 缺少对应产物（${isGz ? 'gz' : 'db'}）的校验和记录。`,
      checkedPaths: candidates,
      manifestPath: manifestCandidate,
    };
  }

  const actualSha = sha256Hex(rawBytes);
  if (actualSha.toLowerCase() !== expectedOutput.sha256.toLowerCase()) {
    return {
      status: 'unavailable',
      reason: `本地药库校验和不匹配（期望 ${expectedOutput.sha256}，实际 ${actualSha}），文件可能已损坏或被篡改。`,
      checkedPaths: candidates,
      manifestPath: manifestCandidate,
    };
  }
  if (expectedOutput.bytes !== undefined && rawBytes.byteLength !== expectedOutput.bytes) {
    return {
      status: 'unavailable',
      reason: `本地药库文件大小不匹配（期望 ${expectedOutput.bytes} 字节，实际 ${rawBytes.byteLength} 字节）。`,
      checkedPaths: candidates,
      manifestPath: manifestCandidate,
    };
  }

  const warnings: string[] = [];
  if (parsedManifest.manifestVersion === 1) {
    warnings.push('当前使用旧版清单（manifestVersion=1），上游来源发布/下载日期仍待核实。');
  }
  if (parsedManifest.sources.some((source) => !source.commercialUseAllowed)) {
    warnings.push('药库含非商业/第三方授权受限数据（如 DDInter CC BY-NC-SA 4.0 / iDISK），仅限本机核对，不得公开或商业再分发。');
  }

  const manifestSummary: DatabaseManifestSummary = {
    manifestPresent: true,
    manifestVersion: parsedManifest.manifestVersion,
    distribution: parsedManifest.distribution ?? 'LOCAL_ONLY',
    schemaVersion: parsedManifest.schemaVersion,
    databaseVersion: parsedManifest.databaseVersion,
    builtAt: parsedManifest.builtAt,
    sources: parsedManifest.sources,
    counts: { drugs: parsedManifest.counts.drugs, interactions: parsedManifest.counts.interactions },
    ...(parsedManifest.coverageAndGaps ? { coverageAndGaps: parsedManifest.coverageAndGaps } : {}),
    warnings,
  };

  let reader: DatabaseReader | undefined;
  try {
    const expectedDb = parsedManifest.outputs.db;
    const maxOutputLength = expectedDb?.bytes !== undefined
      ? Math.min(expectedDb.bytes, MAX_DECOMPRESSED_DB_BYTES)
      : MAX_DECOMPRESSED_DB_BYTES;
    const sqliteBytes = await decodeDrugDatabase(
      rawBytes,
      (compressed) => new Uint8Array(gunzipSync(compressed, { maxOutputLength })),
    );
    if (isGz && expectedDb) {
      if (expectedDb.bytes !== undefined && sqliteBytes.byteLength !== expectedDb.bytes) {
        throw new Error(`解压后药库大小不匹配（期望 ${expectedDb.bytes} 字节，实际 ${sqliteBytes.byteLength} 字节）。`);
      }
      const actualDbSha = sha256Hex(sqliteBytes);
      if (actualDbSha.toLowerCase() !== expectedDb.sha256.toLowerCase()) {
        throw new Error(`解压后药库 SHA-256 不匹配（期望 ${expectedDb.sha256}，实际 ${actualDbSha}）。`);
      }
    }
    const wasmDir = await resolveWasmDir(options.moduleDir);
    const { default: initSqlJs } = await import('sql.js');
    reader = await openDatabase(
      new NodeDrugStorageAdapter(sqliteBytes),
      () => initSqlJs({ locateFile: (file) => resolve(wasmDir, file) }),
    );
    const metadata = reader.getMetadata?.() ?? null;
    if (manifestSummary.databaseVersion && metadata?.databaseVersion && metadata.databaseVersion !== manifestSummary.databaseVersion) {
      throw new Error(`药库内部版本（${metadata.databaseVersion}）与清单版本（${manifestSummary.databaseVersion}）不一致。`);
    }
    reader.findDrugsByName('');
    reader.findInteractions(0, 0);
    return {
      status: 'ready',
      db: reader,
      dbPath: targetPath,
      manifestPath: hasManifest ? manifestCandidate : null,
      manifestSummary,
      metadata,
    };
  } catch (error) {
    reader?.close();
    return {
      status: 'unavailable',
      reason: `打开本地药库失败：${error instanceof Error ? error.message : String(error)}`,
      checkedPaths: candidates,
      manifestPath: hasManifest ? manifestCandidate : null,
    };
  }
}
