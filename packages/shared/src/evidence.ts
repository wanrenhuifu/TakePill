import { z } from 'zod';
import { NonBlankTextSchema, TimestampSchema } from './identity';

export const EvidenceIdSchema = z.string().regex(/^E[1-9]\d*$/);
export type EvidenceId = z.infer<typeof EvidenceIdSchema>;

export const FAERS_LIMITATION = '来自自愿上报频次统计，不代表必然因果';

const baseEvidenceFields = {
  title: NonBlankTextSchema,
  excerpt: NonBlankTextSchema,
  sourceReference: NonBlankTextSchema,
  url: z.url({ protocol: /^https?$/ }).optional(),
  retrievedAt: TimestampSchema.optional(),
};

const evidenceFields = {
  id: EvidenceIdSchema,
  ...baseEvidenceFields,
};

const nonFaersSources = z.enum([
  'DDINTER', 'IDISK', 'SUPP_AI', 'LACTMED', 'OPENFDA_LABEL', 'OPENFDA_ENFORCEMENT',
  'DAILYMED', 'RXNORM', 'MEDLINEPLUS', 'NIH_DSLD', 'EXTERNAL_MCP', 'LOCAL_RULE',
]);

export const EvidenceItemSchema = z.discriminatedUnion('source', [
  z.strictObject({ ...evidenceFields, source: nonFaersSources }),
  z.strictObject({ ...evidenceFields, source: z.literal('OPENFDA_FAERS'), limitation: z.literal(FAERS_LIMITATION) }),
]);
export type EvidenceItem = z.infer<typeof EvidenceItemSchema>;

export const EvidenceDraftItemSchema = z.discriminatedUnion('source', [
  z.strictObject({ ...baseEvidenceFields, source: nonFaersSources }),
  z.strictObject({ ...baseEvidenceFields, source: z.literal('OPENFDA_FAERS'), limitation: z.literal(FAERS_LIMITATION) }),
]);
export type EvidenceDraftItem = z.infer<typeof EvidenceDraftItemSchema>;

export const EvidencePackSchema = z.strictObject({
  items: z.array(EvidenceItemSchema),
}).superRefine(({ items }, ctx) => {
  const seen = new Set<string>();
  for (const [index, item] of items.entries()) {
    if (seen.has(item.id)) ctx.addIssue({ code: 'custom', path: ['items', index, 'id'], message: '证据编号不得重复' });
    seen.add(item.id);
  }
});
export type EvidencePack = z.infer<typeof EvidencePackSchema>;

export const ExternalEvidenceSourceSchema = z.enum([
  'RXNORM', 'OPENFDA_LABEL', 'OPENFDA_ENFORCEMENT', 'OPENFDA_FAERS',
  'DAILYMED', 'NIH_DSLD', 'MEDLINEPLUS', 'LACTMED', 'EXTERNAL_MCP',
]);
export type ExternalEvidenceSource = z.infer<typeof ExternalEvidenceSourceSchema>;

/** External evidence adapters accept only minimal drug/ingredient query fields and explicit consent. */
export const SourceEvidenceRequestSchema = z.strictObject({
  ingredient: NonBlankTextSchema.max(200),
  rxcui: z.string().regex(/^[1-9]\d*$/).optional(),
  sources: z.array(ExternalEvidenceSourceSchema).min(1).optional(),
  includeLactation: z.boolean().default(false),
  authorized: z.literal(true),
});
export type SourceEvidenceRequest = z.infer<typeof SourceEvidenceRequestSchema>;

export const SourceQueryStatusSchema = z.strictObject({
  source: ExternalEvidenceSourceSchema,
  status: z.enum(['OK', 'NO_MATCH', 'UNAVAILABLE', 'FAILED', 'SKIPPED']),
  detail: NonBlankTextSchema.optional(),
});
export type SourceQueryStatus = z.infer<typeof SourceQueryStatusSchema>;

export const SourceEvidenceResultSchema = z.strictObject({
  query: NonBlankTextSchema,
  evidence: z.array(EvidenceDraftItemSchema),
  sourceStatuses: z.array(SourceQueryStatusSchema),
  warnings: z.array(NonBlankTextSchema),
});
export type SourceEvidenceResult = z.infer<typeof SourceEvidenceResultSchema>;

export interface SourceEvidenceAdapter {
  query(request: SourceEvidenceRequest, options?: { readonly signal?: AbortSignal }): Promise<SourceEvidenceResult>;
}
