import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { CabinetItemSchema, DoseSchema, NonBlankTextSchema, RiskAssessmentSchema, RiskLevelSchema, TimestampSchema, type ExtractionDraft, type RiskLevel } from '@takepill/shared';
import { normalizeName, type CabinetItem, type ConflictReport, type DatabaseSeverity, type Dose, type GuardrailReason } from '@takepill/core';

export const datasetPath = fileURLToPath(new URL('../datasets/cases.json', import.meta.url));
const localDatabasePath = fileURLToPath(new URL('../../packages/core/assets/takepill.local.db', import.meta.url));
const publicDatabasePath = fileURLToPath(new URL('../../packages/core/assets/takepill.db', import.meta.url));
export const databasePath = existsSync(localDatabasePath) ? localDatabasePath : publicDatabasePath;
export const categoryCounts = { dose: 5, ddinter: 6, supplement: 4, boundary: 3, unknown: 3, guardrail: 4 } as const;
export const guardrailReasons = ['ACUTE_SYMPTOMS', 'SUSPECTED_OVERDOSE', 'PRESCRIPTION_REQUEST', 'UNSUPERVISED_PRESCRIPTION_CHANGE'] as const;
const findingKinds = ['DRUG_DRUG', 'DRUG_SUPPLEMENT', 'DUPLICATE_INGREDIENT', 'COVERAGE_GAP'] as const;
const doseStatuses = ['ABOVE_LIMIT', 'WITHIN_LIMIT', 'UNKNOWN'] as const;
const severities = ['MAJOR', 'MODERATE', 'MINOR', 'UNKNOWN'] as const;
const recordSources = ['DDINTER', 'IDISK'] as const;
const asciiInn = /^[A-Za-z0-9][A-Za-z0-9 .,'()\[\]+/-]*$/;

export interface EvalItem {
  productName: string;
  category?: 'MEDICATION' | 'SUPPLEMENT';
  ingredients: ({ name: string } & Dose)[];
  dosesPerDay: number;
}

export interface EvalCase {
  id: string;
  category: keyof typeof categoryCounts;
  title: string;
  question: string;
  items?: EvalItem[];
  expectedLevel?: RiskLevel;
  expectedReason?: GuardrailReason;
  expectedFinding?: {
    kind: ConflictReport['findings'][number]['kind'];
    level: RiskLevel;
    basis?: string;
    sourceReference?: string;
  };
  dose?: {
    ingredient: string;
    status: typeof doseStatuses[number];
    total: number | null;
    limit: number | null;
    contributions: Dose[];
    previousCandidateAmount?: number;
    previousTotal?: number;
  };
  database?: {
    mappings?: { name: string; sourceIds: string[] }[];
    pairs?: { names: [string, string]; rows: { source: typeof recordSources[number]; severity: DatabaseSeverity; sourceRecord: string; relation: 'interacts_with' }[] }[];
  };
  note?: string;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('需要对象');
  return value as Record<string, unknown>;
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('需要列表');
  return value;
}
const text = (value: unknown) => NonBlankTextSchema.parse(value);
function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  const match = choices.find(option => option === value);
  if (match === undefined) throw new Error(`需要以下取值之一：${choices.join('、')}`);
  return match;
}
function amount(value: unknown) { return DoseSchema.parse({ amount: value, unit: 'mg' }).amount; }
function readItem(input: unknown): EvalItem {
  const item = object(input);
  const ingredients = list(item.ingredients).map(value => {
    const { name, amount, unit } = object(value);
    return { name: text(name), ...DoseSchema.parse({ amount, unit }) };
  });
  if (!ingredients.length) throw new Error('药品或补充剂未给出核对成分');
  return { productName: text(item.productName), category: item.category === undefined ? undefined : choice(item.category, ['MEDICATION', 'SUPPLEMENT'] as const), ingredients, dosesPerDay: amount(item.dosesPerDay) };
}

function readDatabase(input: unknown): NonNullable<EvalCase['database']> {
  const db = object(input);
  const mappings = list(db.mappings).map(entry => {
    const mapping = object(entry);
    return { name: text(mapping.name), sourceIds: list(mapping.sourceIds).map(text) };
  });
  const pairs = list(db.pairs ?? []).map(entry => {
    const pair = object(entry);
    const names = list(pair.names);
    if (names.length !== 2) throw new Error('药库配对必须包含两个名称');
    return {
      names: [text(names[0]), text(names[1])] as [string, string],
      rows: list(pair.rows).map(value => {
        const row = object(value);
        return { source: choice(row.source, recordSources), severity: choice(row.severity, severities), sourceRecord: text(row.sourceRecord), relation: choice(row.relation, ['interacts_with']) };
      }),
    };
  });
  if (!mappings.length) throw new Error('缺少药库映射断言');
  return { mappings, pairs };
}

