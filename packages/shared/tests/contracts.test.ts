import { describe, expect, it } from 'vitest';
import {
  CabinetAuditReportSchema, CabinetAuditRequestSchema, CabinetAuditResultSchema, CabinetItemSchema, ConfirmedMedicationSchema, ConflictReportSchema,
  EvidenceDraftItemSchema, EvidenceItemSchema, EvidencePackSchema, ExtractionDraftSchema, FamilyProfileSchema, FAERS_LIMITATION,
  FsmPhaseSchema, FsmStateSchema, FsmWarningSchema, HumanConfirmationCardSchema, LocalWorkspaceBackupSchema, MedicationImageSchema,
  QuickCheckInputSchema, QuickCheckRequestSchema, QuickCheckResultSchema, RiskAssessmentSchema, RiskLevelSchema,
  SourceEvidenceRequestSchema, SourceEvidenceResultSchema, SpacingRecommendationSchema,
  HandoffCardInputSchema, HandoffCardSnapshotSchema, DemoScenarioIdSchema, DemoScenarioResultSchema,
} from '../src/index';

const now = '2026-11-23T12:00:00Z';
const profileId = 'member-1';
const profile = {
  id: profileId, displayName: '家人', ageGroup: 'ADULT', sex: 'FEMALE', pregnancy: 'UNKNOWN',
  breastfeeding: 'NO', allergies: { status: 'NONE_REPORTED' }, liverFunction: 'UNKNOWN',
  kidneyFunction: 'NORMAL', chronicConditions: { status: 'REPORTED', entries: ['示例病史'] },
};
const ingredient = { labelName: '对乙酰氨基酚', inn: 'acetaminophen', rxcui: '161', dosePerIntake: { amount: 200, unit: 'mg' } };
const draft = {
  productName: '示例片剂', chineseGenericName: '对乙酰氨基酚', category: 'MEDICATION',
  frequency: { kind: 'DAILY', dosesPerDay: 2 }, contraindicationExcerpts: [], ingredients: [ingredient],
};
const card = { id: 'card-1', source: 'IMAGE', draft };
const confirmed = { ...draft, confirmation: { cardId: card.id, confirmedBy: 'USER', confirmedAt: now } };
const image = { bytes: new Uint8Array([1, 2, 3]), width: 900, height: 1280, mediaType: 'image/png' };
const e1 = { id: 'E1', title: '示例证据', excerpt: '仅用于结构测试', sourceReference: 'test:1', source: 'LOCAL_RULE' };
const evidence = { items: [e1] };
const unknown = { level: 'UNKNOWN', basis: 'INSUFFICIENT_EVIDENCE', reason: '缺少数据', evidenceIds: [] };
const green = { level: 'LOW_SAFE', basis: 'EXPLICIT_NO_CONFLICT_AND_WITHIN_LIMIT', reason: '测试占位', evidenceIds: ['E1'] };
const finding = { id: 'finding-1', kind: 'COVERAGE_GAP', itemIds: ['item-1', 'item-2'], subject: '示例组合', assessment: unknown };
const report = { profileId, calculatedAt: now, overallRisk: 'UNKNOWN', findings: [finding], dailyDoses: [] };
const analysis = { report, evidence };
const state = { runId: 'run-1', profileId, warnings: [] };

function passes(schema: { safeParse(input: unknown): { success: boolean } }, value: unknown) {
  expect(schema.safeParse(value).success).toBe(true);
}
function rejects(schema: { safeParse(input: unknown): { success: boolean } }, value: unknown) {
  expect(schema.safeParse(value).success).toBe(false);
}

describe('风险和成员', () => {
  it.each(['HIGH', 'MODERATE', 'LOW_SAFE', 'UNKNOWN'])('接受风险级别 %s', (level) => passes(RiskLevelSchema, level));
  it('拦截未定义等级和没有证据的绿色结论', () => {
    rejects(RiskLevelSchema, 'SAFE');
    passes(RiskAssessmentSchema, green);
    rejects(RiskAssessmentSchema, { ...green, evidenceIds: [] });
    rejects(RiskAssessmentSchema, { ...green, basis: 'INSUFFICIENT_EVIDENCE' });
  });
  it('区分未知、未报告和已报告', () => {
    passes(FamilyProfileSchema, profile);
    passes(FamilyProfileSchema, { ...profile, allergies: { status: 'UNKNOWN' } });
    rejects(FamilyProfileSchema, { ...profile, allergies: { status: 'REPORTED', entries: [] } });
    rejects(FamilyProfileSchema, { ...profile, pregnancy: false });
    rejects(FamilyProfileSchema, { ...profile, ageGroup: 'young' });
    rejects(FamilyProfileSchema, { ...profile, displayName: '  ' });
    passes(LocalWorkspaceBackupSchema, { version: 1, exportedAt: now, profiles: [profile], cabinetItems: [{ ...confirmed, profileId, id: 'item-1' }] });
    rejects(LocalWorkspaceBackupSchema, { version: 1, exportedAt: now, profiles: [profile], cabinetItems: [{ ...confirmed, profileId: 'missing-member', id: 'item-1' }] });
  });
});

