import type { Database, SqlJsStatic, Statement } from 'sql.js';
import type { StorageAdapter } from '@takepill/shared';
import type { DatabaseDrug, DatabaseInteraction, DatabaseMetadata, DatabaseReader, DatabaseSeverity } from '../types';

const SQLITE_HEADER_BYTES = new TextEncoder().encode('SQLite format 3\u0000');

export function hasGzipMagic(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export function hasSqliteHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < SQLITE_HEADER_BYTES.byteLength) return false;
  return SQLITE_HEADER_BYTES.every((value, index) => bytes[index] === value);
}

function toBlobBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  return new Uint8Array(bytes);
}

/**
 * 还原只读药库字节。分发产物通常为 gzip 压缩包；若传输层已透明解压（或直接读取未压缩 .db），
 * 会依据字节魔数直接识别 SQLite，不重复解压；支持注入原生 gunzip 以适配非浏览器宿主。
 */
export async function decodeDrugDatabase(
  bytes: Uint8Array,
  gunzip?: (input: Uint8Array) => Promise<Uint8Array> | Uint8Array,
): Promise<Uint8Array> {
  if (hasGzipMagic(bytes)) {
    let decoded: Uint8Array;
    if (gunzip) {
      try {
        decoded = await gunzip(bytes);
      } catch {
        throw new Error('本地药库 gzip 解压失败，请重新构建 takepill.db.gz');
      }
    } else {
      if (typeof DecompressionStream !== 'function') throw new Error('当前环境不支持 gzip 解压，无法加载本地药库');
      try {
        const stream = new Blob([toBlobBytes(bytes)]).stream().pipeThrough(new DecompressionStream('gzip'));
        decoded = new Uint8Array(await new Response(stream).arrayBuffer());
      } catch {
        throw new Error('本地药库 gzip 解压失败，请重新构建 takepill.db.gz');
      }
    }
    if (!hasSqliteHeader(decoded)) throw new Error('本地药库解压后格式不正确：缺少 SQLite 文件头');
    return decoded;
  }
  if (hasSqliteHeader(bytes)) return bytes;
  throw new Error(`本地药库格式无法识别：期望 gzip 或 SQLite 数据，实际收到 ${bytes.byteLength} 字节`);
}

export interface SqlJsLoader {
  (): Promise<SqlJsStatic>;
}

export async function openDatabase(storage: StorageAdapter, loadSqlJs: SqlJsLoader): Promise<DatabaseReader> {
  // 并行初始化 sql.js WASM 与读取/校验本地药库，缩短冷启动关键路径
  const [SQL, dbBytes] = await Promise.all([loadSqlJs(), storage.loadDrugDatabase()]);
  const db = new SQL.Database(dbBytes);
  return new SqlJsDatabaseReader(db);
}

import { expandLookupCandidates } from './normalize';

class SqlJsDatabaseReader implements DatabaseReader {
  private findDrugsStmt: Statement | null | undefined;
  private findAliasStmt: Statement | null | undefined;
  private findInteractionsStmt: Statement | null | undefined;

  public constructor(private readonly db: Database) {}

  private getDrugsStmt(): Statement | null {
    if (this.findDrugsStmt !== undefined) return this.findDrugsStmt;
    if (typeof this.db.prepare !== 'function') {
      this.findDrugsStmt = null;
      return null;
    }
    this.findDrugsStmt = this.db.prepare(
      'SELECT id, source, source_id, name, normalized_name FROM drugs WHERE normalized_name = ?',
    );
    return this.findDrugsStmt;
  }

  private getAliasStmt(): Statement | null {
    if (this.findAliasStmt !== undefined) return this.findAliasStmt;
    if (typeof this.db.prepare !== 'function' || typeof this.db.exec !== 'function') {
      this.findAliasStmt = null;
      return null;
    }
    const exists = this.db.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name='drug_aliases' LIMIT 1")[0];
    if (!exists || !exists.values.length) {
      this.findAliasStmt = null;
      return null;
    }
    this.findAliasStmt = this.db.prepare(
      'SELECT canonical_inn FROM drug_aliases WHERE alias = ? LIMIT 1',
    );
    return this.findAliasStmt;
  }

  private getInteractionsStmt(): Statement | null {
    if (this.findInteractionsStmt !== undefined) return this.findInteractionsStmt;
    if (typeof this.db.prepare !== 'function') {
      this.findInteractionsStmt = null;
      return null;
    }
    this.findInteractionsStmt = this.db.prepare(
      'SELECT drug_a_id, drug_b_id, severity, source, relation, source_record, evidence_text FROM interactions WHERE drug_a_id = ? AND drug_b_id = ?',
    );
    return this.findInteractionsStmt;
  }

