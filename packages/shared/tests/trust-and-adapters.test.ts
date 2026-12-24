import { describe, expect, it } from 'vitest';
import {
  AI_UNVERIFIED_LABEL,
  AiSupplementaryFindingSchema,
  AnalysisResultSchema,
  computeEffectiveRiskLevel,
  DEFAULT_TRUST_POLICY,
  EmergencyContactSchema,
  EmergencyHandoverCardSchema,
  EncryptedSyncEnvelopeSchema,
  ExternalDrugQuerySchema,
  ExternalDrugRecordSchema,
  FamilyProfileSchema,
  IngredientProvenanceSchema,
  LabelMaxDailyDoseSchema,
  riskSeverityRank,
  SupervisorReviewResultSchema,
  TrustPolicySchema,
  UncertaintyFallbackGuidanceSchema,
} from '../src/index';

const now = '2026-12-24T10:00:00Z';
const profileId = 'member-1';
const e1 = { id: 'E1', title: '测试证据', excerpt: '仅用于契约验证', sourceReference: 'test:1', source: 'LOCAL_RULE' as const };
const evidence = { items: [e1] };

const unknownReport = {
  profileId,
  calculatedAt: now,
  overallRisk: 'UNKNOWN' as const,
  findings: [{
    id: 'f1',
    kind: 'COVERAGE_GAP' as const,
    itemIds: ['item-1'],
    subject: '示例药',
    assessment: { level: 'UNKNOWN' as const, basis: 'INSUFFICIENT_EVIDENCE' as const, reason: '资料不足', evidenceIds: ['E1'] },
  }],
  dailyDoses: [],
};

const highReport = {
  profileId,
  calculatedAt: now,
  overallRisk: 'HIGH' as const,
  findings: [{
    id: 'f1',
    kind: 'DRUG_DRUG' as const,
    itemIds: ['item-1', 'item-2'],
    subject: '示例组合',
    assessment: { level: 'HIGH' as const, reason: '严重相互作用', evidenceIds: ['E1'] },
  }],
  dailyDoses: [],
};

const aiHigh = {
  id: 'ai-1',
  level: 'HIGH' as const,
  subject: '潜在光敏反应',
  reason: '模型提示未收录风险',
  label: AI_UNVERIFIED_LABEL,
  modelId: 'test-model',
};

describe('阶段 A：溯源、紧急联系人与信任策略契约', () => {
  it('接受全部成分来源枚举与合法说明书日上限', () => {
    for (const p of ['PACKAGE_INSERT_PHOTO', 'COMMERCIAL_DB', 'MODEL_MEMORY', 'USER_VERBAL', 'UNKNOWN']) {
      expect(IngredientProvenanceSchema.safeParse(p).success).toBe(true);
    }
    expect(IngredientProvenanceSchema.safeParse('AI_GUESS').success).toBe(false);

    expect(LabelMaxDailyDoseSchema.safeParse({
      dose: { amount: 1200, unit: 'mg' },
      provenance: 'PACKAGE_INSERT_PHOTO',
      populationScope: 'ADULT',
      excerpt: '成人一日总量不超过1.2克',
    }).success).toBe(true);

    expect(LabelMaxDailyDoseSchema.safeParse({
      dose: { amount: 0, unit: 'mg' },
      provenance: 'PACKAGE_INSERT_PHOTO',
    }).success).toBe(false);
  });

  it('EmergencyContactSchema 拒绝空联系信息并可挂载到 FamilyProfileSchema', () => {
    expect(EmergencyContactSchema.safeParse({ name: '妈妈' }).success).toBe(false);
    expect(EmergencyContactSchema.safeParse({ name: '妈妈', phone: '13800000000' }).success).toBe(true);
    expect(EmergencyContactSchema.safeParse({ name: '爸爸', wechatNote: '微信置顶：老爸' }).success).toBe(true);

    const profile = {
      id: profileId,
      displayName: '测试成员',
      ageGroup: 'ADULT',
      sex: 'UNKNOWN',
      pregnancy: 'NO',
      breastfeeding: 'NO',
      allergies: { status: 'NONE_REPORTED' },
      liverFunction: 'NORMAL',
      kidneyFunction: 'NORMAL',
      chronicConditions: { status: 'NONE_REPORTED' },
      emergencyContacts: [{ name: '配偶', relation: '配偶', phone: '13900000000' }],
    };
    expect(FamilyProfileSchema.safeParse(profile).success).toBe(true);
    expect(FamilyProfileSchema.safeParse({
      ...profile,
      emergencyContacts: Array.from({ length: 6 }, (_, i) => ({ name: `联系人${i}`, phone: '123' })),
    }).success).toBe(false);
  });

  it('校验 DEFAULT_TRUST_POLICY 与风险严重度排序', () => {
    expect(TrustPolicySchema.parse(DEFAULT_TRUST_POLICY)).toEqual(DEFAULT_TRUST_POLICY);
    expect(DEFAULT_TRUST_POLICY.allowGreenFromModelMemory).toBe(false);
    expect(DEFAULT_TRUST_POLICY.allowGreenFromUserVerbal).toBe(false);
    expect(DEFAULT_TRUST_POLICY.modelEvalStatus).toBe('UNVERIFIED');
    expect(riskSeverityRank('HIGH')).toBeGreaterThan(riskSeverityRank('MODERATE'));
    expect(riskSeverityRank('MODERATE')).toBeGreaterThan(riskSeverityRank('UNKNOWN'));
    expect(riskSeverityRank('UNKNOWN')).toBeGreaterThan(riskSeverityRank('LOW_SAFE'));
  });
});

