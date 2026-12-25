import type { Database } from 'sql.js';
import { nonBlank, parseCsvRecords, requireColumns } from './csv';
import { ddinterCodes, ddinterPaths } from './artifacts';

const DDINTER_HEADER = ['DDInterID_A', 'Drug_A', 'DDInterID_B', 'Drug_B', 'Level'] as const;

function normalize(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase().replace(/[\s_]+/g, ' ');
}

export function createSchema(db: Database): void {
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
    CREATE TABLE metadata (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE drug_aliases (
      alias TEXT PRIMARY KEY,
      canonical_inn TEXT NOT NULL,
      source TEXT NOT NULL
    );
    CREATE INDEX idx_drugs_name ON drugs(normalized_name);
    CREATE INDEX idx_drugs_source_id ON drugs(source, source_id);
    CREATE INDEX idx_interactions_forward ON interactions(drug_a_id, drug_b_id);
    CREATE INDEX idx_interactions_reverse ON interactions(drug_b_id, drug_a_id);
    CREATE INDEX idx_interactions_severity ON interactions(severity);
    CREATE INDEX idx_drug_aliases_alias ON drug_aliases(alias);
  `);
}

export function insertDrug(db: Database, cache: Map<string, number>, source: string, sourceId: string, name: string, evidenceText: string | null): number {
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
  const normalized = value.trim().toUpperCase();
  if (normalized === 'MAJOR' || normalized === 'MODERATE' || normalized === 'MINOR') return normalized;
  if (normalized === 'UNKNOWN') return 'UNKNOWN';
  throw new Error(`${path}:${line}: 未知 DDInter Level ${value}`);
}

export function insertInteraction(db: Database, a: number, b: number, level: string, source: string, relation: string, record: string, evidenceText: string | null): void {
  const [drugAId, drugBId] = a < b ? [a, b] : [b, a];
  db.run(`INSERT INTO interactions (drug_a_id, drug_b_id, severity, source, relation, source_record, evidence_text) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(drug_a_id, drug_b_id, source, severity) DO NOTHING`, [drugAId, drugBId, level, source, relation, record, evidenceText]);
}

export function insertDDInter(db: Database, drugs: Map<string, number>, contents: readonly Uint8Array[]) {
  let interactions = 0;
  for (const [index, code] of ddinterCodes.entries()) {
    const path = ddinterPaths[index]!;
    const records = parseCsvRecords(path, DDINTER_HEADER, new TextDecoder('utf-8', { fatal: true }).decode(contents[index]!));
    for (const record of records) {
      const fields = requireColumns(record, DDINTER_HEADER, 5, path);
      const [rawA, rawNameA, rawB, rawNameB, rawLevel] = fields;
      if (rawNameA === undefined || rawB === undefined || rawNameB === undefined || rawLevel === undefined) throw new Error(path + ': DDInter 缺少字段');
      const sourceA = nonBlank(rawA, path, record, 'DDInterID_A');
      const nameA = nonBlank(rawNameA, path, record, 'Drug_A');
      const sourceB = nonBlank(rawB, path, record, 'DDInterID_B');
      const nameB = nonBlank(rawNameB, path, record, 'Drug_B');
      const level = severity(nonBlank(rawLevel, path, record, 'Level'), path, record.line);
      const a = insertDrug(db, drugs, 'DDINTER', sourceA, nameA, null);
      const b = insertDrug(db, drugs, 'DDINTER', sourceB, nameB, null);
      insertInteraction(db, a, b, level, 'DDINTER', 'interacts_with', `${code}:${record.line}`, null);
      interactions += 1;
    }
  }
  return interactions;
}