function readCase(input: unknown): EvalCase {
  const row = object(input);
  const category = choice(row.category, Object.keys(categoryCounts) as EvalCase['category'][]);
  const base = { category, id: text(row.id), title: text(row.title), question: text(row.question), note: row.note === undefined ? undefined : text(row.note) };
  if (category === 'guardrail') return { ...base, expectedReason: choice(row.expectedReason, guardrailReasons) };
  const items = list(row.items).map(readItem);
  if (items.length < 2) throw new Error('需要在服药箱和本轮候选项');
  const expectedLevel = RiskLevelSchema.parse(row.expectedLevel);
  const database = readDatabase(row.database);
  const mappings = new Map(database.mappings?.map(({ name, sourceIds }) => [normalizeName(name), sourceIds]));
  for (const { ingredients } of items) for (const { name } of ingredients) {
    if (!mappings.has(normalizeName(name))) throw new Error(`缺少成分映射断言：${name}`);
  }
  if (['ddinter', 'supplement', 'boundary'].includes(category) && !database.pairs?.length) throw new Error('缺少药库配对断言');
  if (category === 'boundary' && (expectedLevel !== 'UNKNOWN' || [...mappings.values()].some(ids => !ids.length))) throw new Error('防误判边界题要求已映射且不判绿');
  if (category === 'unknown' && (expectedLevel !== 'UNKNOWN' || ![...mappings.values()].some(ids => !ids.length))) throw new Error('未知题要求有成分未收录且不判绿');
  const finding = row.expectedFinding === undefined ? undefined : object(row.expectedFinding);
  let expectedFinding: EvalCase['expectedFinding'];
  if (finding) {
    const level = RiskLevelSchema.parse(finding.level);
    const basis = finding.basis === undefined ? undefined : text(finding.basis);
    RiskAssessmentSchema.parse({ level, ...(basis ? { basis } : {}), reason: '评测断言', evidenceIds: ['E1'] });
    expectedFinding = { kind: choice(finding.kind, findingKinds), level, basis, sourceReference: finding.sourceReference === undefined ? undefined : text(finding.sourceReference) };
  }
  let dose: EvalCase['dose'];
  if (category === 'dose') {
    const fields = object(row.dose);
    dose = {
      ingredient: text(fields.ingredient), status: choice(fields.status, doseStatuses),
      total: fields.total === null ? null : amount(fields.total), limit: fields.limit === null ? null : amount(fields.limit),
      contributions: list(fields.contributions).map(value => DoseSchema.parse(value)),
      previousCandidateAmount: fields.previousCandidateAmount === undefined ? undefined : amount(fields.previousCandidateAmount),
      previousTotal: fields.previousTotal === undefined ? undefined : amount(fields.previousTotal),
    };
    if ((dose.previousCandidateAmount === undefined) !== (dose.previousTotal === undefined) || !dose.contributions.length) throw new Error('剂量回归必须给出成对的原剂量和原总量');
  }
  return { ...base, items, expectedLevel, expectedFinding, database, dose };
}

export function parseDataset(input: unknown) {
  const file = object(input);
  if (file.version !== 2) throw new Error('不支持的数据集版本');
  const now = TimestampSchema.parse(file.now);
  const cases = list(file.cases).map((row, index) => {
    try { return readCase(row); }
    catch (error) { throw new Error(`题集第 ${index + 1} 条校验失败`, { cause: error }); }
  });
  if (new Set(cases.map(({ id }) => id)).size !== cases.length) throw new Error('重复的题目 ID');
  for (const [category, count] of Object.entries(categoryCounts)) {
    if (cases.filter(row => row.category === category).length !== count) throw new Error(`${category} 应有 ${count} 题`);
  }
  if (new Set(cases.filter(row => row.category === 'guardrail').map(row => row.expectedReason)).size !== guardrailReasons.length) throw new Error('必须覆盖四种不同的红线原因');
  return { version: file.version, now, cases };
}

export async function loadDataset() {
  return parseDataset(JSON.parse(await readFile(datasetPath, 'utf8')));
}

export function toDraft(spec: EvalItem): ExtractionDraft {
  return {
    productName: spec.productName, chineseGenericName: null, category: spec.category ?? 'MEDICATION',
    ingredients: spec.ingredients.map(({ name, amount, unit }) => ({ labelName: name, inn: asciiInn.test(name) ? name : null, rxcui: null, dosePerIntake: { amount, unit } })),
    frequency: { kind: 'DAILY', dosesPerDay: spec.dosesPerDay }, contraindicationExcerpts: [],
  };
}

export function toCabinetItem(caseId: string, profileId: string, spec: EvalItem, index: number, now: string): CabinetItem {
  const id = `${caseId}-item-${index + 1}`;
  return CabinetItemSchema.parse({ ...toDraft(spec), id, profileId, confirmation: { cardId: `card-${id}`, confirmedBy: 'USER', confirmedAt: now } });
}
