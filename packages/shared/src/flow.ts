import { z } from 'zod';
import { MediaSourceSchema, MedicationImageSchema } from './adapters';
import { EvidenceIdSchema } from './evidence';
import { EntityIdSchema, FamilyProfileSchema, NonBlankTextSchema } from './identity';
import { CabinetItemSchema, ConfirmedMedicationSchema, HumanConfirmationCardSchema } from './medication';
import { AnalysisResultSchema } from './reports';
import { SupervisorReviewResultSchema } from './trust';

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
  code: z.enum([
    'EXTERNAL_API_TIMEOUT',
    'EXTERNAL_API_FAILED',
    'VLM_INVALID_JSON',
    'VISION_UNAVAILABLE',
    'MCP_DISCONNECTED',
    'INGREDIENT_UNMAPPED',
    'DATA_COVERAGE_GAP',
    'EXPLANATION_INVALID',
    'UNVERIFIED_INGREDIENT_PROVENANCE',
    'SUPERVISOR_UNAVAILABLE',
    'SUPERVISOR_FAILED',
    'SUPERVISOR_WARNING',
    'SUPERVISOR_REWRITE_REQUIRED',
  ]),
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
    z.strictObject({
      ...stateFields,
      phase: z.literal('POST_VALIDATION'),
      status: z.literal('COMPLETE'),
      analysis: AnalysisResultSchema,
      claims: z.array(ExplanationClaimSchema),
      disclaimers: z.array(NonBlankTextSchema).min(1),
      supervisorReview: SupervisorReviewResultSchema.optional(),
    }),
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

export const FsmTransitionActionSchema = z.enum([
  'preGuardrail',
  'extracting',
  'awaitConfirmation',
  'confirm',
  'askClarification',
  'resumeClarification',
  'checkCommittedCabinet',
  'analyze',
  'enrichEvidence',
  'attachAiFindings',
  'complete',
]);
export type FsmTransitionAction = z.infer<typeof FsmTransitionActionSchema>;

export const FsmTransitionRuleSchema = z.strictObject({
  action: FsmTransitionActionSchema,
  fromPhase: FsmPhaseSchema,
  fromStatus: z.enum(['RUNNING', 'BLOCKED', 'AWAITING_CONFIRMATION', 'AWAITING_CLARIFICATION', 'COMPLETE']),
  toPhase: FsmPhaseSchema,
  toStatus: z.enum(['RUNNING', 'BLOCKED', 'AWAITING_CONFIRMATION', 'AWAITING_CLARIFICATION', 'COMPLETE']).optional(),
});

export const FSM_TRANSITION_RULES = [
  { action: 'preGuardrail', fromPhase: 'PRE_GUARDRAIL', fromStatus: 'RUNNING', toPhase: 'PRE_GUARDRAIL' },
  { action: 'extracting', fromPhase: 'PRE_GUARDRAIL', fromStatus: 'RUNNING', toPhase: 'EXTRACTION_AND_CONFIRMATION', toStatus: 'RUNNING' },
  { action: 'awaitConfirmation', fromPhase: 'PRE_GUARDRAIL', fromStatus: 'RUNNING', toPhase: 'EXTRACTION_AND_CONFIRMATION', toStatus: 'AWAITING_CONFIRMATION' },
  { action: 'awaitConfirmation', fromPhase: 'EXTRACTION_AND_CONFIRMATION', fromStatus: 'RUNNING', toPhase: 'EXTRACTION_AND_CONFIRMATION', toStatus: 'AWAITING_CONFIRMATION' },
  { action: 'confirm', fromPhase: 'EXTRACTION_AND_CONFIRMATION', fromStatus: 'AWAITING_CONFIRMATION', toPhase: 'SLOT_FILLING', toStatus: 'RUNNING' },
  { action: 'askClarification', fromPhase: 'SLOT_FILLING', fromStatus: 'RUNNING', toPhase: 'SLOT_FILLING', toStatus: 'AWAITING_CLARIFICATION' },
  { action: 'resumeClarification', fromPhase: 'SLOT_FILLING', fromStatus: 'AWAITING_CLARIFICATION', toPhase: 'SLOT_FILLING', toStatus: 'RUNNING' },
  { action: 'checkCommittedCabinet', fromPhase: 'PRE_GUARDRAIL', fromStatus: 'RUNNING', toPhase: 'CITED_EXPLANATION', toStatus: 'RUNNING' },
  { action: 'analyze', fromPhase: 'SLOT_FILLING', fromStatus: 'RUNNING', toPhase: 'CITED_EXPLANATION', toStatus: 'RUNNING' },
  { action: 'enrichEvidence', fromPhase: 'CITED_EXPLANATION', fromStatus: 'RUNNING', toPhase: 'CITED_EXPLANATION', toStatus: 'RUNNING' },
  { action: 'attachAiFindings', fromPhase: 'CITED_EXPLANATION', fromStatus: 'RUNNING', toPhase: 'CITED_EXPLANATION', toStatus: 'RUNNING' },
  { action: 'complete', fromPhase: 'CITED_EXPLANATION', fromStatus: 'RUNNING', toPhase: 'POST_VALIDATION', toStatus: 'COMPLETE' },
] as const satisfies readonly z.infer<typeof FsmTransitionRuleSchema>[];

export function assertValidFsmTransition(state: FsmState, action: FsmTransitionAction): void {
  const validAction = FsmTransitionActionSchema.parse(action);
  const allowed = FSM_TRANSITION_RULES.some(
    (rule) => rule.action === validAction && rule.fromPhase === state.phase && rule.fromStatus === state.status,
  );
  if (!allowed) {
    throw new Error(`当前状态 ${state.phase}/${state.status} 不允许执行 ${validAction}`);
  }
}

export const DemoScenarioIdSchema = z.enum([
  'cold-overlap',
  'statin-red-yeast',
  'unknown-herb',
  'stop-medication',
]);
export type DemoScenarioId = z.infer<typeof DemoScenarioIdSchema>;

export const DemoScenarioResultSchema = z.strictObject({
  scenarioId: DemoScenarioIdSchema,
  title: NonBlankTextSchema,
  eyebrow: NonBlankTextSchema,
  syntheticDemo: z.literal(true),
  profile: FamilyProfileSchema,
  cabinet: z.array(CabinetItemSchema),
  input: NonBlankTextSchema,
  replayText: NonBlankTextSchema,
  state: FsmStateSchema,
});
export type DemoScenarioResult = z.infer<typeof DemoScenarioResultSchema>;
