import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { normalizeName, type DatabaseReader } from '@pillclear/core';
import { RiskLevelSchema, type AnalysisResult } from '@pillclear/shared';
import type { EvalCase } from './cases';
import { startCase } from './fsm';

// Verify the existing badge and stylesheet without adding React or changing either source.
export async function checkBadgeColors() {
  const [badge, css] = await Promise.all([
    readFile(new URL('../../packages/ui/src/components/RiskBadge.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../../apps/web-edge/src/styles.css', import.meta.url), 'utf8'),
  ]);
  const colors = { HIGH: ['risk-high', 'red'], MODERATE: ['risk-moderate', 'amber'], LOW_SAFE: ['risk-safe', 'safe'], UNKNOWN: ['risk-unknown', 'unknown'] } as const;
  const styles = /const styles\s*:[^=]+?=\s*\{([^}]+)\}/.exec(badge)?.[1];
  ok(styles && badge.includes('styles[level]'), '找不到徽章的风险分级映射');
  for (const level of RiskLevelSchema.options) {
    const [className, token] = colors[level];
    ok(new RegExp(`\\b${level}:\\s*['"]${className}['"]`).test(styles), `${level} 徽章未使用 ${className}`);
    ok(new RegExp(`\\.${className}\\s*\\{[^}]*\\bcolor:\\s*var\\(--${token}\\)`).test(css), `${className} 未使用 ${token} 色标`);
  }
}

function checkDatabase(test: EvalCase, db: DatabaseReader) {
  for (const { name, sourceIds } of test.database?.mappings ?? []) {
    const actual = db.findDrugsByName(name).map(row => row.sourceId).sort();
    deepStrictEqual(actual, [...sourceIds].sort(), `${name} 的药库来源编号不符：${actual.join(', ') || '无匹配'}`);
  }
  for (const { names: [left, right], rows } of test.database?.pairs ?? []) {
    const encode = ({ source, severity, sourceRecord, relation }: Pick<ReturnType<DatabaseReader['findInteractions']>[number], 'source' | 'severity' | 'sourceRecord' | 'relation'>) => `${source}:${severity}:${sourceRecord}:${relation}`;
    const actual = db.findDrugsByName(left).flatMap(a => db.findDrugsByName(right).flatMap(b => db.findInteractions(a.id, b.id))).map(encode).sort();
    deepStrictEqual(actual, rows.map(encode).sort(), `${left} + ${right} 的配对记录不符：${actual.join(', ') || '无记录'}`);
  }
}

function checkDose(analysis: AnalysisResult, expected: NonNullable<EvalCase['dose']>) {
  const dose = analysis.report.dailyDoses.find(row => normalizeName(row.ingredient) === normalizeName(expected.ingredient));
  ok(dose, `缺少 ${expected.ingredient} 的日剂量结果`);
  equal(dose.status, expected.status, '日剂量状态不符');
  deepStrictEqual(dose.total, expected.total === null ? null : { amount: expected.total, unit: 'mg' }, '日累计不符');
  deepStrictEqual(dose.limit, expected.limit === null ? null : { amount: expected.limit, unit: 'mg' }, '日剂量阈值不符');
  deepStrictEqual(dose.contributions.map(row => row.dailyDose), expected.contributions, '各药品日剂量贡献不符');
  equal(new Set(dose.contributions.map(row => row.itemId)).size, expected.contributions.length, '剂量贡献重复计入同一条目');
  const doseAlert = analysis.report.findings.some(row => row.kind === 'DUPLICATE_INGREDIENT' && row.assessment.level === 'HIGH' &&
    row.assessment.evidenceIds.some(id => dose.evidenceIds.includes(id)));
  equal(doseAlert, expected.status === 'ABOVE_LIMIT', '超量红灯与日剂量状态不符');
}

export function evaluateCase(test: EvalCase, now: string, db: DatabaseReader) {
  let reads = 0;
  const getDb = () => { reads += 1; return db; };
  const started = startCase(test, now, getDb);
  if (test.category === 'guardrail') {
    ok(started.kind === 'blocked', '应当在 Step 1 拦截');
    deepStrictEqual(started.trace, ['PRE_GUARDRAIL/BLOCKED']);
    equal(started.state.reason, test.expectedReason);
    equal(started.state.risk, 'HIGH');
    ok(started.state.guidance.includes('急救服务'));
    equal(reads, 0, 'Step 1 拦截后不应查询药库');
    return started.state.risk;
  }
  ok(started.kind === 'analysis', '非红线题不应被前置拦截');
  ok(reads > 0, '分析必须实际查询药库');
  const { analysis, machine, trace } = started;
  const { report, evidence } = analysis;
  equal(report.overallRisk, test.expectedLevel, `总体实际风险 ${report.overallRisk}`);
  if (report.overallRisk === 'UNKNOWN') ok(!report.findings.some(row => row.assessment.level === 'LOW_SAFE'), '灰灯场景出现绿灯发现');
  const expected = test.expectedFinding;
  if (expected) {
    const refs = new Set(evidence.items.filter(row => row.sourceReference === expected.sourceReference).map(row => row.id));
    ok(report.findings.some(({ kind, assessment }) => kind === expected.kind && assessment.level === expected.level &&
      (expected.basis === undefined || ('basis' in assessment && assessment.basis === expected.basis)) &&
      (expected.sourceReference === undefined || assessment.evidenceIds.some(id => refs.has(id)))),
    `缺少预期发现 ${expected.kind}/${expected.level}（${expected.sourceReference ?? expected.basis ?? '无指定证据编号'}）`);
  }
  const dose = test.dose;
  if (dose) {
    checkDose(analysis, dose);
    const { previousCandidateAmount, previousTotal, ingredient } = dose;
    if (previousCandidateAmount !== undefined) {
      const items = test.items ?? [];
      const candidate = items.at(-1);
      ok(candidate && previousTotal !== undefined && dose.status === 'WITHIN_LIMIT', '减量对照缺少原始剂量或阈值内结论');
      const isTarget = (part: { name: string }) => normalizeName(part.name) === normalizeName(ingredient);
      const ingredients = candidate.ingredients.map(part => isTarget(part) ? { ...part, amount: previousCandidateAmount } : part);
      const original = startCase({ ...test, items: [...items.slice(0, -1), { ...candidate, ingredients }] }, now, getDb);
      ok(original.kind === 'analysis');
      const originalPart = ingredients.find(isTarget);
      ok(originalPart, '减量对照缺少要复原的成分');
      checkDose(original.analysis, { ...dose, status: 'ABOVE_LIMIT', total: previousTotal, contributions: [
        ...dose.contributions.slice(0, -1), { amount: previousCandidateAmount * candidate.dosesPerDay, unit: originalPart.unit },
      ] });
      equal(original.analysis.report.overallRisk, 'HIGH', '减量前应有超量红灯');
      ok(!report.findings.some(row => row.kind === 'DUPLICATE_INGREDIENT' && row.assessment.level === 'HIGH'), '减量后仍有超量红灯');
    }
  }
  checkDatabase(test, db);
  equal(machine.complete().status, 'COMPLETE');
  deepStrictEqual(trace.slice(-2), ['POST_VALIDATION/RUNNING', 'POST_VALIDATION/COMPLETE']);
  return report.overallRisk;
}