describe('药品、确认卡和买前沙盒', () => {
  it('草稿允许未知，人工确认及入箱需要确认记录和成员归属', () => {
    passes(ExtractionDraftSchema, draft);
    passes(ExtractionDraftSchema, { ...draft, productName: null, chineseGenericName: null, ingredients: [], frequency: { kind: 'UNKNOWN' } });
    passes(HumanConfirmationCardSchema, card);
    passes(ConfirmedMedicationSchema, confirmed);
    passes(ConfirmedMedicationSchema, { ...confirmed, frequency: { kind: 'UNKNOWN' }, ingredients: [{ ...ingredient, dosePerIntake: null }] });
    passes(CabinetItemSchema, { ...confirmed, profileId, id: 'item-1' });
    rejects(ConfirmedMedicationSchema, draft);
    rejects(ConfirmedMedicationSchema, { ...confirmed, confirmation: { ...confirmed.confirmation, confirmedBy: 'MODEL' } });
    rejects(ConfirmedMedicationSchema, { ...confirmed, productName: null, chineseGenericName: null, ingredients: [] });
    rejects(CabinetItemSchema, { ...confirmed, id: 'item-1' });
  });
  it('拦截负剂量、错误单位、不合法的 RxCUI 和频次', () => {
    rejects(ExtractionDraftSchema, { ...draft, ingredients: [{ ...ingredient, dosePerIntake: { amount: -1, unit: 'mg' } }] });
    rejects(ExtractionDraftSchema, { ...draft, ingredients: [{ ...ingredient, dosePerIntake: { amount: 1, unit: '???' } }] });
    rejects(ExtractionDraftSchema, { ...draft, ingredients: [{ ...ingredient, rxcui: 'abc' }] });
    rejects(ExtractionDraftSchema, { ...draft, frequency: { kind: 'DAILY', dosesPerDay: 0 } });
  });
  it('手动和图片入口分开校验，输出带已确认候选项', () => {
    passes(QuickCheckInputSchema, { profileId, source: 'MANUAL', text: '示例药' });
    passes(QuickCheckInputSchema, { profileId, source: 'IMAGE', image, mediaSource: 'CLIPBOARD' });
    rejects(QuickCheckInputSchema, { profileId, source: 'IMAGE', image: { ...image, height: 1281 }, mediaSource: 'FILE' });
    rejects(QuickCheckInputSchema, { profileId, source: 'MANUAL', text: ' ', image });
    rejects(MedicationImageSchema, { ...image, bytes: new Uint8Array() });
    passes(QuickCheckResultSchema, { ...analysis, candidateId: 'item-2', candidate: confirmed });
    rejects(QuickCheckResultSchema, { ...analysis, candidateId: 'item-2', candidate: draft });
    passes(QuickCheckRequestSchema, { profileId, source: 'MANUAL', profile, calculatedAt: now });
    rejects(QuickCheckRequestSchema, { profileId, source: 'MANUAL', profile: { ...profile, id: 'other' } });
  });
});

