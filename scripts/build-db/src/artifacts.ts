import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { constants as zlibConstants, gzipSync, gunzipSync } from 'node:zlib';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const DDINTER_DIR = join(ROOT, 'fixtures/ddinter');
export const IDISK_DIR = join(ROOT, 'fixtures/idisk');
export const DEFAULT_OUTPUT = join(ROOT, 'packages/core/assets/takepill.db');
export const LOCAL_OUTPUT = join(ROOT, 'packages/core/assets/takepill.local.db');
/** Web 端只分发压缩后的只读药库，未压缩 .db 仅供 Node 测试与评测使用。 */
export const MAX_GZ_BYTES = 10 * 1024 * 1024;
export const GZIP_LEVEL = zlibConstants.Z_BEST_COMPRESSION;
export const SCHEMA_VERSION = '2';
export const CLEANING_SCRIPT_VERSION = 'build-db@2.2.0';
export const REQUIRED_INDEXES = [
  'idx_drugs_name',
  'idx_drugs_source_id',
  'idx_interactions_forward',
  'idx_interactions_reverse',
  'idx_interactions_severity',
] as const;

export interface ManifestInputFile {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface ManifestSourceRecord {
  readonly id: 'DDINTER' | 'IDISK';
  readonly name: string;
  readonly version: string;
  readonly publishedOrDownloadedAt: string | null;
  readonly dateStatus?: 'UNKNOWN' | 'MAINTAINER_REPORTED';
  readonly license: string;
  readonly commercialUseAllowed: boolean;
  readonly attribution: string;
  readonly modifications: string;
  readonly inputFiles: readonly ManifestInputFile[];
}

export interface DatabaseManifest {
  readonly manifestVersion: 1 | 2;
  readonly distribution?: 'LOCAL_ONLY' | 'NONCOMMERCIAL_DDINTER_ONLY';
  readonly schemaVersion: string;
  readonly databaseVersion: string;
  readonly cleaningScriptVersion: string;
  readonly builtAt: string;
  readonly sources: readonly ManifestSourceRecord[];
  readonly counts: {
    readonly drugs: number;
    readonly interactions: number;
    readonly sourceDrugCounts: Readonly<Record<string, number>>;
    readonly sourceInteractionCounts: Readonly<Record<string, number>>;
    readonly severityCounts: Readonly<Record<string, number>>;
    readonly skippedRecords: Readonly<Record<string, number>>;
  };
  readonly indexes: readonly string[];
  readonly outputs: {
    readonly db: { readonly path: string; readonly bytes: number; readonly sha256: string };
    readonly gz: { readonly path: string; readonly bytes: number; readonly sha256: string; readonly gzipLevel: number; readonly maxBytesBudget: number };
  };
  readonly coverageAndGaps: {
    readonly covered: readonly string[];
    readonly knownGaps: readonly string[];
  };
}

export function manifestPathFor(dbPath: string): string {
  return dbPath.endsWith('.db') ? `${dbPath.slice(0, -3)}.manifest.json` : `${dbPath}.manifest.json`;
}

/** 优先选用本机一键升级生成的 takepill.local.*（含 iDISK），否则回退到随仓提供的纯 DDInter 公共库。 */
export function resolvePreferredDbPath(): string {
  if (process.env.TAKEPILL_USE_PUBLIC_DB === '1') {
    return DEFAULT_OUTPUT;
  }
  if (existsSync(`${LOCAL_OUTPUT}.gz`) && existsSync(manifestPathFor(LOCAL_OUTPUT))) {
    return LOCAL_OUTPUT;
  }
  return DEFAULT_OUTPUT;
}

export function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** 以最高压缩级别（level 9）生成 Web 分发用的 gzip 药库。 */
export function gzipDatabase(data: Uint8Array): Uint8Array {
  if (data.byteLength === 0) throw new Error('无法压缩空数据库');
  return new Uint8Array(gzipSync(data, { level: GZIP_LEVEL }));
}

/** gzip 产物必须低于 10 MiB 体积预算，否则 Web 首次加载体验不可接受。 */
export function assertGzBudget(gzBytes: number): void {
  if (!Number.isInteger(gzBytes) || gzBytes <= 0) throw new Error(`takepill.db.gz 体积非法：${gzBytes}`);
  if (gzBytes >= MAX_GZ_BYTES) throw new Error(`takepill.db.gz 体积 ${gzBytes} 字节，超出 ${MAX_GZ_BYTES} 字节预算`);
}

export const ddinterCodes = ['A', 'B', 'D', 'H', 'L', 'P', 'R', 'V'] as const;
export const ddinterPaths = ddinterCodes.map((code) => join(DDINTER_DIR, `ddinter_downloads_code_${code}.csv`));
export const dsiPath = join(IDISK_DIR, 'DSI.csv');
export const dsiDPath = join(IDISK_DIR, 'dsi_d.csv');

export function databaseVersionFor(allInputs: readonly ManifestInputFile[], scriptVersion: string): string {
  const inputDigest = sha256Hex(
    new TextEncoder().encode(
      `${SCHEMA_VERSION}\n${scriptVersion}\n${allInputs.map((item) => `${item.path}:${item.sha256}`).join('\n')}`,
    ),
  );
  return `db-v${SCHEMA_VERSION}-${inputDigest.slice(0, 12)}`;
}

export function sourcesFor(ddinterInputs: readonly ManifestInputFile[], dsiInput: ManifestInputFile, dsiDInput: ManifestInputFile,
  dates: readonly [string | null, string | null]): ManifestSourceRecord[] {
  return [
    {
      id: 'DDINTER',
      name: 'DDInter 2.0 (Drug-Drug Interaction Database)',
      version: '2.0',
      publishedOrDownloadedAt: dates[0],
      dateStatus: dates[0] ? 'MAINTAINER_REPORTED' : 'UNKNOWN',
      license: 'CC BY-NC-SA 4.0',
      commercialUseAllowed: false,
      attribution: '中南大学湘雅药学院 DDInter 2.0 (https://ddinter2.scbdd.com/)',
      modifications: '抽取 8 个 ATC 分类 CSV 中的药物编号、名称与相互作用分级（Major/Moderate/Minor/Unknown），按范式化结构写入 drugs 与 interactions 表并打包为 SQLite/GZIP。',
      inputFiles: ddinterInputs,
    },
    {
      id: 'IDISK',
      name: 'iDISK 2.0 (Integrated Dietary Supplement Knowledgebase)',
      version: '2.0',
      publishedOrDownloadedAt: dates[1],
      dateStatus: dates[1] ? 'MAINTAINER_REPORTED' : 'UNKNOWN',
      license: 'Apache License 2.0 (repository) + third-party sources (NIH DSLD, LNHPD, MSKCC)',
      commercialUseAllowed: false,
      attribution: 'Yu Hou, Jeffrey R. Bishop, Hongfang Liu, Rui Zhang (J Med Internet Res 2025;27:e67677)',
      modifications: '抽取 DSI.csv 膳食补充剂实体与 dsi_d.csv 中的 interacts_with 关系及来源说明；跳过缺失名称记录且未捆绑体积过大的 DSP.csv。',
      inputFiles: [dsiInput, dsiDInput],
    },
  ];

}

export function ddinterOnlySourcesFor(
  ddinterInputs: readonly ManifestInputFile[],
  ddinterDate: string | null,
): ManifestSourceRecord[] {
  return [
    {
      id: 'DDINTER',
      name: 'DDInter 2.0 (Drug-Drug Interaction Database)',
      version: '2.0',
      publishedOrDownloadedAt: ddinterDate,
      dateStatus: ddinterDate ? 'MAINTAINER_REPORTED' : 'UNKNOWN',
      license: 'CC BY-NC-SA 4.0',
      commercialUseAllowed: false,
      attribution: '中南大学湘雅药学院 DDInter 2.0 (https://ddinter2.scbdd.com/)',
      modifications: '抽取 8 个 ATC 分类 CSV 中的药物编号、名称与相互作用分级（Major/Moderate/Minor/Unknown），按范式化结构写入 drugs 与 interactions 表并打包为 SQLite/GZIP。',
      inputFiles: ddinterInputs,
    },
  ];
}

export const publicCoverageAndGaps = {
  covered: [
    'DDInter 2.0 药物相互作用记录（A/B/D/H/L/P/R/V 分类）',
  ],
  knownGaps: [
    '仅收录已知相互作用；相互作用表空查询不能证明安全，统一保持 UNKNOWN',
    '未收录未在 DDInter/iDISK 中映射的商品名、中成药与冷门草药',
    'DDInter 按 CC BY-NC-SA 4.0 使用，不可直接用于未获授权的商业分发',
    '不含 iDISK 2.0 膳食补充剂库；如需补齐保健品交互，可在本机运行 pnpm run db:add-idisk 自行接入（仅限本机自用）',
  ],
};

export const coverageAndGaps = {
  covered: [
    'DDInter 2.0 药物相互作用记录（A/B/D/H/L/P/R/V 分类）',
    'iDISK 2.0 膳食补充剂实体（DSI.csv）与药物关系（dsi_d.csv）',
  ],
  knownGaps: [
    '仅收录已知相互作用；相互作用表空查询不能证明安全，统一保持 UNKNOWN',
    '未收录未在 DDInter/iDISK 中映射的商品名、中成药与冷门草药',
    '未捆绑体积过大的 DSP.csv 商业补充剂标签库',
    'DDInter 按 CC BY-NC-SA 4.0 使用，不可直接用于未获授权的商业分发',
    'iDISK 第三方材料再分发授权未核清；混合药库仅限本地，禁止公开或商业分发',
  ],
};

// Only the existing local v1 snapshot is grandfathered. Its mtime-derived dates are NOT provenance.
const LEGACY_DIGEST = '16972a66c5424719db95d48a5e318872822366ad5c59c9a46b8f2056dbafb8f4';
export const LOCAL_WARNING = 'LOCAL_ONLY：DDInter 非商业限制，iDISK 第三方授权未核清，不得公开或商业分发。';
export const PUBLIC_NONCOMMERCIAL_NOTICE = 'NONCOMMERCIAL_DDINTER_ONLY：基于 DDInter 2.0（CC BY-NC-SA 4.0）与中文别名表，不含 iDISK 第三方补充剂数据；限非商业使用。';

export function validateDates(builtAt: string, dates: readonly (string | null)[]): void {
  ok(typeof builtAt === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(builtAt) &&
    Number.isFinite(Date.parse(builtAt)) && new Date(builtAt).toISOString() === builtAt.replace(/(\d\d:\d\d:\d\d)Z$/, '$1.000Z'), '构建时间必须是有效 UTC 时间');
  for (const date of dates) {
    if (date === null) continue;
    ok(typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().slice(0, 10) === date && date <= builtAt.slice(0, 10), '来源日期无效或晚于构建时间');
  }
}

function checkCounts(counts: Readonly<Record<string, number>>, keys: string[], min: number): number {
  deepStrictEqual(Object.keys(counts).sort(), keys.sort(), 'manifest 统计项不完整');
  for (const value of Object.values(counts)) ok(Number.isSafeInteger(value) && value >= min, 'manifest 统计值非法');
  return Object.values(counts).reduce((a, b) => a + b, 0);
}

export function parseManifest(raw: string, dbPath: string): DatabaseManifest {
  const m: DatabaseManifest & { manifestSha256?: string } = JSON.parse(raw);
  if (m.manifestVersion === 1) {
    equal(sha256Hex(Buffer.from(JSON.stringify(m))), LEGACY_DIGEST, '旧版 manifest SHA-256 不匹配，拒绝使用未核对的快照');
    return m;
  }
  equal(m.manifestVersion, 2, 'manifest 版本不支持');
  // Detect accidental changes to non-SQL metadata too. This checksum is not a publisher signature.
  const { manifestSha256, ...payload } = m;
  equal(manifestSha256, sha256Hex(Buffer.from(JSON.stringify(payload))), 'manifest SHA-256 不匹配');
  ok(m.distribution === 'LOCAL_ONLY' || m.distribution === 'NONCOMMERCIAL_DDINTER_ONLY', '药库 distribution 声明不支持');
  equal(m.schemaVersion, SCHEMA_VERSION);
  equal(m.cleaningScriptVersion, CLEANING_SCRIPT_VERSION);
  deepStrictEqual(m.indexes, REQUIRED_INDEXES, 'manifest 索引不匹配');
  const isPublic = m.distribution === 'NONCOMMERCIAL_DDINTER_ONLY';
  deepStrictEqual(m.coverageAndGaps, isPublic ? publicCoverageAndGaps : coverageAndGaps, 'manifest 覆盖与缺口不匹配');
  let files: ManifestInputFile[];
  if (isPublic) {
    const [dd] = m.sources;
    ok(dd && m.sources.length === 1 && dd.id === 'DDINTER', '公共版来源不完整');
    const dates = [dd.publishedOrDownloadedAt] as const;
    validateDates(m.builtAt, dates);
    files = [...dd.inputFiles];
    deepStrictEqual(files.map((f) => f.path), ddinterPaths.map((p) => relative(ROOT, p).replaceAll('\\', '/')), '输入路径不匹配');
    deepStrictEqual(m.sources, ddinterOnlySourcesFor(files, dates[0]), '来源或许可不匹配');
    equal(m.databaseVersion, databaseVersionFor(files, CLEANING_SCRIPT_VERSION), '输入摘要与数据库版本不匹配');
  } else {
    const [dd, idisk] = m.sources;
    ok(dd && idisk && m.sources.length === 2, '来源不完整');
    const dates = [dd.publishedOrDownloadedAt, idisk.publishedOrDownloadedAt] as const;
    validateDates(m.builtAt, dates);
    files = [...dd.inputFiles, ...idisk.inputFiles];
    deepStrictEqual(files.map((f) => f.path), [...ddinterPaths, dsiPath, dsiDPath].map((p) => relative(ROOT, p).replaceAll('\\', '/')), '输入路径不匹配');
    deepStrictEqual(m.sources, sourcesFor(files.slice(0, -2), files.at(-2)!, files.at(-1)!, dates), '来源或许可不匹配');
    equal(m.databaseVersion, databaseVersionFor(files, CLEANING_SCRIPT_VERSION), '输入摘要与数据库版本不匹配');
  }
  const { db, gz } = m.outputs;
  for (const file of [...files, db, gz]) {
    ok(typeof file.sha256 === 'string' && /^[0-9a-f]{64}$/.test(file.sha256), '缺少有效 SHA-256');
    ok(Number.isSafeInteger(file.bytes) && file.bytes > 0, '文件大小非法');
  }
  equal(db.path, basename(dbPath));
  equal(gz.path, `${db.path}.gz`);
  equal(gz.gzipLevel, GZIP_LEVEL);
  equal(gz.maxBytesBudget, MAX_GZ_BYTES);
  assertGzBudget(gz.bytes);
  const c = m.counts;
  if (isPublic) {
    equal(checkCounts(c.sourceDrugCounts, ['DDINTER'], 1), c.drugs);
    equal(checkCounts(c.sourceInteractionCounts, ['DDINTER'], 1), c.interactions);
    equal(checkCounts(c.severityCounts, ['MAJOR', 'MODERATE', 'MINOR', 'UNKNOWN'], 1), c.interactions);
    checkCounts(c.skippedRecords, ['DUPLICATE_INTERACTIONS'], 0);
  } else {
    equal(checkCounts(c.sourceDrugCounts, ['DDINTER', 'IDISK_DSI', 'IDISK_D'], 1), c.drugs);
    equal(checkCounts(c.sourceInteractionCounts, ['DDINTER', 'IDISK'], 1), c.interactions);
    equal(checkCounts(c.severityCounts, ['MAJOR', 'MODERATE', 'MINOR', 'UNKNOWN'], 1), c.interactions);
    checkCounts(c.skippedRecords, ['DSI_MISSING_NAME', 'DUPLICATE_INTERACTIONS'], 0);
  }
  return m;
}

export async function readBundle(dbPath: string) {
  const manifest = parseManifest(await readFile(manifestPathFor(dbPath), 'utf8'), dbPath);
  const gz = await readFile(`${dbPath}.gz`);
  assertGzBudget(gz.length);
  equal(gz.length, manifest.outputs.gz.bytes, 'gzip 字节数不匹配');
  equal(sha256Hex(gz), manifest.outputs.gz.sha256, 'gzip SHA-256 不匹配');
  const bytes = gunzipSync(gz, { maxOutputLength: Math.min(manifest.outputs.db.bytes, 128 * 1024 * 1024) });
  equal(bytes.length, manifest.outputs.db.bytes, '解压后字节数不匹配');
  equal(sha256Hex(bytes), manifest.outputs.db.sha256, '解压后 SQLite SHA-256 不匹配');
  equal(bytes.subarray(0, 16).toString('latin1'), 'SQLite format 3\0', '解压后不是 SQLite');
  return { manifest, gz, bytes };
}

export async function verifyWebCopy(path: string, expected: Buffer, required: boolean): Promise<boolean> {
  // Only a missing directory entry is optional. Broken links, read errors and mismatches must fail.
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (!required && error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!info) return false;
  ok(info.isFile() && info.size === expected.length && (await readFile(path)).equals(expected),
    'Web 端拷贝与核心构建产物不一致；请隔离旧副本后从已校验的核心产物重新准备');
  return true;
}
