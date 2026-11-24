import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { constants as zlibConstants, gzipSync } from 'node:zlib';
import { nonBlank, readCsvRecords, requireColumns } from './csv';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const DDINTER_DIR = join(ROOT, 'fixtures/ddinter');
const IDISK_DIR = join(ROOT, 'fixtures/idisk');
export const DEFAULT_OUTPUT = join(ROOT, 'packages/core/assets/pillclear.db');
/** Web 端只分发压缩后的只读药库，未压缩 .db 仅供 Node 测试与评测使用。 */
export const MAX_GZ_BYTES = 10 * 1024 * 1024;
export const GZIP_LEVEL = zlibConstants.Z_BEST_COMPRESSION;
const DDINTER_HEADER = ['DDInterID_A', 'Drug_A', 'DDInterID_B', 'Drug_B', 'Level'] as const;
const DSI_HEADER = ['iDISK_ID', 'Name', 'CUI', 'Background', 'Safety', 'Mechanism of action', 'Source Material', 'Common Names', 'NHP_Name', 'DSLD_Name', 'MSKCC_Name', 'NM_Name'] as const;
const DSI_D_HEADER = ['DSI', 'Relation', 'D', 'Source', 'Interaction Rating', 'Source_Description'] as const;

export interface BuildStats {
  readonly output: string;
  readonly bytes: number;
  readonly gzOutput: string;
  readonly gzBytes: number;
  readonly drugs: number;
  readonly interactions: number;
  readonly severityCounts: Readonly<Record<string, number>>;
  readonly skippedRecords: Readonly<Record<string, number>>;
}

/** 以最高压缩级别（level 9）生成 Web 分发用的 gzip 药库。 */
export function gzipDatabase(data: Uint8Array): Uint8Array {
  if (data.byteLength === 0) throw new Error('无法压缩空数据库');
  return new Uint8Array(gzipSync(data, { level: GZIP_LEVEL }));
}

/** gzip 产物必须低于 10 MiB 体积预算，否则 Web 首次加载体验不可接受。 */
export function assertGzBudget(gzBytes: number): void {
  if (!Number.isInteger(gzBytes) || gzBytes <= 0) throw new Error(`pillclear.db.gz 体积非法：${gzBytes}`);
  if (gzBytes >= MAX_GZ_BYTES) throw new Error(`pillclear.db.gz 体积 ${gzBytes} 字节，超出 ${MAX_GZ_BYTES} 字节预算`);
}

function normalize(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase().replace(/[\s_]+/g, ' ');
}