describe('证据、冲突和药箱体检', () => {
  it('证据编号唯一；FAERS 必须带非因果说明；外部请求严禁携带成员档案', () => {
    passes(EvidencePackSchema, evidence);
    rejects(EvidenceItemSchema, { ...e1, id: '[E1]' });
    rejects(EvidencePackSchema, { items: [e1, e1] });
    rejects(EvidenceItemSchema, { ...e1, source: 'OPENFDA_FAERS' });
    passes(EvidenceItemSchema, { ...e1, source: 'OPENFDA_FAERS', limitation: FAERS_LIMITATION });
    rejects(EvidenceDraftItemSchema, { source: 'OPENFDA_FAERS', title: '事件', excerpt: '频次', sourceReference: 'faers:1' });
    passes(EvidenceDraftItemSchema, { source: 'OPENFDA_FAERS', title: '事件', excerpt: '频次', sourceReference: 'faers:1', limitation: FAERS_LIMITATION });
    passes(SourceEvidenceRequestSchema, { ingredient: 'acetaminophen', authorized: true, includeLactation: false });
    rejects(SourceEvidenceRequestSchema, { ingredient: 'acetaminophen', authorized: false });
    rejects(SourceEvidenceRequestSchema, { ingredient: 'acetaminophen', authorized: true, profileId: 'member-1' });
    passes(SourceEvidenceResultSchema, {
      query: 'acetaminophen',
      evidence: [{ source: 'RXNORM', title: 'RxNorm', excerpt: '161', sourceReference: 'rxnorm:161' }],
      sourceStatuses: [{ source: 'RXNORM', status: 'OK' }],
      warnings: [],
    });
  });
  it('不允许把未知或红项汇总成绿灯，并校验版本信息', () => {
    passes(ConflictReportSchema, report);
    passes(ConflictReportSchema, { ...report, versions: { ruleVersion: '2026.12-m1b', databaseVersion: 'db-v2-test', databaseBuiltAt: now } });
    rejects(ConflictReportSchema, { ...report, versions: { ruleVersion: '', databaseVersion: 'db-v2-test' } });
    rejects(ConflictReportSchema, { ...report, overallRisk: 'LOW_SAFE' });
    rejects(ConflictReportSchema, { ...report, overallRisk: 'LOW_SAFE', findings: [] });
    const high = { ...finding, assessment: { level: 'HIGH', reason: '示例红灯', evidenceIds: ['E1'] } };
    passes(ConflictReportSchema, { ...report, overallRisk: 'HIGH', findings: [high] });
    rejects(ConflictReportSchema, { ...report, overallRisk: 'MODERATE', findings: [high] });
  });
  it('剂量报告接受明确累计，也允许无法计算，拦截负数和缺失阈值', () => {
    const daily = { ingredient: '示例成分', contributions: [{ itemId: 'item-1', dailyDose: { amount: 2, unit: 'mg' } }], status: 'WITHIN_LIMIT', total: { amount: 2, unit: 'mg' }, limit: { amount: 4, unit: 'mg' }, evidenceIds: ['E1'] };
    passes(ConflictReportSchema, { ...report, dailyDoses: [daily] });
    passes(ConflictReportSchema, { ...report, dailyDoses: [{ ...daily, status: 'UNKNOWN', total: null, limit: null, reason: '剂量不全' }] });
    rejects(ConflictReportSchema, { ...report, dailyDoses: [{ ...daily, limit: null }] });
    rejects(ConflictReportSchema, { ...report, dailyDoses: [{ ...daily, total: { amount: -1, unit: 'mg' } }] });
  });
  it('矩阵不能自配对、重复配对或引用不存在的成员药品与证据', () => {
    const cell = { itemIds: ['item-1', 'item-2'], assessment: unknown };
    const audit = { ...analysis, itemIds: ['item-1', 'item-2'], riskMatrix: [cell] };
    passes(CabinetAuditReportSchema, audit);
    rejects(CabinetAuditReportSchema, { ...audit, riskMatrix: [] });
    passes(CabinetAuditResultSchema, { ...audit, warnings: ['覆盖范围有限'], versions: { ruleVersion: '2026.12-m1b', databaseVersion: 'db-v2-test' } });
    passes(CabinetAuditRequestSchema, { profileId, profile, cabinet: [{ ...confirmed, profileId, id: 'item-1' }], calculatedAt: now });
    rejects(CabinetAuditRequestSchema, { profileId, cabinet: [{ ...confirmed, profileId: 'other', id: 'item-1' }] });
    rejects(CabinetAuditReportSchema, { ...audit, riskMatrix: [{ ...cell, itemIds: ['item-1', 'item-1'] }] });
    rejects(CabinetAuditReportSchema, { ...audit, riskMatrix: [cell, { ...cell, itemIds: ['item-2', 'item-1'] }] });
    rejects(CabinetAuditReportSchema, { ...audit, riskMatrix: [{ ...cell, itemIds: ['item-1', 'missing'] }] });
    rejects(CabinetAuditReportSchema, { ...audit, riskMatrix: [{ ...cell, assessment: { ...green, evidenceIds: ['E9'] } }] });
    rejects(QuickCheckResultSchema, { ...analysis, candidateId: 'item-2', candidate: confirmed, report: { ...report, findings: [{ ...finding, assessment: { ...unknown, evidenceIds: ['E9'] } }] } });
    passes(SpacingRecommendationSchema, {
      findingId: 'pair-1', evidenceId: 'E1', subject: '左甲状腺素 + 碳酸钙', itemIds: ['item-1', 'item-2'],
      minimumGapHours: 4, morningNote: '早餐前 30–60 分钟空腹', otherMedicationNote: '至少间隔 4 小时',
    });
    rejects(SpacingRecommendationSchema, {
      findingId: 'pair-1', evidenceId: 'E1', subject: '无时长', itemIds: ['item-1'],
      minimumGapHours: 0, morningNote: 'a', otherMedicationNote: 'b',
    });
    passes(HandoffCardInputSchema, { profile, cabinet: [{ ...confirmed, profileId, id: 'item-1' }], analysis, warnings: [], generatedAt: now });
    rejects(HandoffCardInputSchema, { profile, cabinet: [{ ...confirmed, profileId: 'other', id: 'item-1' }], analysis: null });
    passes(HandoffCardSnapshotSchema, {
      title: '就医沟通一页纸', generatedAt: now, calculatedAt: now, versions: null, overallRisk: 'UNKNOWN',
      profileFields: [{ label: '成员', value: '家人' }], medications: [], medicationsOmitted: false,
      risks: [], unknownGaps: [], warnings: [], excludedFields: [], disclaimers: ['仅供沟通'],
    });
  });
});

