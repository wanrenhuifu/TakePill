import { z } from 'zod';
import {
  ActionProposalBatchSchema,
  ActionProposalSchema,
  AnalysisResultSchema,
  CabinetItemSchema,
  EntityIdSchema,
  EvidenceIdSchema,
  EvidencePackSchema,
  ExternalEvidenceSourceSchema,
  NonBlankTextSchema,
  RiskLevelSchema,
  SourceQueryStatusSchema,
} from '@takepill/shared';

export const OrchestrationToolNameSchema = z.enum([
  'list_family_members',
  'get_member_cabinet',
  'lookup_drug_info',
  'lookup_external_evidence',
  'run_safety_check',
  'propose_actions',
  'suggest_handoff',
]);
export type OrchestrationToolName = z.infer<typeof OrchestrationToolNameSchema>;

export const ListFamilyMembersInputSchema = z.strictObject({});
export const GetMemberCabinetInputSchema = z.strictObject({ profileId: EntityIdSchema });
export const LookupDrugInfoInputSchema = z.strictObject({ name: NonBlankTextSchema });
export const LookupExternalEvidenceInputSchema = z.strictObject({
  ingredient: NonBlankTextSchema.max(200),
  rxcui: z.string().regex(/^[1-9]\d*$/).optional(),
  sources: z.array(ExternalEvidenceSourceSchema).min(1).optional(),
});
export const RunSafetyCheckInputSchema = z.strictObject({
  profileId: EntityIdSchema,
  candidateId: EntityIdSchema,
});
export const ProposeActionsInputSchema = z.strictObject({
  batch: ActionProposalBatchSchema,
  requiresSafetyCheck: z.boolean().default(false),
  candidateId: EntityIdSchema.optional(),
});
export const SuggestHandoffInputSchema = z.strictObject({
  reason: NonBlankTextSchema.max(200),
  suggestedQuestions: z.array(NonBlankTextSchema.max(160)).max(3).default([]),
  mode: z.enum(['clinic', 'emergency']).default('clinic'),
});
export const HandoffSuggestionSchema = z.strictObject({
  reason: NonBlankTextSchema.max(200),
  suggestedQuestions: z.array(NonBlankTextSchema.max(160)).max(3),
  mode: z.enum(['clinic', 'emergency']),
});
export type HandoffSuggestion = z.infer<typeof HandoffSuggestionSchema>;

export const ToolCallSchema = z.strictObject({
  id: EntityIdSchema,
  // Keep the wire field open so the bounded runner can return an explicit
  // UNKNOWN_TOOL result instead of treating a provider mistake as success.
  name: NonBlankTextSchema,
  args: z.unknown(),
});
export type ToolCall = z.infer<typeof ToolCallSchema>;

export const ToolModelResponseSchema = z.strictObject({
  assistantText: NonBlankTextSchema.optional(),
  toolCalls: z.array(ToolCallSchema).max(8).default([]),
});
export type ToolModelResponse = z.infer<typeof ToolModelResponseSchema>;

export const ToolModelRequestSchema = z.strictObject({
  input: NonBlankTextSchema,
  step: z.int().min(1).max(4),
  toolResults: z.array(z.unknown()),
  availableCandidateIds: z.array(EntityIdSchema).optional(),
  repair: NonBlankTextSchema.optional(),
});
export type ToolModelRequest = z.infer<typeof ToolModelRequestSchema>;

export const FamilyMemberListOutputSchema = z.array(z.strictObject({ id: EntityIdSchema }));
export const MemberCabinetOutputSchema = z.array(z.strictObject({ id: EntityIdSchema, ingredients: CabinetItemSchema.shape.ingredients, frequency: CabinetItemSchema.shape.frequency }));

