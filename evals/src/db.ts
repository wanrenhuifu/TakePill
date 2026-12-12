import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import initSqlJs from 'sql.js';
import { normalizeName, type DatabaseDrug, type DatabaseInteraction, type DatabaseMetadata, type DatabaseReader } from '@takepill/core';

const require = createRequire(import.meta.url);
const sqlJsDist = dirname(require.resolve('sql.js'));

class SqlJsReader implements DatabaseReader {
  public constructor(private readonly database: import('sql.js').Database) {}
  public findDrugsByName(name: string): readonly DatabaseDrug[] {
    const rows = this.database.exec('SELECT id,source,source_id,name,normalized_name FROM drugs WHERE normalized_name = ?', [normalizeName(name)])[0]?.values ?? [];
    return rows.map((row) => ({ id: Number(row[0]), source: String(row[1]), sourceId: String(row[2]), name: String(row[3]), normalizedName: String(row[4]) }));
  }
  public findInteractions(a: number, b: number): readonly DatabaseInteraction[] {
    const low = Math.min(a, b);
    const high = Math.max(a, b);
    const rows = this.database.exec('SELECT drug_a_id,drug_b_id,severity,source,relation,source_record,evidence_text FROM interactions WHERE drug_a_id = ? AND drug_b_id = ?', [low, high])[0]?.values ?? [];
    return rows.map((row) => ({
      drugAId: Number(row[0]), drugBId: Number(row[1]), severity: String(row[2]) as DatabaseInteraction['severity'],
      source: String(row[3]), relation: String(row[4]), sourceRecord: String(row[5]), evidenceText: row[6] === null ? null : String(row[6]),
    }));
  }
  public getMetadata(): DatabaseMetadata | null {
    try {
      const rows = this.database.exec('SELECT key, value FROM metadata')[0]?.values ?? [];
      if (!rows.length) return null;
      const map = new Map<string, string>(rows.map((row) => [String(row[0]), String(row[1])]));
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
  public close(): void { this.database.close(); }
}

export async function openEvalDatabase(databasePath: string): Promise<DatabaseReader> {
  const SQL = await initSqlJs({ locateFile: (file) => resolve(sqlJsDist, file) });
  return new SqlJsReader(new SQL.Database(await readFile(databasePath)));
}
