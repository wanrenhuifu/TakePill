import { insertDDInter, createSchema, insertDrug, insertInteraction } from './ddinter';
import { insertDrugAliases } from './cn-aliases';
import initSqlJs from 'sql.js';
import { link, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nonBlank, parseCsvRecords, requireColumns } from './csv';
import {
  assertGzBudget, CLEANING_SCRIPT_VERSION, coverageAndGaps, databaseVersionFor, ddinterOnlySourcesFor, ddinterPaths,
  DEFAULT_OUTPUT, dsiDPath, dsiPath, GZIP_LEVEL, gzipDatabase, LOCAL_OUTPUT, LOCAL_WARNING, manifestPathFor, MAX_GZ_BYTES,
  PUBLIC_NONCOMMERCIAL_NOTICE, publicCoverageAndGaps, readBundle, REQUIRED_INDEXES, ROOT, SCHEMA_VERSION, sha256Hex,
  sourcesFor, validateDates, type DatabaseManifest, type ManifestInputFile,
} from './artifacts';
import { verifyDatabaseArtifacts } from './verify';
export * from './artifacts';

const DSI_HEADER = ['iDISK_ID', 'Name', 'CUI', 'Background', 'Safety', 'Mechanism of action', 'Source Material', 'Common Names', 'NHP_Name', 'DSLD_Name', 'MSKCC_Name', 'NM_Name'] as const;
const DSI_D_HEADER = ['DSI', 'Relation', 'D', 'Source', 'Interaction Rating', 'Source_Description'] as const;

export interface BuildStats {
  readonly output: string;
  readonly bytes: number;
  readonly gzOutput: string;
  readonly gzBytes: number;
  readonly manifestOutput: string;
  readonly databaseVersion: string;
  readonly drugs: number;
  readonly interactions: number;
  readonly severityCounts: Readonly<Record<string, number>>;
  readonly skippedRecords: Readonly<Record<string, number>>;
}