export const DrugLookupOutputSchema = z.strictObject({
  query: NonBlankTextSchema,
  status: z.enum(['KNOWN', 'UNKNOWN']),
  matches: z.array(z.strictObject({
    id: z.number().int(),
    source: NonBlankTextSchema,
    sourceId: NonBlankTextSchema,
    name: NonBlankTextSchema,
    normalizedName: NonBlankTextSchema,
  })),
});
export type DrugLookupOutput = z.infer<typeof DrugLookupOutputSchema>;

export const SafetyCheckOutputSchema = z.strictObject({
  candidateId: EntityIdSchema,
  risk: RiskLevelSchema,
});
export type SafetyCheckOutput = z.infer<typeof SafetyCheckOutputSchema>;

export const LookupExternalEvidenceOutputSchema = z.strictObject({
  query: NonBlankTextSchema,
  evidenceIds: z.array(EvidenceIdSchema),
  sourceStatuses: z.array(SourceQueryStatusSchema),
  warnings: z.array(NonBlankTextSchema),
});
export type LookupExternalEvidenceOutput = z.infer<typeof LookupExternalEvidenceOutputSchema>;

export const ToolErrorSchema = z.strictObject({
  code: z.enum(['UNKNOWN_TOOL', 'INVALID_ARGUMENTS', 'TOOL_FAILED', 'WRITE_BLOCKED', 'UNSUPPORTED']),
  message: NonBlankTextSchema,
});
export type ToolError = z.infer<typeof ToolErrorSchema>;

export const ToolResultSchema = z.strictObject({
  callId: EntityIdSchema,
  name: NonBlankTextSchema,
  ok: z.boolean(),
  output: z.unknown().optional(),
  error: ToolErrorSchema.optional(),
}).superRefine((value, ctx) => {
  if (value.ok && value.output === undefined) ctx.addIssue({ code: 'custom', path: ['output'], message: '成功工具结果必须包含 output' });
  if (!value.ok && value.error === undefined) ctx.addIssue({ code: 'custom', path: ['error'], message: '失败工具结果必须包含 error' });
});
export type ToolResult = z.infer<typeof ToolResultSchema>;

export const ToolTraceEntrySchema = z.strictObject({
  step: z.int().min(1).max(4),
  callId: EntityIdSchema,
  name: NonBlankTextSchema,
  status: z.enum(['SUCCEEDED', 'FAILED']),
  errorCode: z.enum(['UNKNOWN_TOOL', 'INVALID_ARGUMENTS', 'TOOL_FAILED', 'WRITE_BLOCKED', 'UNSUPPORTED']).optional(),
});
export type ToolTraceEntry = z.infer<typeof ToolTraceEntrySchema>;

export const QueuedActionSchema = z.strictObject({
  status: z.literal('QUEUED_FOR_USER_CONFIRMATION'),
  actionId: EntityIdSchema,
  action: ActionProposalSchema,
});
export type QueuedAction = z.infer<typeof QueuedActionSchema>;

export const DeterministicCheckResultSchema = z.strictObject({
  candidateId: EntityIdSchema,
  risk: RiskLevelSchema,
  analysis: AnalysisResultSchema,
  warnings: z.array(NonBlankTextSchema),
});
export type DeterministicCheckResult = z.infer<typeof DeterministicCheckResultSchema>;

export const BoundedOrchestrationResultSchema = z.strictObject({
  status: z.enum(['COMPLETE', 'BLOCKED', 'DEGRADED', 'MAX_STEPS']),
  assistantText: z.string(),
  deterministicCheckResults: z.array(DeterministicCheckResultSchema),
  evidencePack: EvidencePackSchema.optional(),
  proposedActions: z.array(QueuedActionSchema),
  handoffSuggestion: HandoffSuggestionSchema.optional(),
  toolTrace: z.array(ToolTraceEntrySchema),
  warnings: z.array(NonBlankTextSchema),
  degraded: z.boolean(),
});
export type BoundedOrchestrationResult = z.infer<typeof BoundedOrchestrationResultSchema>;