describe('阶段 A：不对称分权与审核员契约', () => {
  it('AiSupplementaryFindingSchema 禁止 LOW_SAFE 和篡改标签', () => {
    expect(AiSupplementaryFindingSchema.safeParse(aiHigh).success).toBe(true);
    expect(AiSupplementaryFindingSchema.safeParse({ ...aiHigh, level: 'LOW_SAFE' }).success).toBe(false);
    expect(AiSupplementaryFindingSchema.safeParse({ ...aiHigh, label: '权威数据库结论' }).success).toBe(false);
  });

  it('AnalysisResultSchema 禁止任何将 effectiveOverallRisk 降级的组合', () => {
    expect(computeEffectiveRiskLevel('UNKNOWN', [aiHigh])).toBe('HIGH');
    expect(computeEffectiveRiskLevel('HIGH', [{ ...aiHigh, level: 'MODERATE' }])).toBe('HIGH');

    expect(AnalysisResultSchema.safeParse({
      report: unknownReport,
      evidence,
      aiSupplementaryFindings: [aiHigh],
      effectiveOverallRisk: 'HIGH',
    }).success).toBe(true);

    // 引擎 HIGH -> 有效 MODERATE（降级）
    expect(AnalysisResultSchema.safeParse({
      report: highReport,
      evidence,
      effectiveOverallRisk: 'MODERATE',
    }).success).toBe(false);

    // 引擎 UNKNOWN -> 有效 LOW_SAFE（降级）
    expect(AnalysisResultSchema.safeParse({
      report: unknownReport,
      evidence,
      effectiveOverallRisk: 'LOW_SAFE',
    }).success).toBe(false);

    // AI 补 HIGH 却仍写 UNKNOWN（掩盖升风险）
    expect(AnalysisResultSchema.safeParse({
      report: unknownReport,
      evidence,
      aiSupplementaryFindings: [aiHigh],
      effectiveOverallRisk: 'UNKNOWN',
    }).success).toBe(false);

    // 包含 AI 补充发现时必须提供 effectiveOverallRisk
    expect(AnalysisResultSchema.safeParse({
      report: unknownReport,
      evidence,
      aiSupplementaryFindings: [aiHigh],
    }).success).toBe(false);
  });

  it('SupervisorReviewResultSchema 强制 APPEND_WARNING 与 REWRITE_REQUIRED 携带必要字段', () => {
    expect(SupervisorReviewResultSchema.safeParse({
      verdict: 'PASS',
      issues: [],
      appendedWarnings: [],
      reviewedAt: now,
    }).success).toBe(true);

    expect(SupervisorReviewResultSchema.safeParse({
      verdict: 'APPEND_WARNING',
      issues: ['提示不足'],
      appendedWarnings: [],
      reviewedAt: now,
    }).success).toBe(false);

    expect(SupervisorReviewResultSchema.safeParse({
      verdict: 'APPEND_WARNING',
      issues: ['提示不足'],
      appendedWarnings: [],
      supplementaryFindings: [aiHigh],
      reviewedAt: now,
    }).success).toBe(true);

    expect(SupervisorReviewResultSchema.safeParse({
      verdict: 'REWRITE_REQUIRED',
      issues: ['把未知说成安全'],
      appendedWarnings: [],
      reviewedAt: now,
    }).success).toBe(false);

    expect(SupervisorReviewResultSchema.safeParse({
      verdict: 'REWRITE_REQUIRED',
      issues: ['把未知说成安全'],
      appendedWarnings: [],
      rewriteGuidance: '请删掉“可以放心吃”并明确标注灰灯未知原因',
      reviewedAt: now,
    }).success).toBe(true);
  });
});

