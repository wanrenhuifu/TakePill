import { z } from 'zod';
import { MediaSourceSchema, MedicationImageSchema } from './adapters';
import { EvidenceIdSchema } from './evidence';
import { EntityIdSchema, NonBlankTextSchema } from './identity';
import { ConfirmedMedicationSchema, HumanConfirmationCardSchema } from './medication';
import { AnalysisResultSchema } from './reports';

const inputFields = { profileId: EntityIdSchema };
export const QuickCheckInputSchema = z.discriminatedUnion('source', [
  z.strictObject({ ...inputFields, source: z.literal('MANUAL'), text: NonBlankTextSchema }),
  z.strictObject({ ...inputFields, source: z.literal('IMAGE'), image: MedicationImageSchema, mediaSource: MediaSourceSchema, text: NonBlankTextSchema.optional() }),
]);
export type QuickCheckInput = z.infer<typeof QuickCheckInputSchema>;

export const FsmPhaseSchema = z.enum([
  'PRE_GUARDRAIL', 'EXTRACTION_AND_CONFIRMATION', 'SLOT_FILLING', 'DETERMINISTIC_ANALYSIS', 'CITED_EXPLANATION', 'POST_VALIDATION',
]);
export type FsmPhase = z.infer<typeof FsmPhaseSchema>;

export const FsmWarningSchema = z.strictObject({
  phase: FsmPhaseSchema,
  code: z.enum(['EXTERNAL_API_TIMEOUT', 'EXTERNAL_API_FAILED', 'VLM_INVALID_JSON', 'VISION_UNAVAILABLE', 'MCP_DISCONNECTED', 'INGREDIENT_UNMAPPED', 'DATA_COVERAGE_GAP', 'EXPLANATION_INVALID']),
  message: NonBlankTextSchema,
  source: NonBlankTextSchema.optional(),
});
export type FsmWarning = z.infer<typeof FsmWarningSchema>;

const stateFields = { runId: EntityIdSchema, profileId: EntityIdSchema, warnings: z.array(FsmWarningSchema) };
const progress = { ...stateFields, status: z.literal('RUNNING') };
const QuestionSchema = z.strictObject({ id: EntityIdSchema, prompt: NonBlankTextSchema, options: z.array(NonBlankTextSchema).min(1) });
const ExplanationClaimSchema = z.strictObject({ text: NonBlankTextSchema, evidenceIds: z.array(EvidenceIdSchema).min(1) });
export const ExplanationSchema = z.strictObject({ claims: z.array(ExplanationClaimSchema), disclaimers: z.array(NonBlankTextSchema) });
export type Explanation = z.infer<typeof ExplanationSchema>;


// Describes observable states only; valid transitions will be implemented in core.
export const FsmStateSchema = z.discriminatedUnion('phase', [
  z.discriminatedUnion('status', [
    z.strictObject({ ...progress, phase: z.literal('PRE_GUARDRAIL') }),
    z.strictObject({
      ...stateFields, phase: z.literal('PRE_GUARDRAIL'), status: z.literal('BLOCKED'), risk: z.literal('HIGH'),
      reason: z.enum(['ACUTE_SYMPTOMS', 'SUSPECTED_OVERDOSE', 'PRESCRIPTION_REQUEST', 'UNSUPERVISED_PRESCRIPTION_CHANGE']),
      guidance: NonBlankTextSchema,
    }),
  ]),
  z.discriminatedUnion('status', [
    z.strictObject({ ...progress, phase: z.literal('EXTRACTION_AND_CONFIRMATION') }),
    z.strictObject({ ...stateFields, phase: z.literal('EXTRACTION_AND_CONFIRMATION'), status: z.literal('AWAITING_CONFIRMATION'), card: HumanConfirmationCardSchema }),
  ]),
  z.discriminatedUnion('status', [
    z.strictObject({ ...progress, phase: z.literal('SLOT_FILLING'), confirmedMedications: z.array(ConfirmedMedicationSchema) }),
    z.strictObject({ ...stateFields, phase: z.literal('SLOT_FILLING'), status: z.literal('AWAITING_CLARIFICATION'), confirmedMedications: z.array(ConfirmedMedicationSchema), questions: z.array(QuestionSchema).min(1).max(2) }),
  ]),
  z.strictObject({ ...progress, phase: z.literal('DETERMINISTIC_ANALYSIS'), confirmedMedications: z.array(ConfirmedMedicationSchema) }),
  z.strictObject({ ...progress, phase: z.literal('CITED_EXPLANATION'), analysis: AnalysisResultSchema }),
  z.discriminatedUnion('status', [
    z.strictObject({ ...progress, phase: z.literal('POST_VALIDATION'), analysis: AnalysisResultSchema }),
    z.strictObject({ ...stateFields, phase: z.literal('POST_VALIDATION'), status: z.literal('COMPLETE'), analysis: AnalysisResultSchema, claims: z.array(ExplanationClaimSchema), disclaimers: z.array(NonBlankTextSchema).min(1) }),
  ]),
]).superRefine((state, ctx) => {
  if ('analysis' in state && state.analysis.report.profileId !== state.profileId) {
    ctx.addIssue({ code: 'custom', path: ['analysis', 'report', 'profileId'], message: '分析结果必须对应当前成员' });
  }
  if (state.phase === 'POST_VALIDATION' && state.status === 'COMPLETE') {
    const ids = new Set(state.analysis.evidence.items.map(({ id }) => id));
    for (const [claimIndex, claim] of state.claims.entries()) {
      for (const [refIndex, ref] of claim.evidenceIds.entries()) {
        if (!ids.has(ref)) ctx.addIssue({ code: 'custom', path: ['claims', claimIndex, 'evidenceIds', refIndex], message: '解释引用的证据编号不在证据包中' });
      }
    }
  }
});
export type FsmState = z.infer<typeof FsmStateSchema>;
