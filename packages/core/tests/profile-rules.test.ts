import { describe, expect, it } from 'vitest';
import { analyzeCabinet, MedicationSafetyMachine, type CabinetItem, type DatabaseDrug, type DatabaseInteraction, type DatabaseReader, type FamilyProfile } from '../src/index';

const now = '2026-11-24T00:00:00Z';

function item(id: string, inn: string, amount = 10): CabinetItem {
  return {
    id, profileId: 'member-1', productName: id, chineseGenericName: null, category: 'MEDICATION',
    ingredients: [{ labelName: inn, inn, rxcui: null, dosePerIntake: { amount, unit: 'mg' } }],
    frequency: { kind: 'DAILY', dosesPerDay: 2 }, contraindicationExcerpts: [],
    confirmation: { cardId: `card-${id}`, confirmedBy: 'USER', confirmedAt: now },
  };
}

function profile(overrides: Partial<FamilyProfile> = {}): FamilyProfile {
  return {
    id: 'member-1', displayName: '测试成员', ageGroup: 'ADULT', sex: 'FEMALE',
    pregnancy: 'NO', breastfeeding: 'NO', allergies: { status: 'UNKNOWN' },
    liverFunction: 'NORMAL', kidneyFunction: 'NORMAL', chronicConditions: { status: 'UNKNOWN' },
    ...overrides,
  };
}

class FakeDb implements DatabaseReader {
  public constructor(private readonly drugs: readonly DatabaseDrug[], private readonly relations: readonly DatabaseInteraction[] = []) {}
  public findDrugsByName(name: string): readonly DatabaseDrug[] { return this.drugs.filter((drug) => drug.name.toLocaleLowerCase() === name.toLocaleLowerCase()); }
  public findInteractions(a: number, b: number): readonly DatabaseInteraction[] { const low = Math.min(a, b); const high = Math.max(a, b); return this.relations.filter((row) => row.drugAId === low && row.drugBId === high); }
  public close(): void {}
}

const drugs: readonly DatabaseDrug[] = ['isotretinoin', 'warfarin', 'methotrexate', 'codeine', 'valproic acid', 'metformin'].map((name, index) => ({
  id: index + 1, source: 'DDINTER', sourceId: `DDInter-${index + 1}`, name, normalizedName: name,
}));
const db = new FakeDb(drugs);

function profileFindings(result: ReturnType<typeof analyzeCabinet>, kind: string) {
  return result.report.findings.filter((finding) => finding.kind === kind);
}

describe('deterministic profile rules', () => {
  it('marks isotretinoin during pregnancy HIGH with LOCAL_RULE evidence', () => {
    const result = analyzeCabinet('member-1', [item('accutane', 'isotretinoin')], db, now, profile({ pregnancy: 'YES' }));
    expect(result.report.overallRisk).toBe('HIGH');
    const [finding] = profileFindings(result, 'PREGNANCY');
    expect(finding?.assessment.level).toBe('HIGH');
    expect(finding?.subject).toContain('妊娠期禁用');
    const cited = result.evidence.items.filter(({ id }) => finding?.assessment.evidenceIds.includes(id));
    expect(cited).toEqual([expect.objectContaining({ source: 'LOCAL_RULE' })]);
  });

  it('marks codeine while breastfeeding HIGH', () => {
    const result = analyzeCabinet('member-1', [item('codeine', 'codeine')], db, now, profile({ breastfeeding: 'YES' }));
    expect(result.report.overallRisk).toBe('HIGH');
    const [finding] = profileFindings(result, 'BREASTFEEDING');
    expect(finding?.assessment.level).toBe('HIGH');
    expect(finding?.subject).toContain('哺乳期不推荐');
  });

  it('marks methotrexate and valproic acid with impaired liver function HIGH', () => {
    const result = analyzeCabinet('member-1', [item('mtx', 'methotrexate'), item('vpa', 'valproic acid')], db, now, profile({ liverFunction: 'IMPAIRED' }));
    expect(result.report.overallRisk).toBe('HIGH');
    const findings = profileFindings(result, 'DRUG_CONDITION');
    expect(findings).toHaveLength(2);
    expect(findings.every(({ assessment }) => assessment.level === 'HIGH')).toBe(true);
  });

  it('marks metformin with impaired kidney function MODERATE and mentions eGFR', () => {
    const result = analyzeCabinet('member-1', [item('metformin', 'metformin')], db, now, profile({ kidneyFunction: 'IMPAIRED' }));
    expect(result.report.overallRisk).toBe('MODERATE');
    const [finding] = profileFindings(result, 'DRUG_CONDITION');
    expect(finding?.assessment.level).toBe('MODERATE');
    if (finding?.assessment.level === 'MODERATE') expect(finding.assessment.reason).toContain('eGFR');
  });

  it('reports UNKNOWN instead of safe when the relevant status was never answered', () => {
    const result = analyzeCabinet('member-1', [item('warfarin', 'warfarin')], db, now, profile({ pregnancy: 'UNKNOWN' }));
    expect(result.report.overallRisk).toBe('UNKNOWN');
    const [finding] = profileFindings(result, 'PREGNANCY');
    expect(finding?.assessment.level).toBe('UNKNOWN');
    expect(finding?.subject).toContain('妊娠状态未确认');
    if (finding?.assessment.level === 'UNKNOWN') expect(finding.assessment.reason).toContain('不能假定');
  });

  it('adds no profile findings when the profile is absent or the answer is negative', () => {
    const withoutProfile = analyzeCabinet('member-1', [item('accutane', 'isotretinoin')], db, now);
    expect(withoutProfile.report.findings.some(({ kind }) => ['PREGNANCY', 'BREASTFEEDING', 'DRUG_CONDITION'].includes(kind))).toBe(false);
    const negative = analyzeCabinet('member-1', [item('accutane', 'isotretinoin')], db, now, profile({ pregnancy: 'NO' }));
    expect(profileFindings(negative, 'PREGNANCY')).toHaveLength(0);
  });

  it('throws when the profile does not belong to the analyzed member', () => {
    expect(() => analyzeCabinet('other-member', [item('accutane', 'isotretinoin')], db, now, profile({ pregnancy: 'YES' }))).toThrow('成员档案与药箱成员不一致');
  });

  it('passes the profile through the FSM analysis node', () => {
    const machine = new MedicationSafetyMachine({ runId: 'run-profile', profileId: 'member-1', profile: profile({ pregnancy: 'YES' }), db, cabinet: [item('accutane', 'isotretinoin')] });
    machine.preGuardrail('');
    const state = machine.checkCommittedCabinet();
    expect(state.phase).toBe('CITED_EXPLANATION');
    if (state.phase !== 'CITED_EXPLANATION') return;
    expect(state.analysis.report.findings.some(({ kind, assessment }) => kind === 'PREGNANCY' && assessment.level === 'HIGH')).toBe(true);
  });
});