describe('阶段 A：跨端同步、急症交接、灰灯兜底与商业药库契约', () => {
  it('校验加密同步信封、急症交接卡、灰灯兜底与外部药库查询', () => {
    expect(EncryptedSyncEnvelopeSchema.safeParse({
      version: 1,
      algorithm: 'AES-GCM',
      kdf: 'PBKDF2',
      saltBase64: 'c2FsdA==',
      ivBase64: 'aXY=',
      ciphertextBase64: 'Y2lwaGVy',
      exportedAt: now,
      checksumSha256: 'a'.repeat(64),
    }).success).toBe(true);
    expect(EncryptedSyncEnvelopeSchema.safeParse({
      version: 1,
      algorithm: 'AES-GCM',
      kdf: 'PBKDF2',
      saltBase64: 'c2FsdA==',
      ivBase64: 'aXY=',
      ciphertextBase64: 'Y2lwaGVy',
      exportedAt: now,
      checksumSha256: 'not-a-sha256',
    }).success).toBe(false);

    expect(EmergencyHandoverCardSchema.safeParse({
      generatedAt: now,
      profileDisplayName: '爸爸',
      reason: 'ACUTE_SYMPTOMS',
      triggerSummary: '服药后呼吸困难',
      activeMedications: ['华法林 3mg/日'],
      allergiesSummary: '青霉素',
      chronicConditionsSummary: '房颤',
      emergencyContacts: [{ name: '女儿', phone: '13800000000' }],
      plainTextForWeChat: '【紧急用药交接卡】请立即拨打 120',
    }).success).toBe(true);

    expect(UncertaintyFallbackGuidanceSchema.safeParse({
      safestFallbackAction: '暂不叠加服用',
      reasons: ['成分未收录'],
      pharmacistQuestions: ['问题1', '问题2', '问题3'],
    }).success).toBe(true);
    expect(UncertaintyFallbackGuidanceSchema.safeParse({
      safestFallbackAction: '暂不叠加服用',
      reasons: ['成分未收录'],
      pharmacistQuestions: ['问题1', '问题2'],
    }).success).toBe(false);

    expect(ExternalDrugQuerySchema.safeParse({ query: '感冒灵', region: 'CN', authorized: true }).success).toBe(true);
    expect(ExternalDrugQuerySchema.safeParse({ query: '感冒灵', authorized: false }).success).toBe(false);
    expect(ExternalDrugRecordSchema.safeParse({
      providerId: 'vendor-demo',
      sourceRecordId: 'cn-001',
      productName: '示例感冒灵',
      chineseGenericName: '复方示例',
      ingredients: [{ labelName: '对乙酰氨基酚', inn: 'acetaminophen', rxcui: null, dosePerIntake: { amount: 200, unit: 'mg' }, provenance: 'COMMERCIAL_DB' }],
      retrievedAt: now,
    }).success).toBe(true);
  });
});
