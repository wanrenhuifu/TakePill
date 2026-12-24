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
  it('flags only the matching item and cites the confirmed ingredient without copying unrelated history', () => {
    const combination = item('combination', 'metformin');
    combination.ingredients.push({ inn: 'codeine', labelName: '可待因', rxcui: null, dosePerIntake: null });
    const result = analyzeCabinet('member-1', [combination, item('other', 'warfarin')], db, now, profile({
      allergies: { status: 'REPORTED', entries: ['  METFORMIN ', 'metformin', '可待因', '无关过敏史'] },
    }));
    expect(result.report.overallRisk).toBe('HIGH');
    const findings = profileFindings(result, 'ALLERGY');
    expect(findings).toHaveLength(1);
    const [match] = findings;
    expect(match).toMatchObject({ itemIds: ['combination'], assessment: { level: 'HIGH' } });
    const cited = result.evidence.items.filter(({ id }) => match?.assessment.evidenceIds.includes(id));
    expect(cited).toEqual([expect.objectContaining({
      source: 'LOCAL_RULE', sourceReference: 'LOCAL_RULE:ALLERGY_INGREDIENT_MATCH',
      excerpt: expect.stringContaining('metformin、可待因'),
    })]);
    expect(JSON.stringify(result)).not.toContain('无关过敏史');
  });

  it('uses the shared ingredient key for reported and confirmed names across languages', () => {
    const result = analyzeCabinet('member-1', [item('a', 'acetaminophen')], db, now, profile({
      allergies: { status: 'REPORTED', entries: ['对乙酰氨基酚'] },
    }));
    expect(profileFindings(result, 'ALLERGY')).toMatchObject([{ itemIds: ['a'], assessment: { level: 'HIGH' } }]);
  });

  it('warns once about unknown food coverage without fabricating a food pair or requiring a profile', () => {
    const result = analyzeCabinet('member-1', [item('a', 'warfarin'), item('b', 'metformin')], db, now);
    expect(result.warnings.filter((warning) => warning.includes('食物'))).toEqual([expect.stringContaining('UNKNOWN')]);
    expect(profileFindings(result, 'DRUG_FOOD')).toEqual([]);
    expect(analyzeCabinet('member-1', [], db, now).warnings).toEqual([]);
  });

  it('does not infer allergies from partial matches, product names, notes or bare RxCUIs', () => {
    const product = item('codeine', 'metformin');
    product.usageNote = 'warfarin';
    product.ingredients.push({ inn: null, labelName: null, rxcui: '12345', dosePerIntake: null });
    const result = analyzeCabinet('member-1', [product], db, now, profile({
      allergies: { status: 'REPORTED', entries: ['met', 'metformin XR', 'codeine', 'warfarin', '12345'] },
    }));
    expect(profileFindings(result, 'ALLERGY')).toEqual([]);
    expect(result.report.overallRisk).toBe('UNKNOWN');
  });

  it('keeps one explicit condition coverage gap alongside a known high risk without inferring disease rules', () => {
    const result = analyzeCabinet('member-1', [item('a', 'isotretinoin'), item('b', 'metformin')], db, now, profile({
      pregnancy: 'YES', chronicConditions: { status: 'REPORTED', entries: ['肾病', '其他病史'] },
    }));
    expect(result.report.overallRisk).toBe('HIGH');
    const gaps = profileFindings(result, 'DRUG_CONDITION');
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({ itemIds: ['a', 'b'], assessment: { level: 'UNKNOWN', basis: 'INSUFFICIENT_EVIDENCE' } });
    const cited = result.evidence.items.filter(({ id }) => gaps[0]?.assessment.evidenceIds.includes(id));
    expect(cited).toEqual([expect.objectContaining({ source: 'LOCAL_RULE', sourceReference: 'LOCAL_RULE:REPORTED_CONDITIONS_NOT_COVERED' })]);
    expect(JSON.stringify(result)).not.toContain('肾病');
  });

  it('retains the reported condition gap without ingredients but creates no finding for an empty cabinet', () => {
    const member = profile({ chronicConditions: { status: 'REPORTED', entries: ['待核对'] } });
    const result = analyzeCabinet('member-1', [{ ...item('a', 'codeine'), ingredients: [] }], db, now, member);
    expect(profileFindings(result, 'DRUG_CONDITION')[0]?.assessment.level).toBe('UNKNOWN');
    expect(analyzeCabinet('member-1', [], db, now, member).report.findings).toEqual([]);
  });

  it.each(['UNKNOWN', 'NONE_REPORTED'] as const)('adds no blanket finding for %s histories', (status) => {
    const result = analyzeCabinet('member-1', [item('a', 'codeine')], db, now, profile({
      allergies: { status }, chronicConditions: { status },
    }));
    expect(result.report.findings.filter(({ id }) => id.startsWith('profile-rule-'))).toEqual([]);
    expect(result.report.overallRisk).toBe('UNKNOWN');
  });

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

  it('matches common salt aliases and labelName entries in profile rules', () => {
    const warfarinSalt: CabinetItem = {
      ...item('w-salt', 'warfarin sodium'),
      ingredients: [{ labelName: '华法林钠', inn: 'warfarin sodium', rxcui: null, dosePerIntake: { amount: 2.5, unit: 'mg' } }],
    };
    const metforminLabelOnly: CabinetItem = {
      ...item('m-label', 'metformin'),
      ingredients: [{ labelName: '二甲双胍', inn: null, rxcui: null, dosePerIntake: { amount: 500, unit: 'mg' } }],
    };
    const pregResult = analyzeCabinet('member-1', [warfarinSalt], db, now, profile({ pregnancy: 'YES' }));
    expect(profileFindings(pregResult, 'PREGNANCY')[0]?.assessment.level).toBe('HIGH');

    const kidneyResult = analyzeCabinet('member-1', [metforminLabelOnly], db, now, profile({ kidneyFunction: 'IMPAIRED' }));
    expect(profileFindings(kidneyResult, 'DRUG_CONDITION')[0]?.assessment.level).toBe('MODERATE');
  });
});
