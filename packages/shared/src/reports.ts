import { z } from 'zod';
import { EvidenceIdSchema, EvidencePackSchema } from './evidence';
import { EntityIdSchema, FamilyProfileSchema, NonBlankTextSchema, RiskLevelSchema, TimestampSchema } from './identity';
import { CabinetItemSchema, ConfirmedMedicationSchema, DoseSchema } from './medication';
import { AiSupplementaryFindingSchema, computeEffectiveRiskLevel, TrustPolicySchema } from './trust';

const EvidenceRefsSchema = z.array(EvidenceIdSchema);
export const RiskAssessmentSchema = z.discriminatedUnion('level', [
  z.strictObject({ level: z.enum(['HIGH', 'MODERATE']), reason: NonBlankTextSchema, evidenceIds: EvidenceRefsSchema.min(1) }),
  z.strictObject({ level: z.literal('LOW_SAFE'), basis: z.literal('EXPLICIT_NO_CONFLICT_AND_WITHIN_LIMIT'), reason: NonBlankTextSchema, evidenceIds: EvidenceRefsSchema.min(1) }),
  z.strictObject({ level: z.literal('UNKNOWN'), basis: z.enum(['UNMAPPED_INGREDIENT', 'INSUFFICIENT_EVIDENCE', 'INCOMPLETE_INPUT']), reason: NonBlankTextSchema, evidenceIds: EvidenceRefsSchema }),
]);
export type RiskAssessment = z.infer<typeof RiskAssessmentSchema>;

const FindingSchema = z.strictObject({
  id: EntityIdSchema,
  kind: z.enum(['DRUG_DRUG', 'DRUG_SUPPLEMENT', 'DRUG_FOOD', 'DRUG_CONDITION', 'DUPLICATE_THERAPY', 'DUPLICATE_INGREDIENT', 'ALLERGY', 'PREGNANCY', 'BREASTFEEDING', 'RECALL', 'COVERAGE_GAP']),
  // IDs are report-local and can refer to a candidate outside the saved cabinet.
  itemIds: z.array(EntityIdSchema).min(1),
  subject: NonBlankTextSchema,
  assessment: RiskAssessmentSchema,
  spacing: z.strictObject({
    evidenceId: EvidenceIdSchema,
    minimumGapHours: z.number().positive(),
    morningNote: NonBlankTextSchema,
    otherMedicationNote: NonBlankTextSchema,
  }).optional(),
}).refine(({ assessment, spacing }) => !spacing || (assessment.level === 'MODERATE' && assessment.evidenceIds.includes(spacing.evidenceId)), {
  path: ['spacing'], message: '错峰规则须关联黄灯发现中的证据',
});

const DailyDoseBase = {
  ingredient: NonBlankTextSchema,
  contributions: z.array(z.strictObject({ itemId: EntityIdSchema, dailyDose: DoseSchema.nullable() })).min(1),
};
const DailyDoseSummarySchema = z.discriminatedUnion('status', [
  z.strictObject({ ...DailyDoseBase, status: z.literal('ABOVE_LIMIT'), total: DoseSchema, limit: DoseSchema, evidenceIds: EvidenceRefsSchema.min(1) }),
  z.strictObject({ ...DailyDoseBase, status: z.literal('WITHIN_LIMIT'), total: DoseSchema, limit: DoseSchema, evidenceIds: EvidenceRefsSchema.min(1) }),
  z.strictObject({ ...DailyDoseBase, status: z.literal('UNKNOWN'), total: DoseSchema.nullable(), limit: DoseSchema.nullable(), reason: NonBlankTextSchema, evidenceIds: EvidenceRefsSchema }),
]);
export type DailyDoseSummary = z.infer<typeof DailyDoseSummarySchema>;

export const ReportVersionsSchema = z.strictObject({
  ruleVersion: NonBlankTextSchema,
  databaseVersion: NonBlankTextSchema,
  databaseBuiltAt: TimestampSchema.optional(),
});
export type ReportVersions = z.infer<typeof ReportVersionsSchema>;

