import { describe, expect, it } from 'vitest';
import { analyzeCabinet, analyzeCabinetAudit, analyzeQuickCheck, buildHandoffSnapshot, buildQuickCheckAddProposal, deriveSpacingRecommendations, inspectPreGuardrail, RULE_VERSION, validateExplanation, type CabinetItem, type DatabaseDrug, type DatabaseInteraction, type DatabaseMetadata, type DatabaseReader, type FamilyProfile } from '../src/index';

const now = '2026-11-24T00:00:00Z';
const adultProfile: FamilyProfile = {
  id: 'member-1', displayName: '成人测试', ageGroup: 'ADULT', sex: 'FEMALE', pregnancy: 'NO', breastfeeding: 'NO',
  allergies: { status: 'NONE_REPORTED' }, liverFunction: 'NORMAL', kidneyFunction: 'NORMAL', chronicConditions: { status: 'NONE_REPORTED' },
};
function item(id: string, inn: string, amount = 500): CabinetItem {
  return {
    id, profileId: 'member-1', productName: id, chineseGenericName: null, category: 'MEDICATION',
    ingredients: [{ labelName: inn, inn, rxcui: null, dosePerIntake: { amount, unit: 'mg' } }],
    frequency: { kind: 'DAILY', dosesPerDay: 2 }, contraindicationExcerpts: [],
    confirmation: { cardId: `card-${id}`, confirmedBy: 'USER', confirmedAt: now },
  };
}
class FakeDb implements DatabaseReader {
  public constructor(
    private readonly names: readonly DatabaseDrug[],
    private readonly relations: readonly DatabaseInteraction[],
    private readonly meta: DatabaseMetadata | null = { schemaVersion: '2', databaseVersion: 'db-v2-test', builtAt: now },
  ) {}
  public findDrugsByName(name: string): readonly DatabaseDrug[] { return this.names.filter((drug) => drug.name.toLocaleLowerCase() === name.toLocaleLowerCase()); }
  public findInteractions(a: number, b: number): readonly DatabaseInteraction[] { const low = Math.min(a, b); const high = Math.max(a, b); return this.relations.filter((row) => row.drugAId === low && row.drugBId === high); }
  public getMetadata(): DatabaseMetadata | null { return this.meta; }
  public close(): void {}
}
const acetaminophen: DatabaseDrug = { id: 1, source: 'DDINTER', sourceId: 'DDInter1', name: 'acetaminophen', normalizedName: 'acetaminophen' };
const ibuprofen: DatabaseDrug = { id: 2, source: 'DDINTER', sourceId: 'DDInter2', name: 'ibuprofen', normalizedName: 'ibuprofen' };
const major: DatabaseInteraction = { drugAId: 1, drugBId: 2, severity: 'MAJOR', source: 'DDINTER', relation: 'interacts_with', sourceRecord: 'test:1', evidenceText: 'Major' };

