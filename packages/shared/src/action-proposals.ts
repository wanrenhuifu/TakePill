import { z } from 'zod';
import { FamilyProfileSchema } from './identity';
import { DateOnlySchema, DoseSchema, ExtractionDraftSchema } from './medication';

const id = z.string().trim().regex(/^[\w-]{1,80}$/);
const text = z.string().trim().min(1).max(500);
const actionFields = { actionId: id, selected: z.boolean().default(true) };
export const ProposalMemberSchema = z.discriminatedUnion('scope', [
  z.strictObject({ scope: z.literal('current') }),
  z.strictObject({ scope: z.literal('created'), actionId: id }),
]);
const profile = FamilyProfileSchema.omit({ id: true });
const target = z.strictObject({ itemId: id.optional(), name: text.optional() }).refine(value => Boolean(value.itemId || value.name), '请指定药箱条目');
export const CalendarDateSchema = z.iso.date();
export const CalendarTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const CalendarScheduleSchema = z.strictObject({
  medication: text, doseNote: text, startDate: CalendarDateSchema,
  times: z.array(CalendarTimeSchema).min(1).max(12).refine(times => new Set(times).size === times.length, '提醒时间不能重复'),
  days: z.int().min(1).max(3660).nullable(), notes: text.nullable(),
});
export type CalendarSchedule = z.infer<typeof CalendarScheduleSchema>;

export const ActionProposalSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...actionFields, type: z.literal('upsert_profile'), mode: z.enum(['create', 'update']), profile: profile.partial() }),
  z.strictObject({ ...actionFields, type: z.literal('add_cabinet_item'), member: ProposalMemberSchema, medication: ExtractionDraftSchema, source: z.enum(['MANUAL', 'IMAGE', 'UNKNOWN']).optional(),
    specification: text.optional(), route: text.optional(), confidence: z.number().min(0).max(1).optional(), expiryDate: DateOnlySchema.nullable().optional(), usageNote: text.nullable() }),
  z.strictObject({ ...actionFields, type: z.literal('update_cabinet_item'), member: ProposalMemberSchema, target, dose: DoseSchema.nullable().optional(), dosesPerDay: z.number().positive().nullable().optional(), expiryDate: DateOnlySchema.nullable().optional(), ingredient: text.optional() }).refine(value => value.dose !== undefined || value.dosesPerDay !== undefined || value.expiryDate !== undefined, '请给出要修改的剂量、频次或有效期'),
  z.strictObject({ ...actionFields, type: z.literal('remove_cabinet_item'), member: ProposalMemberSchema, target }),
  z.strictObject({ ...actionFields, type: z.literal('export_ics_schedule'), member: ProposalMemberSchema, schedule: CalendarScheduleSchema.partial() }),
]);
export type ActionProposal = z.infer<typeof ActionProposalSchema>;
export type ProposalMember = z.infer<typeof ProposalMemberSchema>;
export const ActionProposalBatchSchema = z.strictObject({
  batchId: id, summary: text, actions: z.array(ActionProposalSchema).min(1).max(12), warnings: z.array(text).max(12), checkRisks: z.boolean().default(false),
}).superRefine(({ actions }, ctx) => {
  const ids = new Set<string>();
  for (const [index, action] of actions.entries()) {
    if (ids.has(action.actionId)) ctx.addIssue({ code: 'custom', path: ['actions', index, 'actionId'], message: '动作编号不能重复' });
    ids.add(action.actionId);
    if ('member' in action && action.member.scope === 'created') {
      const actionId = action.member.actionId;
      if (!actions.some(item => item.type === 'upsert_profile' && item.mode === 'create' && item.actionId === actionId)) ctx.addIssue({ code: 'custom', path: ['actions', index, 'member'], message: '找不到依赖的建档动作' });
    }
  }
});
export type ActionProposalBatch = z.infer<typeof ActionProposalBatchSchema>;