export const ConflictReportSchema = z.strictObject({
  profileId: EntityIdSchema,
  calculatedAt: TimestampSchema,
  overallRisk: RiskLevelSchema,
  findings: z.array(FindingSchema),
  dailyDoses: z.array(DailyDoseSummarySchema),
  versions: ReportVersionsSchema.optional(),
}).superRefine(({ overallRisk, findings, dailyDoses }, ctx) => {
  const levels = findings.map(({ assessment }) => assessment.level);
  const contradictsFindings =
    ((levels.includes('HIGH') || dailyDoses.some(({ status }) => status === 'ABOVE_LIMIT')) && overallRisk !== 'HIGH') ||
    (levels.includes('MODERATE') && overallRisk !== 'MODERATE' && overallRisk !== 'HIGH');
  const unsupportedGreen = overallRisk === 'LOW_SAFE' &&
    (levels.length === 0 || levels.some((level) => level !== 'LOW_SAFE') || dailyDoses.some(({ status }) => status !== 'WITHIN_LIMIT'));
  if (contradictsFindings || unsupportedGreen) {
    ctx.addIssue({ code: 'custom', path: ['overallRisk'], message: '总体风险不得掩盖高危项或把未核实的结果标为安全' });
  }
});
export type ConflictReport = z.infer<typeof ConflictReportSchema>;

const analysisFields = {
  report: ConflictReportSchema,
  evidence: EvidencePackSchema,
  aiSupplementaryFindings: z.array(AiSupplementaryFindingSchema).optional(),
  effectiveOverallRisk: RiskLevelSchema.optional(),
};

// Reused by all report envelopes, including the state passed to the explanation node.
export const AnalysisResultSchema = z.strictObject(analysisFields).superRefine(({ report, evidence, aiSupplementaryFindings, effectiveOverallRisk }, ctx) => {
  const ids = new Set(evidence.items.map(({ id }) => id));
  for (const [field, rows] of [
    ['findings', report.findings.map(({ assessment }) => assessment.evidenceIds)],
    ['dailyDoses', report.dailyDoses.map(({ evidenceIds }) => evidenceIds)],
  ] as const) {
    for (const [rowIndex, refs] of rows.entries()) {
      for (const [refIndex, ref] of refs.entries()) {
        if (!ids.has(ref)) {
          const path = field === 'findings' ? [field, rowIndex, 'assessment'] : [field, rowIndex];
          ctx.addIssue({ code: 'custom', path: ['report', ...path, 'evidenceIds', refIndex], message: '引用的证据编号不在证据包中' });
        }
      }
    }
  }
  if (aiSupplementaryFindings !== undefined || effectiveOverallRisk !== undefined) {
    const expected = computeEffectiveRiskLevel(report.overallRisk, aiSupplementaryFindings);
    if (effectiveOverallRisk !== undefined && effectiveOverallRisk !== expected) {
      ctx.addIssue({
        code: 'custom',
        path: ['effectiveOverallRisk'],
        message: '合并后的有效风险等级必须等于引擎保底风险与 AI 补充风险的最高级，禁止降级',
      });
    }
    if ((aiSupplementaryFindings?.length ?? 0) > 0 && effectiveOverallRisk === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['effectiveOverallRisk'],
        message: '包含 AI 补充发现时必须提供 effectiveOverallRisk',
      });
    }
  }
});
export type AnalysisResult = z.infer<typeof AnalysisResultSchema>;

const RiskMatrixCellSchema = z.strictObject({
  itemIds: z.tuple([EntityIdSchema, EntityIdSchema]),
  assessment: RiskAssessmentSchema,
}).refine(({ itemIds }) => itemIds[0] !== itemIds[1], { path: ['itemIds'], message: '矩阵配对需要两种不同条目' });

