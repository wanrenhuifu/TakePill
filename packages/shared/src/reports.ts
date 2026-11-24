import { z } from 'zod';
import { EvidenceIdSchema, EvidencePackSchema } from './evidence';
import { EntityIdSchema, NonBlankTextSchema, RiskLevelSchema, TimestampSchema } from './identity';
import { ConfirmedMedicationSchema, DoseSchema } from './medication';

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

export const ConflictReportSchema = z.strictObject({
  profileId: EntityIdSchema,
  calculatedAt: TimestampSchema,
  overallRisk: RiskLevelSchema,
  findings: z.array(FindingSchema),
  dailyDoses: z.array(DailyDoseSummarySchema),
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

const analysisFields = { report: ConflictReportSchema, evidence: EvidencePackSchema };

// Reused by all report envelopes, including the state passed to the explanation node.
export const AnalysisResultSchema = z.strictObject(analysisFields).superRefine(({ report, evidence }, ctx) => {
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

export const QuickCheckResultSchema = AnalysisResultSchema.safeExtend({
  candidateId: EntityIdSchema,
  candidate: ConfirmedMedicationSchema,
});
export type QuickCheckResult = z.infer<typeof QuickCheckResultSchema>;