// Commit the manifest last. Hard links are exclusive unless overwrite is explicitly enabled.
async function stageAndVerify(
  output: string,
  data: Uint8Array,
  gz: Uint8Array,
  manifest: DatabaseManifest,
  options?: { readonly overwrite?: boolean; readonly verifyInputs?: boolean },
) {
  await mkdir(dirname(output), { recursive: true });
  const stage = await mkdtemp(join(dirname(output), '.takepill-'));
  const dbPath = join(stage, basename(output));
  const created: string[] = [];
  const overwrite = options?.overwrite ?? false;
  try {
    await writeFile(dbPath, data);
    await writeFile(`${dbPath}.gz`, gz);
    const manifestSha256 = sha256Hex(Buffer.from(JSON.stringify(manifest)));
    await writeFile(manifestPathFor(dbPath), `${JSON.stringify({ ...manifest, manifestSha256 }, null, 2)}\n`);
    await verifyDatabaseArtifacts({
      dbPath,
      webGzPath: join(stage, 'web', 'takepill.db.gz'),
      verifyInputs: options?.verifyInputs ?? true,
    });
    for (const target of [output, `${output}.gz`, manifestPathFor(output)]) {
      const staged = join(stage, basename(target));
      if (overwrite) {
        await rename(staged, target);
      } else {
        await link(staged, target);
      }
      created.push(target);
    }
  } catch (error) {
    if (!overwrite) {
      for (const path of created.reverse()) await rm(path, { force: true });
    }
    throw error;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

function collectStats(
  SQL: Awaited<ReturnType<typeof initSqlJs>>,
  data: Uint8Array,
): {
  actualDrugs: number;
  actualInteractions: number;
  actualSeverityCounts: Record<string, number>;
  sourceDrugCounts: Record<string, number>;
  sourceInteractionCounts: Record<string, number>;
} {
  const checkDb = new SQL.Database(data);
  try {
    const actualDrugs = Number(checkDb.exec('SELECT count(*) FROM drugs')[0]?.values[0]?.[0] ?? 0);
    const actualInteractions = Number(checkDb.exec('SELECT count(*) FROM interactions')[0]?.values[0]?.[0] ?? 0);
    const unknownRows = Number(checkDb.exec("SELECT count(*) FROM interactions WHERE severity = 'UNKNOWN'")[0]?.values[0]?.[0] ?? 0);
    const actualSeverityRows = checkDb.exec('SELECT severity, count(*) FROM interactions GROUP BY severity')[0]?.values ?? [];
    const actualSeverityCounts: Record<string, number> = { MAJOR: 0, MODERATE: 0, MINOR: 0, UNKNOWN: 0 };
    for (const row of actualSeverityRows) actualSeverityCounts[String(row[0])] = Number(row[1]);
    const sourceDrugRows = checkDb.exec('SELECT source, count(*) FROM drugs GROUP BY source')[0]?.values ?? [];
    const sourceDrugCounts: Record<string, number> = {};
    for (const row of sourceDrugRows) sourceDrugCounts[String(row[0])] = Number(row[1]);
    const sourceInteractionRows = checkDb.exec('SELECT source, count(*) FROM interactions GROUP BY source')[0]?.values ?? [];
    const sourceInteractionCounts: Record<string, number> = {};
    for (const row of sourceInteractionRows) sourceInteractionCounts[String(row[0])] = Number(row[1]);
    if (actualDrugs === 0 || actualInteractions === 0 || unknownRows === 0) {
      throw new Error('数据库自检失败：核心表没有预期记录');
    }
    return { actualDrugs, actualInteractions, actualSeverityCounts, sourceDrugCounts, sourceInteractionCounts };
  } finally {
    checkDb.close();
  }
}

function insertIdiskRecords(
  db: import('sql.js').Database,
  drugs: Map<string, number>,
  dsiBytes: Uint8Array,
  dsiDBytes: Uint8Array,
  dsiLabel = dsiPath,
  dsiDLabel = dsiDPath,
): { attemptedInteractions: number; missingNames: number } {
  let attemptedInteractions = 0;
  let missingNames = 0;
  const dsiRecords = parseCsvRecords(dsiLabel, DSI_HEADER, new TextDecoder('utf-8', { fatal: true }).decode(dsiBytes));
  for (const record of dsiRecords) {
    const [sourceId, name, , background, safety, mechanism] = requireColumns(record, DSI_HEADER, DSI_HEADER.length, dsiLabel);
    const trimmedSourceId = nonBlank(sourceId, dsiLabel, record, 'iDISK_ID');
    if (!name?.trim()) {
      missingNames += 1;
      continue;
    }
    insertDrug(db, drugs, 'IDISK_DSI', trimmedSourceId, name.trim(), [background, safety, mechanism].filter(Boolean).join('\n') || null);
  }
  const dsiDRecords = parseCsvRecords(dsiDLabel, DSI_D_HEADER, new TextDecoder('utf-8', { fatal: true }).decode(dsiDBytes));
  for (const record of dsiDRecords) {
    const [dsi, relation, d, source, rating, description] = requireColumns(record, DSI_D_HEADER, DSI_D_HEADER.length, dsiDLabel);
    if (relation.trim() !== 'interacts_with') throw new Error(`dsi_d.csv:${record.line}: 未知关系`);
    const a = drugs.get('IDISK_DSI\u0000' + nonBlank(dsi, dsiDLabel, record, 'DSI'));
    if (a === undefined) throw new Error(`dsi_d.csv:${record.line}: 未找到对应的 DSI 实体`);
    const b = insertDrug(db, drugs, 'IDISK_D', nonBlank(d, dsiDLabel, record, 'D'), nonBlank(d, dsiDLabel, record, 'D'), null);
    const normalizedRating = rating.trim().toUpperCase();
    const level = normalizedRating === 'MAJOR' || normalizedRating === 'MODERATE' || normalizedRating === 'MINOR' ? normalizedRating : 'UNKNOWN';
    insertInteraction(db, a, b, level, 'IDISK', relation.trim(), `dsi_d:${record.line}`, [source, description].filter(Boolean).join('\n') || 'iDISK 交互关系未提供等级');
    attemptedInteractions += 1;
  }
  return { attemptedInteractions, missingNames };
}

export async function buildDatabase(output = DEFAULT_OUTPUT): Promise<BuildStats> {
  const builtAt = process.env.TAKEPILL_DB_BUILT_AT ?? new Date().toISOString();
  const dates = [process.env.TAKEPILL_DDINTER_DATE ?? null, process.env.TAKEPILL_IDISK_DATE ?? null] as const;
  validateDates(builtAt, dates);
  for (const path of [output, `${output}.gz`, manifestPathFor(output)]) {
    const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (existing) throw new Error(`拒绝覆盖 ${path}；请在新的隔离目录构建并验证后再人工切换。`);
  }
  console.warn(LOCAL_WARNING);
  const paths = [...ddinterPaths, dsiPath, dsiDPath];
  // Hash exactly the bytes we parse, never a separate read of a mutable input.
  const contents = await Promise.all(paths.map((path) => readFile(path)));
  const inputs = paths.map((path, i) => ({
    path: relative(ROOT, path).replaceAll('\\', '/'), bytes: contents[i].length, sha256: sha256Hex(contents[i]),
  }));
  const readRecords = (path: string, header: readonly string[]) =>
    parseCsvRecords(path, header, new TextDecoder('utf-8', { fatal: true }).decode(contents[paths.indexOf(path)]));
  const databaseVersion = databaseVersionFor(inputs, CLEANING_SCRIPT_VERSION);
  const sources = sourcesFor(inputs.slice(0, -2), inputs.at(-2)!, inputs.at(-1)!, dates);
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  createSchema(db);
  const drugs = new Map<string, number>();
  const skippedRecords = { DSI_MISSING_NAME: 0, DUPLICATE_INTERACTIONS: 0 };
  let interactions = 0;
  db.run('BEGIN');
  try {
    interactions += insertDDInter(db, drugs, contents);

    for (const record of readRecords(dsiPath, DSI_HEADER)) {
      const [sourceId, name, , background, safety, mechanism] = requireColumns(record, DSI_HEADER, DSI_HEADER.length, dsiPath);
      const trimmedSourceId = nonBlank(sourceId, dsiPath, record, 'iDISK_ID');
      if (!name?.trim()) {
        skippedRecords.DSI_MISSING_NAME += 1;
        continue;
      }
      insertDrug(db, drugs, 'IDISK_DSI', trimmedSourceId, name.trim(), [background, safety, mechanism].filter(Boolean).join('\n') || null);
    }
    for (const record of readRecords(dsiDPath, DSI_D_HEADER)) {
      const [dsi, relation, d, source, rating, description] = requireColumns(record, DSI_D_HEADER, DSI_D_HEADER.length, dsiDPath);
      if (relation.trim() !== 'interacts_with') throw new Error(`dsi_d.csv:${record.line}: 未知关系`);
      const a = drugs.get('IDISK_DSI\u0000' + nonBlank(dsi, dsiDPath, record, 'DSI'));
      if (a === undefined) throw new Error(`dsi_d.csv:${record.line}: 未找到对应的 DSI 实体`);
      const b = insertDrug(db, drugs, 'IDISK_D', nonBlank(d, dsiDPath, record, 'D'), nonBlank(d, dsiDPath, record, 'D'), null);
      const normalizedRating = rating.trim().toUpperCase();
      const level = normalizedRating === 'MAJOR' || normalizedRating === 'MODERATE' || normalizedRating === 'MINOR' ? normalizedRating : 'UNKNOWN';
      insertInteraction(db, a, b, level, 'IDISK', relation.trim(), `dsi_d:${record.line}`, [source, description].filter(Boolean).join('\n') || 'iDISK 交互关系未提供等级');
      interactions += 1;

    }

    skippedRecords.DUPLICATE_INTERACTIONS = interactions - Number(db.exec('SELECT count(*) FROM interactions')[0].values[0][0]);
    const aliasStats = await insertDrugAliases(db);
    console.log('Drug aliases built:', JSON.stringify(aliasStats));
    const metadataEntries: readonly [string, string][] = [
      ['schema_version', SCHEMA_VERSION],
      ['database_version', databaseVersion],
      ['cleaning_script_version', CLEANING_SCRIPT_VERSION],
      ['alias_count', String(aliasStats.total)],
      // Wall clock belongs in the manifest, not in otherwise identical SQLite bytes.
      ['skipped_records_json', JSON.stringify(skippedRecords)],
      ['sources_json', JSON.stringify(sources.map(({ id, name, version, license }) => ({ id, name, version, license })))],
    ];
    for (const [key, value] of metadataEntries) {
      db.run('INSERT INTO metadata (key, value) VALUES (?, ?)', [key, value]);
    }
    db.run('COMMIT');
  } catch (error) {
    db.run('ROLLBACK');
    db.close();
    throw error;
  }
  db.run('VACUUM');
  const data = db.export();
  const checkDb = new SQL.Database(data);
  const actualDrugs = Number(checkDb.exec('SELECT count(*) FROM drugs')[0]?.values[0]?.[0] ?? 0);
  const actualInteractions = Number(checkDb.exec('SELECT count(*) FROM interactions')[0]?.values[0]?.[0] ?? 0);
  const unknownRows = Number(checkDb.exec("SELECT count(*) FROM interactions WHERE severity = 'UNKNOWN'")[0]?.values[0]?.[0] ?? 0);
  const actualSeverityRows = checkDb.exec('SELECT severity, count(*) FROM interactions GROUP BY severity')[0]?.values ?? [];
  const actualSeverityCounts: Record<string, number> = { MAJOR: 0, MODERATE: 0, MINOR: 0, UNKNOWN: 0 };
  for (const row of actualSeverityRows) actualSeverityCounts[String(row[0])] = Number(row[1]);
  const sourceDrugRows = checkDb.exec('SELECT source, count(*) FROM drugs GROUP BY source')[0]?.values ?? [];
  const sourceDrugCounts: Record<string, number> = {};
  for (const row of sourceDrugRows) sourceDrugCounts[String(row[0])] = Number(row[1]);
  const sourceInteractionRows = checkDb.exec('SELECT source, count(*) FROM interactions GROUP BY source')[0]?.values ?? [];
  const sourceInteractionCounts: Record<string, number> = {};
  for (const row of sourceInteractionRows) sourceInteractionCounts[String(row[0])] = Number(row[1]);
  if (actualDrugs === 0 || actualInteractions === 0 || unknownRows === 0) throw new Error('数据库自检失败：核心表没有预期记录');
  checkDb.close();
  db.close();
  const bytes = data.byteLength;
  // 保留未压缩 .db 供 Node 测试与 evals 直接读取，同时生成供浏览器分发的 .gz。
  const gzBytes = gzipDatabase(data);
  assertGzBudget(gzBytes.byteLength);
  const gzOutput = `${output}.gz`;


  const manifestOutput = manifestPathFor(output);
  const manifest: DatabaseManifest = {
    manifestVersion: 2,
    distribution: 'LOCAL_ONLY',
    schemaVersion: SCHEMA_VERSION,
    databaseVersion,
    cleaningScriptVersion: CLEANING_SCRIPT_VERSION,
    builtAt,
    sources,
    counts: {
      drugs: actualDrugs,
      interactions: actualInteractions,
      sourceDrugCounts,
      sourceInteractionCounts,
      severityCounts: actualSeverityCounts,
      skippedRecords,
    },
    indexes: [...REQUIRED_INDEXES],
    outputs: {
      db: {
        path: basename(output),
        bytes,
        sha256: sha256Hex(data),
      },
      gz: {
        path: basename(gzOutput),
        bytes: gzBytes.byteLength,
        sha256: sha256Hex(gzBytes),
        gzipLevel: GZIP_LEVEL,
        maxBytesBudget: MAX_GZ_BYTES,
      },
    },
    coverageAndGaps,
  };
  await stageAndVerify(output, data, gzBytes, manifest);

  const stats: BuildStats = {
    output,
    bytes,
    gzOutput,
    gzBytes: gzBytes.byteLength,
    manifestOutput,
    databaseVersion,
    drugs: actualDrugs,
    interactions: actualInteractions,
    severityCounts: actualSeverityCounts,
    skippedRecords,
  };
  console.log(JSON.stringify(stats, null, 2));
  return stats;
}

export async function buildPublicDatabase(
  output = DEFAULT_OUTPUT,
  options?: { readonly overwrite?: boolean },
): Promise<BuildStats> {
  const builtAt = process.env.TAKEPILL_DB_BUILT_AT ?? new Date().toISOString();
  const ddinterDate = process.env.TAKEPILL_DDINTER_DATE ?? null;
  validateDates(builtAt, [ddinterDate]);
  const overwrite = options?.overwrite ?? false;
  if (!overwrite) {
    for (const path of [output, `${output}.gz`, manifestPathFor(output)]) {
      const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (existing) throw new Error(`拒绝覆盖 ${path}；请在新的隔离目录构建并验证后再人工切换。`);
    }
  }
  console.warn(PUBLIC_NONCOMMERCIAL_NOTICE);
  const contents = await Promise.all(ddinterPaths.map((path) => readFile(path)));
  const inputs: ManifestInputFile[] = ddinterPaths.map((path, i) => ({
    path: relative(ROOT, path).replaceAll('\\', '/'),
    bytes: contents[i]!.length,
    sha256: sha256Hex(contents[i]!),
  }));
  const databaseVersion = databaseVersionFor(inputs, CLEANING_SCRIPT_VERSION);
  const sources = ddinterOnlySourcesFor(inputs, ddinterDate);
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  createSchema(db);
  const drugs = new Map<string, number>();
  let skippedRecords = { DUPLICATE_INTERACTIONS: 0 };
  db.run('BEGIN');
  try {
    const attempted = insertDDInter(db, drugs, contents);
    skippedRecords = {
      DUPLICATE_INTERACTIONS: attempted - Number(db.exec('SELECT count(*) FROM interactions')[0]!.values[0]![0]),
    };
    const aliasStats = await insertDrugAliases(db);
    console.log('Drug aliases built:', JSON.stringify(aliasStats));
    const metadataEntries: readonly [string, string][] = [
      ['schema_version', SCHEMA_VERSION],
      ['database_version', databaseVersion],
      ['cleaning_script_version', CLEANING_SCRIPT_VERSION],
      ['alias_count', String(aliasStats.total)],
      ['skipped_records_json', JSON.stringify(skippedRecords)],
      ['sources_json', JSON.stringify(sources.map(({ id, name, version, license }) => ({ id, name, version, license })))],
    ];
    for (const [key, value] of metadataEntries) {
      db.run('INSERT INTO metadata (key, value) VALUES (?, ?)', [key, value]);
    }
    db.run('COMMIT');
  } catch (error) {
    db.run('ROLLBACK');
    db.close();
    throw error;
  }
  db.run('VACUUM');
  const data = db.export();
  db.close();
  const { actualDrugs, actualInteractions, actualSeverityCounts, sourceDrugCounts, sourceInteractionCounts } = collectStats(SQL, data);
  const bytes = data.byteLength;
  const gzBytes = gzipDatabase(data);
  assertGzBudget(gzBytes.byteLength);
  const gzOutput = `${output}.gz`;
  const manifestOutput = manifestPathFor(output);
  const manifest: DatabaseManifest = {
    manifestVersion: 2,
    distribution: 'NONCOMMERCIAL_DDINTER_ONLY',
    schemaVersion: SCHEMA_VERSION,
    databaseVersion,
    cleaningScriptVersion: CLEANING_SCRIPT_VERSION,
    builtAt,
    sources,
    counts: {
      drugs: actualDrugs,
      interactions: actualInteractions,
      sourceDrugCounts,
      sourceInteractionCounts,
      severityCounts: actualSeverityCounts,
      skippedRecords,
    },
    indexes: [...REQUIRED_INDEXES],
    outputs: {
      db: { path: basename(output), bytes, sha256: sha256Hex(data) },
      gz: { path: basename(gzOutput), bytes: gzBytes.byteLength, sha256: sha256Hex(gzBytes), gzipLevel: GZIP_LEVEL, maxBytesBudget: MAX_GZ_BYTES },
    },
    coverageAndGaps: publicCoverageAndGaps,
  };
  await stageAndVerify(output, data, gzBytes, manifest, { overwrite, verifyInputs: true });
  const stats: BuildStats = {
    output, bytes, gzOutput, gzBytes: gzBytes.byteLength, manifestOutput, databaseVersion,
    drugs: actualDrugs, interactions: actualInteractions, severityCounts: actualSeverityCounts, skippedRecords,
  };
  console.log(JSON.stringify(stats, null, 2));
  return stats;
}

export interface UpgradeIdiskOptions {
  readonly baseDbPath?: string;
  readonly output?: string;
  readonly dsiFile?: string;
  readonly dsiDFile?: string;
  readonly idiskDate?: string | null;
  readonly overwrite?: boolean;
}

/**
 * 在不依赖 8 份 DDInter 原始 CSV 的情况下，基于已校验的公共 DDInter 压缩药库增量合入 iDISK 2.0，
 * 输出到默认被 gitignore 的 takepill.local.{db,db.gz,manifest.json}。
 */
export async function upgradePublicWithIdisk(options?: UpgradeIdiskOptions): Promise<BuildStats> {
  const baseDbPath = resolve(options?.baseDbPath ?? DEFAULT_OUTPUT);
  const output = resolve(options?.output ?? LOCAL_OUTPUT);
  const overwrite = options?.overwrite ?? true;
  const builtAt = process.env.TAKEPILL_DB_BUILT_AT ?? new Date().toISOString();
  const idiskDate = options?.idiskDate !== undefined ? options.idiskDate : (process.env.TAKEPILL_IDISK_DATE ?? null);
  const base = await readBundle(baseDbPath);
  const ddinterSource = base.manifest.sources.find((source) => source.id === 'DDINTER');
  if (!ddinterSource) throw new Error('基础药库 manifest 缺少 DDINTER 来源记录');
  validateDates(builtAt, [ddinterSource.publishedOrDownloadedAt, idiskDate]);
  if (!overwrite) {
    for (const path of [output, `${output}.gz`, manifestPathFor(output)]) {
      const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (existing) throw new Error(`拒绝覆盖 ${path}；请在新的隔离目录构建并验证后再人工切换。`);
    }
  }
  console.warn(LOCAL_WARNING);
  const resolvedDsi = resolve(options?.dsiFile ?? dsiPath);
  const resolvedDsiD = resolve(options?.dsiDFile ?? dsiDPath);
  const [dsiBytes, dsiDBytes] = await Promise.all([readFile(resolvedDsi), readFile(resolvedDsiD)]);
  const dsiInput: ManifestInputFile = { path: 'fixtures/idisk/DSI.csv', bytes: dsiBytes.length, sha256: sha256Hex(dsiBytes) };
  const dsiDInput: ManifestInputFile = { path: 'fixtures/idisk/dsi_d.csv', bytes: dsiDBytes.length, sha256: sha256Hex(dsiDBytes) };
  const allInputs = [...ddinterSource.inputFiles, dsiInput, dsiDInput];
  const databaseVersion = databaseVersionFor(allInputs, CLEANING_SCRIPT_VERSION);
  const sources = sourcesFor(ddinterSource.inputFiles, dsiInput, dsiDInput, [ddinterSource.publishedOrDownloadedAt, idiskDate]);

  const SQL = await initSqlJs();
  const db = new SQL.Database(base.bytes);
  let skippedRecords = { DSI_MISSING_NAME: 0, DUPLICATE_INTERACTIONS: 0 };
  db.run('BEGIN');
  try {
    db.run("DELETE FROM interactions WHERE source = 'IDISK'");
    db.run("DELETE FROM drugs WHERE source IN ('IDISK_DSI', 'IDISK_D')");
    const drugs = new Map<string, number>();
    for (const row of db.exec('SELECT id, source, source_id FROM drugs')[0]?.values ?? []) {
      drugs.set(`${String(row[1])}\u0000${String(row[2])}`, Number(row[0]));
    }
    const baseDup = Number(base.manifest.counts.skippedRecords.DUPLICATE_INTERACTIONS ?? 0);
    const { attemptedInteractions, missingNames } = insertIdiskRecords(db, drugs, dsiBytes, dsiDBytes, resolvedDsi, resolvedDsiD);
    const insertedIdisk = Number(db.exec("SELECT count(*) FROM interactions WHERE source = 'IDISK'")[0]!.values[0]![0]);
    skippedRecords = {
      DSI_MISSING_NAME: missingNames,
      DUPLICATE_INTERACTIONS: baseDup + (attemptedInteractions - insertedIdisk),
    };
    const aliasStats = await insertDrugAliases(db);
    const totalAliases = Number(db.exec('SELECT count(*) FROM drug_aliases')[0]!.values[0]![0]);
    console.log('Drug aliases refreshed:', JSON.stringify({ ...aliasStats, tableTotal: totalAliases }));
    const metadataEntries: readonly [string, string][] = [
      ['schema_version', SCHEMA_VERSION],
      ['database_version', databaseVersion],
      ['cleaning_script_version', CLEANING_SCRIPT_VERSION],
      ['alias_count', String(totalAliases)],
      ['skipped_records_json', JSON.stringify(skippedRecords)],
      ['sources_json', JSON.stringify(sources.map(({ id, name, version, license }) => ({ id, name, version, license })))],
    ];
    for (const [key, value] of metadataEntries) {
      db.run('INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)', [key, value]);
    }
    db.run('COMMIT');
  } catch (error) {
    db.run('ROLLBACK');
    db.close();
    throw error;
  }
  db.run('VACUUM');
  const data = db.export();
  db.close();
  const { actualDrugs, actualInteractions, actualSeverityCounts, sourceDrugCounts, sourceInteractionCounts } = collectStats(SQL, data);
  const bytes = data.byteLength;
  const gzBytes = gzipDatabase(data);
  assertGzBudget(gzBytes.byteLength);
  const gzOutput = `${output}.gz`;
  const manifestOutput = manifestPathFor(output);
  const manifest: DatabaseManifest = {
    manifestVersion: 2,
    distribution: 'LOCAL_ONLY',
    schemaVersion: SCHEMA_VERSION,
    databaseVersion,
    cleaningScriptVersion: CLEANING_SCRIPT_VERSION,
    builtAt,
    sources,
    counts: {
      drugs: actualDrugs,
      interactions: actualInteractions,
      sourceDrugCounts,
      sourceInteractionCounts,
      severityCounts: actualSeverityCounts,
      skippedRecords,
    },
    indexes: [...REQUIRED_INDEXES],
    outputs: {
      db: { path: basename(output), bytes, sha256: sha256Hex(data) },
      gz: { path: basename(gzOutput), bytes: gzBytes.byteLength, sha256: sha256Hex(gzBytes), gzipLevel: GZIP_LEVEL, maxBytesBudget: MAX_GZ_BYTES },
    },
    coverageAndGaps,
  };
  await stageAndVerify(output, data, gzBytes, manifest, { overwrite, verifyInputs: false });
  const stats: BuildStats = {
    output, bytes, gzOutput, gzBytes: gzBytes.byteLength, manifestOutput, databaseVersion,
    drugs: actualDrugs, interactions: actualInteractions, severityCounts: actualSeverityCounts, skippedRecords,
  };
  console.log(JSON.stringify(stats, null, 2));
  return stats;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((arg) => arg.startsWith('--')));
  const positional = args.filter((arg) => !arg.startsWith('--'));
  const overwrite = flags.has('--overwrite');
  if (flags.has('--public')) {
    await buildPublicDatabase(positional[0] ? resolve(positional[0]) : DEFAULT_OUTPUT, { overwrite });
  } else if (flags.has('--upgrade-idisk')) {
    await upgradePublicWithIdisk({
      ...(positional[0] ? { output: resolve(positional[0]) } : {}),
      overwrite: true,
    });
  } else {
    await buildDatabase(positional[0] ? resolve(positional[0]) : DEFAULT_OUTPUT);
  }
}