describe('deterministic engine and guardrails', () => {
  it('marks duplicate acetaminophen above 4g/day HIGH', () => {
    const result = analyzeCabinet('member-1', [item('cold-a', 'acetaminophen', 1250), item('cold-b', 'acetaminophen', 1250)], new FakeDb([acetaminophen], []), now, adultProfile);
    expect(result.report.overallRisk).toBe('HIGH');
    expect(result.report.dailyDoses[0]?.status).toBe('ABOVE_LIMIT');
    expect(result.report.findings.some(({ kind }) => kind === 'DUPLICATE_INGREDIENT')).toBe(true);
    // A pair sharing an over-limit ingredient must not display as a green "no interaction".
    expect(result.report.findings.find(({ kind }) => kind === 'DRUG_DRUG')?.assessment.level).not.toBe('LOW_SAFE');
  });
  it('groups verified aliases without assuming a missing profile is a healthy adult', () => {
    const db = new FakeDb([acetaminophen], []);
    const a = item('a', 'acetaminophen', 1200);
    const b = item('b', 'paracetamol', 1000);
    b.ingredients[0]!.inn = null;
    b.ingredients[0]!.labelName = '对乙酰氨基酚';
    const audit = (items: CabinetItem[], profile?: FamilyProfile) => analyzeCabinet('member-1', items, db, now, profile).report;
    expect(audit([a, b], adultProfile).dailyDoses).toMatchObject([{ status: 'ABOVE_LIMIT', total: { amount: 4400 } }]);
    expect(audit([a]).dailyDoses[0]?.status).toBe('UNKNOWN');
    expect(audit([a], { ...adultProfile, pregnancy: 'YES' }).dailyDoses[0]?.status).toBe('UNKNOWN');
    expect(audit([a, b]).overallRisk).toBe('HIGH');
    expect(audit([a, { ...b, status: 'STOPPED' }], adultProfile).dailyDoses[0]?.status).toBe('WITHIN_LIMIT');
    expect(audit([a, b, { ...a, id: 'c', frequency: { kind: 'UNKNOWN' } }], adultProfile).overallRisk).toBe('HIGH');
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
    const result = analyzeCabinet('member-1', [noDose], new FakeDb([acetaminophen], []), now, adultProfile);
    const summary = result.report.dailyDoses[0];
    expect(summary?.status).toBe('UNKNOWN');
    if (summary?.status === 'UNKNOWN') expect(summary.reason).toContain('缺少单次剂量');
  });
  it('does not mark a mapped pair green when the dose limit is unknown', () => {
    const result = analyzeCabinet('member-1', [item('a', 'acetaminophen'), item('b', 'ibuprofen')], new FakeDb([acetaminophen, ibuprofen], []), now);
    expect(result.report.findings.find(({ kind }) => kind === 'DRUG_DRUG')?.assessment.level).toBe('UNKNOWN');
    expect(result.report.overallRisk).toBe('UNKNOWN');
  });
  it('keeps a mapped pair with no interaction record UNKNOWN even when doses are within the limit', () => {
    const result = analyzeCabinet('member-1', [item('cold-a', 'acetaminophen'), item('cold-b', 'acetaminophen')], new FakeDb([acetaminophen], []), now, adultProfile);
    expect(result.report.dailyDoses.map(({ status }) => status)).toEqual(['WITHIN_LIMIT']);
    expect(result.report.findings).toHaveLength(1);
    const pair = result.report.findings.find(({ kind }) => kind === 'DRUG_DRUG');
    expect(pair?.assessment).toMatchObject({ level: 'UNKNOWN', basis: 'INSUFFICIENT_EVIDENCE' });
    expect(result.evidence.items.find(({ id }) => id === pair?.assessment.evidenceIds[0])?.excerpt).toContain('没有记录');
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
  it('never applies adult acetaminophen limits as WITHIN_LIMIT for children or impaired liver, and records rule/db versions', () => {
    const child = analyzeCabinet('member-1', [item('a', 'acetaminophen', 500)], new FakeDb([acetaminophen], []), now, { ...adultProfile, ageGroup: 'CHILD' });
    expect(child.report.dailyDoses[0]).toMatchObject({ status: 'UNKNOWN', total: null, limit: null });
    expect(child.report.overallRisk).toBe('UNKNOWN');
    expect(child.report.versions).toEqual({ ruleVersion: RULE_VERSION, databaseVersion: 'db-v2-test', databaseBuiltAt: now });

    const impaired = analyzeCabinet('member-1', [item('a', 'acetaminophen', 500)], new FakeDb([acetaminophen], []), now, { ...adultProfile, liverFunction: 'IMPAIRED' });
    expect(impaired.report.dailyDoses[0]?.status).toBe('UNKNOWN');
    expect(impaired.report.overallRisk).toBe('UNKNOWN');

    const childHigh = analyzeCabinet('member-1', [item('a', 'acetaminophen', 1250), item('b', 'acetaminophen', 1250)], new FakeDb([acetaminophen], []), now, { ...adultProfile, ageGroup: 'CHILD' });
    expect(childHigh.report.overallRisk).toBe('HIGH');

    const adult = analyzeCabinet('member-1', [item('a', 'acetaminophen', 500)], new FakeDb([acetaminophen], []), now, adultProfile);
    expect(adult.report.dailyDoses[0]?.status).toBe('WITHIN_LIMIT');
    expect(adult.evidence.items.find((entry) => entry.id === adult.report.dailyDoses[0]?.evidenceIds[0])?.excerpt).toContain(RULE_VERSION);
  });
  it('rejects oversized audits before expanding the pair matrix', () => {
    const cabinet = Array.from({ length: 51 }, (_, i) => item(String(i), 'acetaminophen'));
    expect(() => analyzeCabinetAudit({ profileId: 'member-1', cabinet }, new FakeDb([], []))).toThrow('单次核对上限');
  });
  it('builds a full riskMatrix and version metadata via analyzeCabinetAudit without mutating inputs', () => {
    const items = [item('a', 'acetaminophen', 500), item('b', 'ibuprofen', 200)];
    const snapshot = structuredClone(items);
    const audit = analyzeCabinetAudit(
      { profileId: 'member-1', profile: adultProfile, cabinet: items, calculatedAt: now },
      new FakeDb([acetaminophen, ibuprofen], [major]),
    );
    expect(audit.itemIds).toEqual(['a', 'b']);
    expect(audit.riskMatrix).toHaveLength(1);
    expect(audit.riskMatrix[0]?.assessment.level).toBe('HIGH');
    expect(audit.versions).toEqual({ ruleVersion: RULE_VERSION, databaseVersion: 'db-v2-test', databaseBuiltAt: now });
    expect(audit.report.overallRisk).toBe('HIGH');
    expect(items).toEqual(snapshot);
  });
  it('runs analyzeQuickCheck as a read-only sandbox and builds an explicit confirmation proposal to transfer', () => {
    const cabinet = [item('a', 'acetaminophen', 500)];
    const snapshot = structuredClone(cabinet);
    const { id: _id, profileId: _pid, ...candidate } = item('cand', 'ibuprofen', 200);
    const result = analyzeQuickCheck(
      { profileId: 'member-1', source: 'MANUAL', profile: adultProfile, calculatedAt: now },
      candidate,
      cabinet,
      new FakeDb([acetaminophen, ibuprofen], [major]),
    );
    expect(cabinet).toEqual(snapshot);
    expect(result.candidateId).toBe('quick-check-card-cand');
    expect(result.warnings.some(w => w.includes('食物'))).toBe(true);
    expect(result.candidate.source).toBe('MANUAL');
    expect(() => analyzeQuickCheck({ profileId: 'member-1', source: 'IMAGE' }, { ...candidate, ingredients: [] }, cabinet, new FakeDb([], []))).toThrow('请先核对');
    expect(result.report.overallRisk).toBe('HIGH');

    const proposal = buildQuickCheckAddProposal(result, 'batch-qc-1');
    expect(proposal.checkRisks).toBe(true);
    expect(proposal.actions).toHaveLength(1);
    expect(proposal.actions[0]?.type).toBe('add_cabinet_item');
    expect(proposal.warnings[0]).toContain('高危红灯');
  });
  it('derives spacing recommendations only from evidence-backed MODERATE spacing rules', () => {
    const levo: DatabaseDrug = { id: 10, source: 'DDINTER', sourceId: 'DDInter1064', name: 'levothyroxine', normalizedName: 'levothyroxine' };
    const calcium: DatabaseDrug = { id: 11, source: 'DDINTER', sourceId: 'DDInter271', name: 'calcium carbonate', normalizedName: 'calcium carbonate' };
    const mod: DatabaseInteraction = { drugAId: 10, drugBId: 11, severity: 'MODERATE', source: 'DDINTER', relation: 'interacts_with', sourceRecord: 'A:22376', evidenceText: 'Moderate' };
    const spaced = analyzeCabinet('member-1', [item('t4', 'levothyroxine', 50), item('ca', 'calcium carbonate', 600)], new FakeDb([levo, calcium], [mod]), now, adultProfile);
    const recommendations = deriveSpacingRecommendations(spaced.report);
    expect(recommendations).toHaveLength(1);
    expect(recommendations[0]).toMatchObject({ minimumGapHours: 4, itemIds: ['t4', 'ca'] });
    expect(spaced.evidence.items.some((e) => e.id === recommendations[0]?.evidenceId && e.source === 'MEDLINEPLUS')).toBe(true);

    const genericMod = analyzeCabinet('member-1', [item('a', 'acetaminophen'), item('b', 'ibuprofen')], new FakeDb([acetaminophen, ibuprofen], [{ ...major, severity: 'MODERATE' }]), now, adultProfile);
    expect(deriveSpacingRecommendations(genericMod.report)).toEqual([]);
    const highResult = analyzeCabinet('member-1', [item('a', 'acetaminophen'), item('b', 'ibuprofen')], new FakeDb([acetaminophen, ibuprofen], [major]), now, adultProfile);
    expect(deriveSpacingRecommendations(highResult.report)).toEqual([]);
  });
  it('builds a HandoffCardSnapshot with versions, unknown gaps, and selective field exclusion', () => {
    const cabinet = [item('a', 'acetaminophen', 500), item('b', 'mystery-herb', 100)];
    const analysis = analyzeCabinet('member-1', cabinet, new FakeDb([acetaminophen], []), now, {
      ...adultProfile,
      pregnancy: 'YES',
      allergies: { status: 'REPORTED', entries: ['青霉素'] },
    });
    const full = buildHandoffSnapshot({
      profile: { ...adultProfile, pregnancy: 'YES', allergies: { status: 'REPORTED', entries: ['青霉素'] } },
      cabinet,
      analysis: { report: analysis.report, evidence: analysis.evidence },
      warnings: [...analysis.warnings],
      generatedAt: now,
    });
    expect(full.versions?.ruleVersion).toBe(RULE_VERSION);
    expect(full.profileFields.some((f) => f.label === '孕期' && f.value === '是')).toBe(true);
    expect(full.unknownGaps.length).toBeGreaterThan(0);

    const redacted = buildHandoffSnapshot({
      profile: { ...adultProfile, pregnancy: 'YES', allergies: { status: 'REPORTED', entries: ['青霉素'] } },
      cabinet,
      analysis: { report: analysis.report, evidence: analysis.evidence },
      warnings: [...analysis.warnings],
      shareFields: {
        includeAgeGroup: true, includeSex: true, includePregnancy: false, includeBreastfeeding: false,
        includeAllergies: false, includeOrganFunction: true, includeChronicConditions: false,
        includeMedications: true, includeUnknownGaps: true, includeWarnings: false,
      },
      generatedAt: now,
    });
    expect(redacted.profileFields.some((f) => f.label === '孕期')).toBe(false);
    expect(redacted.profileFields.some((f) => f.label === '过敏史')).toBe(false);
    expect(redacted.excludedFields).toContain('孕期');
    expect(redacted.excludedFields).toContain('过敏史');
    expect(redacted.warnings).toEqual([]);
    expect(redacted.risks.map(r => r.level)).toEqual(full.risks.map(r => r.level));
    expect([...redacted.risks, ...redacted.unknownGaps].every(r => !r.evidenceLines.length && r.id.startsWith('redacted-'))).toBe(true);
  });
  it('supports AS_NEEDED maxDosesPerDay, preserves small mg precision, groups unmapped ingredients across items, and prevents MODERATE interaction from masking HIGH duplicate overdose', () => {
    const prnA: CabinetItem = {
      ...item('prn-a', 'acetaminophen', 1000),
      frequency: { kind: 'AS_NEEDED', maxDosesPerDay: 3 },
    };
    const prnB: CabinetItem = {
      ...item('prn-b', 'acetaminophen', 1000),
      frequency: { kind: 'AS_NEEDED', maxDosesPerDay: 2 },
    };
    const modSelf: DatabaseInteraction = { drugAId: 1, drugBId: 1, severity: 'MODERATE', source: 'DDINTER', relation: 'interacts_with', sourceRecord: 'self:mod', evidenceText: 'Moderate self' };
    const overResult = analyzeCabinet('member-1', [prnA, prnB], new FakeDb([acetaminophen], [modSelf]), now, adultProfile);
    expect(overResult.report.overallRisk).toBe('HIGH');
    expect(overResult.report.dailyDoses[0]).toMatchObject({ status: 'ABOVE_LIMIT', total: { amount: 5000 } });
    const pair = overResult.report.findings.find((f) => f.id === 'pair-prn-a-prn-b');
    expect(pair?.assessment.level).toBe('HIGH');
    expect(pair?.spacing).toBeUndefined();

    const microA: CabinetItem = {
      ...item('micro-a', 'acetaminophen', 100),
      ingredients: [{ labelName: 'acetaminophen', inn: 'acetaminophen', rxcui: null, dosePerIntake: { amount: 100, unit: 'ng' } }],
      frequency: { kind: 'DAILY', dosesPerDay: 1 },
    };
    const microResult = analyzeCabinet('member-1', [microA], new FakeDb([acetaminophen], []), now, adultProfile);
    expect(microResult.report.dailyDoses[0]?.total?.amount).toBeGreaterThan(0);

    const gapResult = analyzeCabinet('member-1', [item('g1', 'rare-herb'), item('g2', 'rare-herb')], new FakeDb([], []), now, adultProfile);
    const gaps = gapResult.report.findings.filter((f) => f.kind === 'COVERAGE_GAP');
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.itemIds).toEqual(['g1', 'g2']);
  });
});
