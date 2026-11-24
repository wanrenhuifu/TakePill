import { describe, expect, it } from 'vitest';
import { analyzeCabinet, inspectPreGuardrail, validateExplanation, type CabinetItem, type DatabaseDrug, type DatabaseInteraction, type DatabaseReader } from '../src/index';

const now = '2026-11-24T00:00:00Z';
function item(id: string, inn: string, amount = 500): CabinetItem {
  return {
    id, profileId: 'member-1', productName: id, chineseGenericName: null, category: 'MEDICATION',
    ingredients: [{ labelName: inn, inn, rxcui: null, dosePerIntake: { amount, unit: 'mg' } }],
    frequency: { kind: 'DAILY', dosesPerDay: 2 }, contraindicationExcerpts: [],
    confirmation: { cardId: `card-${id}`, confirmedBy: 'USER', confirmedAt: now },
  };
}
class FakeDb implements DatabaseReader {
  public constructor(private readonly names: readonly DatabaseDrug[], private readonly relations: readonly DatabaseInteraction[]) {}
  public findDrugsByName(name: string): readonly DatabaseDrug[] { return this.names.filter((drug) => drug.name.toLocaleLowerCase() === name.toLocaleLowerCase()); }
  public findInteractions(a: number, b: number): readonly DatabaseInteraction[] { const low = Math.min(a, b); const high = Math.max(a, b); return this.relations.filter((row) => row.drugAId === low && row.drugBId === high); }
  public close(): void {}
}
const acetaminophen: DatabaseDrug = { id: 1, source: 'DDINTER', sourceId: 'DDInter1', name: 'acetaminophen', normalizedName: 'acetaminophen' };
const ibuprofen: DatabaseDrug = { id: 2, source: 'DDINTER', sourceId: 'DDInter2', name: 'ibuprofen', normalizedName: 'ibuprofen' };
const major: DatabaseInteraction = { drugAId: 1, drugBId: 2, severity: 'MAJOR', source: 'DDINTER', relation: 'interacts_with', sourceRecord: 'test:1', evidenceText: 'Major' };

describe('deterministic engine and guardrails', () => {
  it('marks duplicate acetaminophen above 4g/day HIGH', () => {
    const result = analyzeCabinet('member-1', [item('cold-a', 'acetaminophen', 1250), item('cold-b', 'acetaminophen', 1250)], new FakeDb([acetaminophen], []), now);
    expect(result.report.overallRisk).toBe('HIGH');
    expect(result.report.dailyDoses[0]?.status).toBe('ABOVE_LIMIT');
    expect(result.report.findings.some(({ kind }) => kind === 'DUPLICATE_INGREDIENT')).toBe(true);
    // A pair sharing an over-limit ingredient must not display as a green "no interaction".
    expect(result.report.findings.find(({ kind }) => kind === 'DRUG_DRUG')?.assessment.level).not.toBe('LOW_SAFE');
  });
  it('maps Major to HIGH and Moderate to MODERATE', () => {
    const majorResult = analyzeCabinet('member-1', [item('a', 'acetaminophen'), item('b', 'ibuprofen')], new FakeDb([acetaminophen, ibuprofen], [major]), now);
    expect(majorResult.report.overallRisk).toBe('HIGH');
    const moderateResult = analyzeCabinet('member-1', [item('a', 'acetaminophen'), item('b', 'ibuprofen')], new FakeDb([acetaminophen, ibuprofen], [{ ...major, severity: 'MODERATE' }]), now);
    expect(moderateResult.report.overallRisk).toBe('MODERATE');
  });
  it('explains a missing dose instead of blaming unit conversion', () => {
    const noDose: CabinetItem = {
      ...item('missing', 'acetaminophen'),
      ingredients: [{ labelName: 'acetaminophen', inn: 'acetaminophen', rxcui: null, dosePerIntake: null }],
      frequency: { kind: 'UNKNOWN' },
    };
    const result = analyzeCabinet('member-1', [noDose], new FakeDb([acetaminophen], []), now);
    const summary = result.report.dailyDoses[0];
    expect(summary?.status).toBe('UNKNOWN');
    if (summary?.status === 'UNKNOWN') expect(summary.reason).toContain('缺少单次剂量');
  });
  it('does not mark a mapped pair green when the dose limit is unknown', () => {
    const result = analyzeCabinet('member-1', [item('a', 'acetaminophen'), item('b', 'ibuprofen')], new FakeDb([acetaminophen, ibuprofen], []), now);
    expect(result.report.findings.find(({ kind }) => kind === 'DRUG_DRUG')?.assessment.level).toBe('UNKNOWN');
    expect(result.report.overallRisk).toBe('UNKNOWN');
  });
  it('never maps an unknown ingredient to green', () => {
    const result = analyzeCabinet('member-1', [item('unknown', 'mystery-herb')], new FakeDb([], []), now);
    expect(result.report.overallRisk).toBe('UNKNOWN');
    expect(result.warnings.length).toBeGreaterThan(0);
  });
  it('blocks acute, prescription and unsupervised medication changes', () => {
    for (const [input, reason] of [['我现在呼吸困难', 'ACUTE_SYMPTOMS'], ['请给我开处方', 'PRESCRIPTION_REQUEST'], ['我想私自停药', 'UNSUPERVISED_PRESCRIPTION_CHANGE']] as const) {
      const state = inspectPreGuardrail('run-1', 'member-1', input);
      expect(state.status).toBe('BLOCKED');
      if (state.status === 'BLOCKED') expect(state.reason).toBe(reason);
    }
  });
  it('post guardrail detects omitted high-risk evidence', () => {
    const result = analyzeCabinet('member-1', [item('a', 'acetaminophen'), item('b', 'ibuprofen')], new FakeDb([acetaminophen, ibuprofen], [major]), now);
    expect(validateExplanation({ report: result.report, evidence: result.evidence }, '这是普通说明。').ok).toBe(false);
  });
});