describe('六步流程与告警', () => {
  const phaseStates = [
    { phase: 'PRE_GUARDRAIL' },
    { phase: 'EXTRACTION_AND_CONFIRMATION' },
    { phase: 'SLOT_FILLING', confirmedMedications: [confirmed] },
    { phase: 'DETERMINISTIC_ANALYSIS', confirmedMedications: [confirmed] },
    { phase: 'CITED_EXPLANATION', analysis },
    { phase: 'POST_VALIDATION', analysis },
  ];
  it.each(phaseStates)('接受运行阶段 $phase', (phaseState) => {
    passes(FsmPhaseSchema, phaseState.phase);
    passes(FsmStateSchema, { ...state, ...phaseState, status: 'RUNNING' });
  });
  it('红线拦截固定为 HIGH，确认必须携带确认卡', () => {
    const block = { ...state, phase: 'PRE_GUARDRAIL', status: 'BLOCKED', risk: 'HIGH', reason: 'PRESCRIPTION_REQUEST', guidance: '请咨询医生' };
    const wait = { ...state, phase: 'EXTRACTION_AND_CONFIRMATION', status: 'AWAITING_CONFIRMATION' };
    passes(FsmStateSchema, block);
    rejects(FsmStateSchema, { ...block, risk: 'UNKNOWN' });
    passes(FsmStateSchema, { ...wait, card });
    rejects(FsmStateSchema, wait);
  });
  it('追问限制为一至两项，分析不能携带未确认草稿', () => {
    const question = { id: 'q1', prompt: '请确认规格', options: ['已知', '不知道'] };
    const clarify = { ...state, phase: 'SLOT_FILLING', status: 'AWAITING_CLARIFICATION', confirmedMedications: [confirmed] };
    passes(FsmStateSchema, { ...clarify, questions: [question] });
    rejects(FsmStateSchema, { ...clarify, questions: [question, question, question] });
    rejects(FsmStateSchema, { ...state, phase: 'DETERMINISTIC_ANALYSIS', status: 'RUNNING', confirmedMedications: [draft] });
  });
  it('告警有来源阶段和有效代码，完成态的证据引用与成员必须对应', () => {
    const warning = { phase: 'DETERMINISTIC_ANALYSIS', code: 'EXTERNAL_API_TIMEOUT', message: '示例接口超时' };
    const complete = { ...state, phase: 'POST_VALIDATION', status: 'COMPLETE', analysis, warnings: [warning], claims: [{ text: '示例说明', evidenceIds: ['E1'] }], disclaimers: ['示例提示'] };
    passes(FsmWarningSchema, warning);
    rejects(FsmWarningSchema, { ...warning, code: 'WHATEVER' });
    passes(FsmStateSchema, complete);
    rejects(FsmStateSchema, { ...complete, profileId: 'another-member' });
    rejects(FsmStateSchema, { ...complete, claims: [{ text: '示例说明', evidenceIds: ['E9'] }] });
    passes(DemoScenarioIdSchema, 'cold-overlap');
    rejects(DemoScenarioIdSchema, 'unknown-scenario');
    passes(DemoScenarioResultSchema, {
      scenarioId: 'cold-overlap', title: '演示', eyebrow: '红灯', syntheticDemo: true,
      profile, cabinet: [], input: '测试', replayText: '演示说明', state: complete,
    });
    rejects(DemoScenarioResultSchema, {
      scenarioId: 'cold-overlap', title: '演示', eyebrow: '红灯', syntheticDemo: false,
      profile, cabinet: [], input: '测试', replayText: '演示说明', state: complete,
    });
  });
});
