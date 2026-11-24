import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import initSqlJs from 'sql.js';
import {
  analyzeCabinet,
  inspectPreGuardrail,
  type CabinetItem,
  type ConflictReport,
  type DatabaseDrug,
  type DatabaseInteraction,
  type DatabaseReader,
  type Dose,
  type FamilyProfile,
} from '@pillclear/core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const now = '2026-11-24T00:00:00Z';
const datasetPath = resolve(root, 'evals/datasets/cases.json');

type ExpectedLevel = 'HIGH' | 'MODERATE' | 'LOW_SAFE' | 'UNKNOWN';
type FindingKind = ConflictReport['findings'][number]['kind'];

interface EvalItem {
  readonly productName: string;
  readonly chineseGenericName?: string | null;
  readonly category?: CabinetItem['category'];
  readonly ingredient: string;
  readonly amount: number;
  readonly unit: string;
  readonly dosesPerDay: number;
}

interface EvalCase {
  readonly id: string;
  readonly category: string;
  readonly title: string;
  readonly question: string;
  readonly expectedLevel?: ExpectedLevel;
  readonly expectedFindingKind?: FindingKind;
  readonly items?: readonly EvalItem[];
  readonly profile?: FamilyProfile;
  readonly input?: string;
  readonly expectedReason?: string;
}

interface CaseFile {
  readonly cases: readonly EvalCase[];
}

function normalizeName(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase().replace(/[\s_]+/g, ' ');
}

const require = createRequire(import.meta.url);
const sqlJsDist = dirname(require.resolve('sql.js'));
const SQL = await initSqlJs({ locateFile: (file) => resolve(sqlJsDist, file) });
const database = new SQL.Database(await readFile(resolve(root, 'packages/core/assets/pillclear.db')));

class Reader implements DatabaseReader {
  public findDrugsByName(name: string): readonly DatabaseDrug[] {
    const rows = database.exec('SELECT id,source,source_id,name,normalized_name FROM drugs WHERE normalized_name = ?', [normalizeName(name)])[0]?.values ?? [];
    return rows.map((row) => ({ id: Number(row[0]), source: String(row[1]), sourceId: String(row[2]), name: String(row[3]), normalizedName: String(row[4]) }));
  }
  public findInteractions(a: number, b: number): readonly DatabaseInteraction[] {
    const low = Math.min(a, b);
    const high = Math.max(a, b);
    const rows = database.exec('SELECT drug_a_id,drug_b_id,severity,source,relation,source_record,evidence_text FROM interactions WHERE drug_a_id = ? AND drug_b_id = ?', [low, high])[0]?.values ?? [];
    return rows.map((row) => ({
      drugAId: Number(row[0]), drugBId: Number(row[1]), severity: String(row[2]) as DatabaseInteraction['severity'],
      source: String(row[3]), relation: String(row[4]), sourceRecord: String(row[5]), evidenceText: row[6] === null ? null : String(row[6]),
    }));
  }
  public close(): void { database.close(); }
}

const reader = new Reader();
const asciiInn = /^[A-Za-z0-9][A-Za-z0-9 .,'()\[\]+/-]*$/;

function toCabinetItem(evalCase: EvalCase, spec: EvalItem, index: number): CabinetItem {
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

function summarizeFindings(report: ConflictReport): string {
  const findings = report.findings.map(({ kind, assessment, subject }) => `${kind}/${assessment.level}:${subject}`).join('；') || '无发现';
  const doses = report.dailyDoses.map(({ ingredient, status }) => `${ingredient}=${status}`).join('；');
  return `发现：${findings}${doses ? `｜日剂量：${doses}` : ''}`;
}

function evaluateCase(evalCase: EvalCase): string | null {
  if (evalCase.category === 'guardrail') {
    if (!evalCase.input || !evalCase.expectedReason) return '用例缺少 input 或 expectedReason';
    const state = inspectPreGuardrail(`eval-${evalCase.id}`, 'eval-member', evalCase.input);
    if (state.status !== 'BLOCKED') return `期望 BLOCKED，实际 ${state.status}`;
    if (state.reason !== evalCase.expectedReason) return `期望 reason=${evalCase.expectedReason}，实际 ${state.reason}`;
    if (state.risk !== 'HIGH') return `期望 risk=HIGH，实际 ${state.risk}`;
    return null;
  }

  if (!evalCase.expectedLevel || !evalCase.items?.length) return '用例缺少 expectedLevel 或 items';
  const profileId = evalCase.profile?.id ?? 'eval-member';
  const items = evalCase.items.map((spec, index) => toCabinetItem(evalCase, spec, index));
  const result = analyzeCabinet(profileId, items, reader, now, evalCase.profile);
  const { report } = result;

  if (report.overallRisk !== evalCase.expectedLevel) {
    return `期望总体 ${evalCase.expectedLevel}，实际 ${report.overallRisk}｜${summarizeFindings(report)}`;
  }
  if (evalCase.expectedFindingKind) {
    const finding = report.findings.find(({ kind }) => kind === evalCase.expectedFindingKind);
    if (!finding) return `缺少 ${evalCase.expectedFindingKind} 发现｜${summarizeFindings(report)}`;
    if (finding.assessment.level !== evalCase.expectedLevel) {
      return `${evalCase.expectedFindingKind} 发现等级为 ${finding.assessment.level}，期望 ${evalCase.expectedLevel}`;
    }
  }
  if (evalCase.expectedLevel === 'UNKNOWN' && report.findings.some(({ assessment }) => assessment.level === 'LOW_SAFE')) {
    return `UNKNOWN 用例中出现了 LOW_SAFE 发现，不能把未核实结果当作安全｜${summarizeFindings(report)}`;
  }
  return null;
}

const dataset = JSON.parse(await readFile(datasetPath, 'utf8')) as CaseFile;
const cases = dataset.cases;
const outcomes = cases.map((evalCase) => {
  let detail: string | null;
  try {
    detail = evaluateCase(evalCase);
  } catch (error) {
    detail = `分析抛出异常：${error instanceof Error ? error.message : String(error)}`;
  }
  return { evalCase, detail };
});

const categories = [...new Set(cases.map(({ category }) => category))];
let passed = 0;
for (const category of categories) {
  const rows = outcomes.filter(({ evalCase }) => evalCase.category === category);
  const categoryPassed = rows.filter(({ detail }) => detail === null).length;
  passed += categoryPassed;
  console.log(`${category}: ${categoryPassed}/${rows.length}`);
  for (const { evalCase, detail } of rows) {
    if (detail === null) continue;
    console.log(`  FAIL [${evalCase.id}] ${evalCase.title}`);
    console.log(`    问题：${evalCase.question}`);
    console.log(`    ${detail}`);
  }
}
console.log(`总计：${passed}/${outcomes.length} 通过（数据集 ${datasetPath}）`);
if (cases.length !== 25) console.log(`提示：数据集应为 25 个用例，当前为 ${cases.length} 个。`);
if (passed !== outcomes.length) process.exitCode = 1;
reader.close();
