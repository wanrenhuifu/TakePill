import { z } from 'zod';
import { NonBlankTextSchema, TimestampSchema } from './identity';

export const EvidenceIdSchema = z.string().regex(/^E[1-9]\d*$/);
export type EvidenceId = z.infer<typeof EvidenceIdSchema>;

export const FAERS_LIMITATION = '来自自愿上报频次统计，不代表必然因果';

const evidenceFields = {
  id: EvidenceIdSchema,
  title: NonBlankTextSchema,
  excerpt: NonBlankTextSchema,
  sourceReference: NonBlankTextSchema,
  url: z.url({ protocol: /^https?$/ }).optional(),
  retrievedAt: TimestampSchema.optional(),
};

export const EvidenceItemSchema = z.discriminatedUnion('source', [
  z.strictObject({ ...evidenceFields, source: z.enum([
    'DDINTER', 'IDISK', 'SUPP_AI', 'LACTMED', 'OPENFDA_LABEL', 'OPENFDA_ENFORCEMENT',
    'DAILYMED', 'RXNORM', 'MEDLINEPLUS', 'NIH_DSLD', 'EXTERNAL_MCP', 'LOCAL_RULE',
  ]) }),
  z.strictObject({ ...evidenceFields, source: z.literal('OPENFDA_FAERS'), limitation: z.literal(FAERS_LIMITATION) }),
]);
export type EvidenceItem = z.infer<typeof EvidenceItemSchema>;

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
