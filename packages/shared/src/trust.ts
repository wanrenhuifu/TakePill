import { z } from 'zod';
import { EntityIdSchema, NonBlankTextSchema, RiskLevelSchema, TimestampSchema, type RiskLevel } from './identity';
import { IngredientProvenanceSchema } from './medication';

export const AI_UNVERIFIED_LABEL = 'AI 判断，未经数据库核实' as const;

export const ModelEvalStatusSchema = z.enum(['VERIFIED', 'UNVERIFIED', 'FAILED']);
export type ModelEvalStatus = z.infer<typeof ModelEvalStatusSchema>;

export const SupervisorTriggerReasonSchema = z.enum([
  'HIGH_RISK',
  'UNKNOWN_RISK',
  'DOSE_ISSUE',
  'SUSPECTED_EMERGENCY',
  'STOP_OR_CHANGE_MED',
]);
export type SupervisorTriggerReason = z.infer<typeof SupervisorTriggerReasonSchema>;

export const TrustPolicySchema = z.strictObject({
  policyVersion: NonBlankTextSchema,
  verifiedProvenances: z.array(IngredientProvenanceSchema).min(1),
  allowGreenFromModelMemory: z.boolean(),
  allowGreenFromUserVerbal: z.boolean(),
  allowLabelMaxDailyDoseFromPhoto: z.boolean(),
  supervisorEnabled: z.boolean(),
  supervisorTriggers: z.array(SupervisorTriggerReasonSchema),
  modelEvalStatus: ModelEvalStatusSchema,
});
export type TrustPolicy = z.infer<typeof TrustPolicySchema>;

export const DEFAULT_TRUST_POLICY: TrustPolicy = {
  policyVersion: '2026.12-trust.1',
  verifiedProvenances: ['PACKAGE_INSERT_PHOTO', 'COMMERCIAL_DB'],
  allowGreenFromModelMemory: false,
  allowGreenFromUserVerbal: false,
  allowLabelMaxDailyDoseFromPhoto: true,
  supervisorEnabled: true,
  supervisorTriggers: [
    'HIGH_RISK',
    'UNKNOWN_RISK',
    'DOSE_ISSUE',
    'SUSPECTED_EMERGENCY',
    'STOP_OR_CHANGE_MED',
  ],
  modelEvalStatus: 'UNVERIFIED',
};

export const AiSupplementaryLevelSchema = z.enum(['HIGH', 'MODERATE', 'UNKNOWN']);
export type AiSupplementaryLevel = z.infer<typeof AiSupplementaryLevelSchema>;

export const AiSupplementaryFindingSchema = z.strictObject({
  id: EntityIdSchema,
  level: AiSupplementaryLevelSchema,
  subject: NonBlankTextSchema,
  reason: NonBlankTextSchema,
  label: z.literal(AI_UNVERIFIED_LABEL),
  modelId: NonBlankTextSchema.optional(),
  relatedItemIds: z.array(EntityIdSchema).optional(),
  suggestedAction: NonBlankTextSchema.optional(),
});
export type AiSupplementaryFinding = z.infer<typeof AiSupplementaryFindingSchema>;

export function riskSeverityRank(level: RiskLevel): number {
  switch (level) {
    case 'HIGH':
      return 4;
    case 'MODERATE':
      return 3;
    case 'UNKNOWN':
      return 2;
    case 'LOW_SAFE':
      return 1;
  }
}

/**
 * Asymmetric authority merge: AI supplementary findings may only maintain or
 * escalate the deterministic engine's floor risk level, never downgrade it.
 */
export function computeEffectiveRiskLevel(
  engineRisk: RiskLevel,
  aiFindings?: readonly AiSupplementaryFinding[],
): RiskLevel {
  let effective: RiskLevel = engineRisk;
  for (const finding of aiFindings ?? []) {
    if (riskSeverityRank(finding.level) > riskSeverityRank(effective)) {
      effective = finding.level;
    }
  }
  return effective;
}

export const SupervisorVerdictSchema = z.enum(['PASS', 'APPEND_WARNING', 'REWRITE_REQUIRED']);
export type SupervisorVerdict = z.infer<typeof SupervisorVerdictSchema>;

export const SupervisorReviewRequestSchema = z.strictObject({
  runId: EntityIdSchema,
  userInput: NonBlankTextSchema,
  triggers: z.array(SupervisorTriggerReasonSchema).min(1),
  engineOverallRisk: RiskLevelSchema,
  effectiveOverallRisk: RiskLevelSchema,
  analysisSummary: NonBlankTextSchema,
  draftExplanation: NonBlankTextSchema,
  aiSupplementaryFindings: z.array(AiSupplementaryFindingSchema).optional(),
});
export type SupervisorReviewRequest = z.infer<typeof SupervisorReviewRequestSchema>;

export const SupervisorReviewResultSchema = z.strictObject({
  verdict: SupervisorVerdictSchema,
  reviewerModel: NonBlankTextSchema.optional(),
  issues: z.array(NonBlankTextSchema),
  appendedWarnings: z.array(NonBlankTextSchema),
  supplementaryFindings: z.array(AiSupplementaryFindingSchema).optional(),
  rewriteGuidance: NonBlankTextSchema.optional(),
  reviewedAt: TimestampSchema,
}).superRefine((value, ctx) => {
  if (
    value.verdict === 'APPEND_WARNING'
    && value.appendedWarnings.length === 0
    && !(value.supplementaryFindings?.length)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['appendedWarnings'],
      message: 'APPEND_WARNING 必须提供至少一条补充警告或补充风险发现',
    });
  }
  if (value.verdict === 'REWRITE_REQUIRED' && !value.rewriteGuidance) {
    ctx.addIssue({
      code: 'custom',
      path: ['rewriteGuidance'],
      message: 'REWRITE_REQUIRED 必须提供 rewriteGuidance',
    });
  }
});
export type SupervisorReviewResult = z.infer<typeof SupervisorReviewResultSchema>;

export interface SafetySupervisorAdapter {
  readonly reviewerModelId?: string;
  review(
    request: SupervisorReviewRequest,
    options?: { readonly signal?: AbortSignal },
  ): Promise<SupervisorReviewResult>;
}

export const PersonaModeSchema = z.enum(['companion', 'clinical']);
export type PersonaMode = z.infer<typeof PersonaModeSchema>;

export const SafetyPreferencesSchema = z.strictObject({
  personaMode: PersonaModeSchema,
  supervisorEnabled: z.boolean(),
  allowGreenFromModelMemory: z.boolean(),
});
export type SafetyPreferences = z.infer<typeof SafetyPreferencesSchema>;

export const DEFAULT_SAFETY_PREFERENCES: SafetyPreferences = {
  personaMode: 'companion',
  supervisorEnabled: true,
  allowGreenFromModelMemory: false,
};

export function migrateSafetyPreferences(raw: unknown): SafetyPreferences {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const personaParsed = PersonaModeSchema.safeParse(input.personaMode);
  const supervisorEnabled = typeof input.supervisorEnabled === 'boolean'
    ? input.supervisorEnabled
    : DEFAULT_SAFETY_PREFERENCES.supervisorEnabled;
  const allowGreenFromModelMemory = typeof input.allowGreenFromModelMemory === 'boolean'
    ? input.allowGreenFromModelMemory
    : DEFAULT_SAFETY_PREFERENCES.allowGreenFromModelMemory;
  return {
    personaMode: personaParsed.success ? personaParsed.data : DEFAULT_SAFETY_PREFERENCES.personaMode,
    supervisorEnabled,
    allowGreenFromModelMemory,
  };
}