export const CabinetAuditReportSchema = AnalysisResultSchema.safeExtend({
  itemIds: z.array(EntityIdSchema),
  riskMatrix: z.array(RiskMatrixCellSchema),
}).superRefine(({ itemIds, riskMatrix, report, evidence }, ctx) => {
  const cabinetIds = new Set(itemIds);
  const evidenceIds = new Set(evidence.items.map(({ id }) => id));
  const seenPairs = new Set<string>();
  if (riskMatrix.length !== itemIds.length * (itemIds.length - 1) / 2) {
    ctx.addIssue({ code: 'custom', path: ['riskMatrix'], message: '药箱矩阵必须覆盖每一对在用条目' });
  }
  if (cabinetIds.size !== itemIds.length) ctx.addIssue({ code: 'custom', path: ['itemIds'], message: '药箱条目编号不得重复' });
  for (const [index, cell] of riskMatrix.entries()) {
    const pairKey = JSON.stringify([...cell.itemIds].sort());
    if (seenPairs.has(pairKey) || cell.itemIds.some((id) => !cabinetIds.has(id))) {
      ctx.addIssue({ code: 'custom', path: ['riskMatrix', index, 'itemIds'], message: '矩阵配对必须唯一且引用同一药箱内的条目' });
    }
    seenPairs.add(pairKey);
    for (const [refIndex, ref] of cell.assessment.evidenceIds.entries()) {
      if (!evidenceIds.has(ref)) ctx.addIssue({ code: 'custom', path: ['riskMatrix', index, 'assessment', 'evidenceIds', refIndex], message: '矩阵引用的证据编号不在证据包中' });
    }
    if (report.overallRisk === 'LOW_SAFE' && cell.assessment.level !== 'LOW_SAFE' ||
        report.overallRisk !== 'HIGH' && cell.assessment.level === 'HIGH' ||
        (report.overallRisk === 'LOW_SAFE' || report.overallRisk === 'UNKNOWN') && cell.assessment.level === 'MODERATE') {
      ctx.addIssue({ code: 'custom', path: ['report', 'overallRisk'], message: '总体风险不得低估矩阵中的风险' });
    }
  }
});
export type CabinetAuditReport = z.infer<typeof CabinetAuditReportSchema>;

export const CabinetAuditRequestSchema = z.strictObject({
  profileId: EntityIdSchema,
  profile: FamilyProfileSchema.optional(),
  cabinet: z.array(CabinetItemSchema),
  calculatedAt: TimestampSchema.optional(),
  trustPolicy: TrustPolicySchema.optional(),
}).superRefine(({ profileId, profile, cabinet }, ctx) => {
  if (profile && profile.id !== profileId) {
    ctx.addIssue({ code: 'custom', path: ['profile', 'id'], message: '成员档案必须与当前成员一致' });
  }
  const seenIds = new Set<string>();
  for (const [index, item] of cabinet.entries()) {
    if (item.profileId !== profileId) {
      ctx.addIssue({ code: 'custom', path: ['cabinet', index, 'profileId'], message: '药箱条目必须属于当前成员' });
    }
    if (seenIds.has(item.id)) {
      ctx.addIssue({ code: 'custom', path: ['cabinet', index, 'id'], message: '药箱条目编号不能重复' });
    }
    seenIds.add(item.id);
  }
});
export type CabinetAuditRequest = z.infer<typeof CabinetAuditRequestSchema>;

export const CabinetAuditResultSchema = CabinetAuditReportSchema.safeExtend({
  warnings: z.array(NonBlankTextSchema),
  versions: ReportVersionsSchema,
});
export type CabinetAuditResult = z.infer<typeof CabinetAuditResultSchema>;

export const QuickCheckRequestSchema = z.strictObject({
  profileId: EntityIdSchema,
  source: z.enum(['MANUAL', 'IMAGE']),
  candidateId: EntityIdSchema.optional(),
  profile: FamilyProfileSchema.optional(),
  calculatedAt: TimestampSchema.optional(),
  trustPolicy: TrustPolicySchema.optional(),
}).superRefine(({ profileId, profile }, ctx) => {
  if (profile && profile.id !== profileId) {
    ctx.addIssue({ code: 'custom', path: ['profile', 'id'], message: '成员档案必须与买前检查成员一致' });
  }
});
export type QuickCheckRequest = z.infer<typeof QuickCheckRequestSchema>;