  private lookupExactDrugs(normalized: string): readonly DatabaseDrug[] {
    if (!normalized) return [];
    const stmt = this.getDrugsStmt();
    if (stmt) {
      const rows: DatabaseDrug[] = [];
      try {
        stmt.bind([normalized]);
        while (stmt.step()) {
          const row = stmt.get();
          rows.push({
            id: Number(row[0]),
            source: String(row[1]),
            sourceId: String(row[2]),
            name: String(row[3]),
            normalizedName: String(row[4]),
          });
        }
      } finally {
        stmt.reset();
      }
      return rows;
    }
    const result = this.db.exec(
      'SELECT id, source, source_id, name, normalized_name FROM drugs WHERE normalized_name = ?',
      [normalized],
    )[0];
    if (!result) return [];
    return result.values.map((row) => ({
      id: Number(row[0]), source: String(row[1]), sourceId: String(row[2]), name: String(row[3]), normalizedName: String(row[4]),
    }));
  }

  private lookupAliasCanonical(normalized: string): string | null {
    if (!normalized) return null;
    const stmt = this.getAliasStmt();
    if (!stmt) return null;
    try {
      stmt.bind([normalized]);
      if (stmt.step()) {
        const row = stmt.get();
        return row[0] ? String(row[0]) : null;
      }
    } finally {
      stmt.reset();
    }
    return null;
  }

  public findDrugsByName(name: string): readonly DatabaseDrug[] {
    const candidates = expandLookupCandidates(name);
    if (!candidates.length) return [];
    // Tier 1 & 2: exact match against normalized input, curated CN/USAN alias, and salt-stripped forms
    for (const candidate of candidates) {
      const rows = this.lookupExactDrugs(candidate);
      if (rows.length > 0) return rows;
    }
    // Tier 3 & 4: cross-validated SQLite drug_aliases table (NMPA + TTD + curated)
    for (const candidate of candidates) {
      const canonical = this.lookupAliasCanonical(candidate);
      if (!canonical) continue;
      const rows = this.lookupExactDrugs(canonical);
      if (rows.length > 0) return rows;
    }
    return [];
  }

  public findInteractions(drugAId: number, drugBId: number): readonly DatabaseInteraction[] {
    const params = drugAId < drugBId ? [drugAId, drugBId] : [drugBId, drugAId];
    const stmt = this.getInteractionsStmt();
    if (stmt) {
      const rows: DatabaseInteraction[] = [];
      try {
        stmt.bind(params);
        while (stmt.step()) {
          const row = stmt.get();
          rows.push({
            drugAId: Number(row[0]),
            drugBId: Number(row[1]),
            severity: String(row[2]) as DatabaseSeverity,
            source: String(row[3]),
            relation: String(row[4]),
            sourceRecord: String(row[5]),
            evidenceText: row[6] === null ? null : String(row[6]),
          });
        }
      } finally {
        stmt.reset();
      }
      return rows;
    }
    const result = this.db.exec(
      'SELECT drug_a_id, drug_b_id, severity, source, relation, source_record, evidence_text FROM interactions WHERE drug_a_id = ? AND drug_b_id = ?',
      params,
    )[0];
    if (!result) return [];
    return result.values.map((row) => ({
      drugAId: Number(row[0]), drugBId: Number(row[1]), severity: String(row[2]) as DatabaseSeverity,
      source: String(row[3]), relation: String(row[4]), sourceRecord: String(row[5]), evidenceText: row[6] === null ? null : String(row[6]),
    }));
  }

  public getMetadata(): DatabaseMetadata | null {
    try {
      const result = this.db.exec('SELECT key, value FROM metadata')[0];
      if (!result) return null;
      const map = new Map<string, string>(result.values.map((row) => [String(row[0]), String(row[1])]));
      const schemaVersion = map.get('schema_version');
      const databaseVersion = map.get('database_version');
      if (!schemaVersion || !databaseVersion) return null;
      const builtAt = map.get('built_at');
      const cleaningScriptVersion = map.get('cleaning_script_version');
      return {
        schemaVersion,
        databaseVersion,
        ...(builtAt ? { builtAt } : {}),
        ...(cleaningScriptVersion ? { cleaningScriptVersion } : {}),
      };
    } catch {
      return null;
    }
  }

  public close(): void {
    try { this.findDrugsStmt?.free(); } catch { /* ignore on double close */ }
    try { this.findAliasStmt?.free(); } catch { /* ignore on double close */ }
    try { this.findInteractionsStmt?.free(); } catch { /* ignore on double close */ }
    this.findDrugsStmt = undefined;
    this.findAliasStmt = undefined;
    this.findInteractionsStmt = undefined;
    this.db.close();
  }
}
