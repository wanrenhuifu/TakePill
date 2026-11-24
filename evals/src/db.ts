import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import initSqlJs from 'sql.js';
import type { CabinetItem, DatabaseDrug, DatabaseInteraction, DatabaseReader, Dose, FamilyProfile } from '@pillclear/core';

export type EvalLevel = 'HIGH' | 'MODERATE' | 'LOW_SAFE' | 'UNKNOWN';

export interface EvalItem {
  readonly productName: string;
  readonly chineseGenericName?: string | null;
  readonly category?: CabinetItem['category'];
  readonly ingredient: string;
  readonly amount: number;
  readonly unit: string;
  readonly dosesPerDay: number;
}

export interface EvalCase {
  readonly id: string;
  readonly category: string;
  readonly title: string;
  readonly question: string;
  readonly expectedLevel?: EvalLevel;
  readonly expectedFindingKind?: string;
  readonly items?: readonly EvalItem[];
  readonly profile?: FamilyProfile;
  readonly input?: string;
  readonly expectedReason?: string;
}

export interface EvalCaseFile {
  readonly cases: readonly EvalCase[];
}

export function normalizeName(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase().replace(/[\s_]+/g, ' ');
}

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
  public close(): void { this.database.close(); }
}

export async function openEvalDatabase(databasePath: string): Promise<DatabaseReader> {
  const SQL = await initSqlJs({ locateFile: (file) => resolve(sqlJsDist, file) });
  return new SqlJsReader(new SQL.Database(await readFile(databasePath)));
}

const asciiInn = /^[A-Za-z0-9][A-Za-z0-9 .,'()\[\]+/-]*$/;

/** Mirrors evals/runner.ts so the LLM baseline sees exactly the deterministic case shape. */
export function toCabinetItem(evalCase: EvalCase, spec: EvalItem, index: number, now: string): CabinetItem {
  const profileId = evalCase.profile?.id ?? 'eval-member';
  const inn = asciiInn.test(spec.ingredient) ? spec.ingredient : null;
  return {
    id: `${evalCase.id}-item-${index + 1}`,
    profileId,
    productName: spec.productName,
    chineseGenericName: spec.chineseGenericName ?? null,
    category: spec.category ?? 'MEDICATION',
    ingredients: [{ labelName: spec.ingredient, inn, rxcui: null, dosePerIntake: { amount: spec.amount, unit: spec.unit as Dose['unit'] } }],
    frequency: { kind: 'DAILY', dosesPerDay: spec.dosesPerDay },
    contraindicationExcerpts: [],
    confirmation: { cardId: `card-${evalCase.id}-${index + 1}`, confirmedBy: 'USER', confirmedAt: now },
  };
}
