import type { Database, SqlJsStatic } from 'sql.js';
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
        const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream('gzip'));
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
  const SQL = await loadSqlJs();
  const db = new SQL.Database(await storage.loadDrugDatabase());
  return new SqlJsDatabaseReader(db);
}

class SqlJsDatabaseReader implements DatabaseReader {
  public constructor(private readonly db: Database) {}

  public findDrugsByName(name: string): readonly DatabaseDrug[] {
    const result = this.db.exec(
      'SELECT id, source, source_id, name, normalized_name FROM drugs WHERE normalized_name = ?',
      [normalizeName(name)],
    )[0];
    if (!result) return [];
    return result.values.map((row) => ({
      id: Number(row[0]), source: String(row[1]), sourceId: String(row[2]), name: String(row[3]), normalizedName: String(row[4]),
    }));
  }

  public findInteractions(drugAId: number, drugBId: number): readonly DatabaseInteraction[] {
    const result = this.db.exec(
      'SELECT drug_a_id, drug_b_id, severity, source, relation, source_record, evidence_text FROM interactions WHERE drug_a_id = ? AND drug_b_id = ?',
      drugAId < drugBId ? [drugAId, drugBId] : [drugBId, drugAId],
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

  public close(): void { this.db.close(); }
}

function normalizeName(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase().replace(/[\s_]+/g, ' ');
}
