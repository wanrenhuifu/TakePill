import { insertDDInter, createSchema, insertDrug, insertInteraction } from './ddinter';
import initSqlJs from 'sql.js';
import { link, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nonBlank, parseCsvRecords, requireColumns } from './csv';
import {
  assertGzBudget, CLEANING_SCRIPT_VERSION, coverageAndGaps, databaseVersionFor, ddinterPaths,
  DEFAULT_OUTPUT, dsiDPath, dsiPath, GZIP_LEVEL, gzipDatabase, manifestPathFor, MAX_GZ_BYTES,
  REQUIRED_INDEXES, ROOT, SCHEMA_VERSION, sha256Hex, sourcesFor, validateDates, LOCAL_WARNING, type DatabaseManifest,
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

// Commit the manifest last. Hard links are exclusive even if another build wins the race.
async function stageAndVerify(output: string, data: Uint8Array, gz: Uint8Array, manifest: DatabaseManifest) {
  await mkdir(dirname(output), { recursive: true });
  const stage = await mkdtemp(join(dirname(output), '.takepill-'));
  const dbPath = join(stage, basename(output));
  const created: string[] = [];
  try {
    await writeFile(dbPath, data);
    await writeFile(`${dbPath}.gz`, gz);
    const manifestSha256 = sha256Hex(Buffer.from(JSON.stringify(manifest)));
    await writeFile(manifestPathFor(dbPath), `${JSON.stringify({ ...manifest, manifestSha256 }, null, 2)}\n`);
    await verifyDatabaseArtifacts({ dbPath, webGzPath: join(stage, 'web', 'takepill.db.gz'), verifyInputs: true });
    for (const target of [output, `${output}.gz`, manifestPathFor(output)]) {
      await link(join(stage, basename(target)), target);
      created.push(target);
    }
  } catch (error) {
    for (const path of created.reverse()) await rm(path);
    throw error;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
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
    const metadataEntries: readonly [string, string][] = [
      ['schema_version', SCHEMA_VERSION],
      ['database_version', databaseVersion],
      ['cleaning_script_version', CLEANING_SCRIPT_VERSION],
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

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  await buildDatabase(process.argv[2] ? resolve(process.argv[2]) : DEFAULT_OUTPUT);
}