function createSchema(db: Database): void {
  db.run(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE drugs (
      id INTEGER PRIMARY KEY,
      source TEXT NOT NULL,
      source_id TEXT NOT NULL,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL,
      evidence_text TEXT,
      UNIQUE(source, source_id)
    );
    CREATE TABLE interactions (
      id INTEGER PRIMARY KEY,
      drug_a_id INTEGER NOT NULL REFERENCES drugs(id),
      drug_b_id INTEGER NOT NULL REFERENCES drugs(id),
      severity TEXT NOT NULL CHECK(severity IN ('MAJOR','MODERATE','MINOR','UNKNOWN')),
      source TEXT NOT NULL,
      relation TEXT NOT NULL,
      source_record TEXT NOT NULL,
      evidence_text TEXT,
      UNIQUE(drug_a_id, drug_b_id, source, severity)
    );
    CREATE INDEX idx_drugs_name ON drugs(normalized_name);
    CREATE INDEX idx_drugs_source_id ON drugs(source, source_id);
    CREATE INDEX idx_interactions_forward ON interactions(drug_a_id, drug_b_id);
    CREATE INDEX idx_interactions_reverse ON interactions(drug_b_id, drug_a_id);
    CREATE INDEX idx_interactions_severity ON interactions(severity);
  `);
}

function insertDrug(db: Database, cache: Map<string, number>, source: string, sourceId: string, name: string, evidenceText: string | null): number {
  const key = `${source}\u0000${sourceId}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const existing = db.exec('SELECT id FROM drugs WHERE source = ? AND source_id = ?', [source, sourceId])[0]?.values[0]?.[0];
  if (typeof existing === 'number') {
    cache.set(key, existing);
    return existing;
  }
  db.run('INSERT INTO drugs (source, source_id, name, normalized_name, evidence_text) VALUES (?, ?, ?, ?, ?)', [source, sourceId, name, normalize(name), evidenceText]);
  const id = db.exec('SELECT last_insert_rowid() AS id')[0]?.values[0]?.[0];
  if (typeof id !== 'number') throw new Error(`无法创建药物记录 ${source}:${sourceId}`);
  cache.set(key, id);
  return id;
}

function severity(value: string, path: string, line: number): 'MAJOR' | 'MODERATE' | 'MINOR' | 'UNKNOWN' {
  const normalized = value.trim().toLocaleUpperCase();
  if (normalized === 'MAJOR' || normalized === 'MODERATE' || normalized === 'MINOR') return normalized;
  if (normalized === 'UNKNOWN') return 'UNKNOWN';
  throw new Error(`${path}:${line}: 未知 DDInter Level ${value}`);
}

function insertInteraction(db: Database, a: number, b: number, level: string, source: string, relation: string, record: string, evidenceText: string | null): void {
  const [drugAId, drugBId] = a < b ? [a, b] : [b, a];
  db.run(`INSERT OR IGNORE INTO interactions (drug_a_id, drug_b_id, severity, source, relation, source_record, evidence_text) VALUES (?, ?, ?, ?, ?, ?, ?)`, [drugAId, drugBId, level, source, relation, record, evidenceText]);
}

async function loadSqlJs(): Promise<SqlJsStatic> {
  return initSqlJs({ locateFile: (file) => resolve(ROOT, 'node_modules/.pnpm/sql.js@1.13.0/node_modules/sql.js/dist', file) });
}

export async function buildDatabase(output = DEFAULT_OUTPUT): Promise<BuildStats> {
  const SQL = await loadSqlJs();
  const db = new SQL.Database();
  createSchema(db);
  const drugs = new Map<string, number>();
  const severityCounts: Record<string, number> = { MAJOR: 0, MODERATE: 0, MINOR: 0, UNKNOWN: 0 };
  const skippedRecords: Record<string, number> = { DSI_MISSING_NAME: 0, DSP_NOT_INCLUDED: 1 };
  let interactions = 0;
  db.run('BEGIN');
  try {
    const ddinterFiles = ['A', 'B', 'D', 'H', 'L', 'P', 'R', 'V'];
    for (const code of ddinterFiles) {
      const path = join(DDINTER_DIR, `ddinter_downloads_code_${code}.csv`);
      const records = await readCsvRecords(path, DDINTER_HEADER);
      for (const record of records) {
        const [rawA, rawNameA, rawB, rawNameB, rawLevel] = requireColumns(record, DDINTER_HEADER, 5, path);
        const sourceA = nonBlank(rawA, path, record, 'DDInterID_A');
        const nameA = nonBlank(rawNameA, path, record, 'Drug_A');
        const sourceB = nonBlank(rawB, path, record, 'DDInterID_B');
        const nameB = nonBlank(rawNameB, path, record, 'Drug_B');
        const level = severity(nonBlank(rawLevel, path, record, 'Level'), path, record.line);
        const a = insertDrug(db, drugs, 'DDINTER', sourceA, nameA, null);
        const b = insertDrug(db, drugs, 'DDINTER', sourceB, nameB, null);
        insertInteraction(db, a, b, level, 'DDINTER', 'interacts_with', `${code}:${record.line}`, null);
            interactions += 1;
        severityCounts[level] += 1;
      }
    }

    const dsiPath = join(IDISK_DIR, 'DSI.csv');
    for (const record of await readCsvRecords(dsiPath, DSI_HEADER)) {
      const [sourceId, name, , background, safety, mechanism] = requireColumns(record, DSI_HEADER, DSI_HEADER.length, dsiPath);
      const trimmedSourceId = nonBlank(sourceId, dsiPath, record, 'iDISK_ID');
      if (!name?.trim()) {
        skippedRecords.DSI_MISSING_NAME += 1;
        continue;
      }
      insertDrug(db, drugs, 'IDISK_DSI', trimmedSourceId, name.trim(), [background, safety, mechanism].filter(Boolean).join('\n') || null);
    }
    const dsiDPath = join(IDISK_DIR, 'dsi_d.csv');
    for (const record of await readCsvRecords(dsiDPath, DSI_D_HEADER)) {
      const [dsi, relation, d, source, rating, description] = requireColumns(record, DSI_D_HEADER, DSI_D_HEADER.length, dsiDPath);
      if (relation.trim() !== 'interacts_with') continue;
      const a = insertDrug(db, drugs, 'IDISK_DSI', nonBlank(dsi, dsiDPath, record, 'DSI'), nonBlank(dsi, dsiDPath, record, 'DSI'), null);
      const b = insertDrug(db, drugs, 'IDISK_D', nonBlank(d, dsiDPath, record, 'D'), nonBlank(d, dsiDPath, record, 'D'), null);
      const normalizedRating = rating.trim().toLocaleUpperCase();
      const level = normalizedRating === 'MAJOR' || normalizedRating === 'MODERATE' || normalizedRating === 'MINOR' ? normalizedRating : 'UNKNOWN';
      insertInteraction(db, a, b, level, 'IDISK', relation.trim(), `dsi_d:${record.line}`, [source, description].filter(Boolean).join('\n') || 'iDISK 交互关系未提供等级');
      interactions += 1;
      severityCounts[level] += 1;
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
  if (actualDrugs === 0 || actualInteractions === 0 || unknownRows === 0) throw new Error('数据库自检失败：核心表没有预期记录');
  checkDb.close();
  db.close();
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, data);
  const bytes = data.byteLength;
  // 保留未压缩 .db 供 Node 测试与 evals 直接读取，同时生成供浏览器分发的 .gz。
  const gzBytes = gzipDatabase(data);
  assertGzBudget(gzBytes.byteLength);
  const gzOutput = `${output}.gz`;
  await writeFile(gzOutput, gzBytes);
  const stats = { output, bytes, gzOutput, gzBytes: gzBytes.byteLength, drugs: actualDrugs, interactions: actualInteractions, severityCounts: actualSeverityCounts, skippedRecords };
  console.log(JSON.stringify(stats, null, 2));
  return stats;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  await buildDatabase(process.argv[2] ? resolve(process.argv[2]) : DEFAULT_OUTPUT);
}
