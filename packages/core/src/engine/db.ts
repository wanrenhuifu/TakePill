import type { Database, SqlJsStatic } from 'sql.js';
import type { StorageAdapter } from '@takepill/shared';
import type { DatabaseDrug, DatabaseInteraction, DatabaseMetadata, DatabaseReader, DatabaseSeverity } from '../types';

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