export const QuickCheckResultSchema = AnalysisResultSchema.safeExtend({
  candidateId: EntityIdSchema,
  candidate: ConfirmedMedicationSchema,
  warnings: z.array(NonBlankTextSchema).default([]),
});
export type QuickCheckResult = z.infer<typeof QuickCheckResultSchema>;

export const SpacingRecommendationSchema = z.strictObject({
  findingId: EntityIdSchema,
  evidenceId: EvidenceIdSchema,
  subject: NonBlankTextSchema,
  itemIds: z.array(EntityIdSchema).min(1),
  minimumGapHours: z.number().positive(),
  morningNote: NonBlankTextSchema,
  otherMedicationNote: NonBlankTextSchema,
});
export type SpacingRecommendation = z.infer<typeof SpacingRecommendationSchema>;

export const HandoffShareFieldsSchema = z.strictObject({
  includeAgeGroup: z.boolean().default(true),
  includeSex: z.boolean().default(true),
  includePregnancy: z.boolean().default(true),
  includeBreastfeeding: z.boolean().default(true),
  includeAllergies: z.boolean().default(true),
  includeOrganFunction: z.boolean().default(true),
  includeChronicConditions: z.boolean().default(true),
  includeMedications: z.boolean().default(true),
  includeUnknownGaps: z.boolean().default(true),
  includeWarnings: z.boolean().default(true),
});
export type HandoffShareFields = z.infer<typeof HandoffShareFieldsSchema>;

export const HandoffCardInputSchema = z.strictObject({
  profile: FamilyProfileSchema,
  cabinet: z.array(CabinetItemSchema),
  analysis: AnalysisResultSchema.nullable(),
  warnings: z.array(NonBlankTextSchema).default([]),
  shareFields: HandoffShareFieldsSchema.optional(),
  generatedAt: TimestampSchema.optional(),
}).superRefine(({ profile, cabinet, analysis }, ctx) => {
  for (const [index, item] of cabinet.entries()) {
    if (item.profileId !== profile.id) {
      ctx.addIssue({ code: 'custom', path: ['cabinet', index, 'profileId'], message: '药箱条目必须属于当前成员' });
    }
  }
  if (analysis && analysis.report.profileId !== profile.id) {
    ctx.addIssue({ code: 'custom', path: ['analysis', 'report', 'profileId'], message: '分析结果必须属于当前成员' });
  }
});
export type HandoffCardInput = z.infer<typeof HandoffCardInputSchema>;

export const HandoffRiskFindingSchema = z.strictObject({
  id: EntityIdSchema,
  level: RiskLevelSchema,
  subject: NonBlankTextSchema,
  reason: NonBlankTextSchema,
  evidenceLines: z.array(NonBlankTextSchema),
});
export type HandoffRiskFinding = z.infer<typeof HandoffRiskFindingSchema>;

export const HandoffCardSnapshotSchema = z.strictObject({
  title: NonBlankTextSchema,
  generatedAt: TimestampSchema,
  calculatedAt: TimestampSchema.nullable(),
  versions: ReportVersionsSchema.nullable(),
  overallRisk: RiskLevelSchema.nullable(),
  profileFields: z.array(z.strictObject({ label: NonBlankTextSchema, value: NonBlankTextSchema })),
  medications: z.array(z.strictObject({
    id: EntityIdSchema,
    name: NonBlankTextSchema,
    frequency: NonBlankTextSchema,
    ingredients: z.array(NonBlankTextSchema).min(1),
  })),
  medicationsOmitted: z.boolean(),
  risks: z.array(HandoffRiskFindingSchema),
  unknownGaps: z.array(HandoffRiskFindingSchema),
  warnings: z.array(NonBlankTextSchema),
  excludedFields: z.array(NonBlankTextSchema),
  disclaimers: z.array(NonBlankTextSchema).min(1),
});
export type HandoffCardSnapshot = z.infer<typeof HandoffCardSnapshotSchema>;
