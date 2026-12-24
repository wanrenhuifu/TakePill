import { z } from 'zod';

export const NonBlankTextSchema = z.string().trim().min(1);
export const EntityIdSchema = NonBlankTextSchema;
export const TimestampSchema = z.iso.datetime({ offset: true });
export const RiskLevelSchema = z.enum(['HIGH', 'MODERATE', 'LOW_SAFE', 'UNKNOWN']);
export type RiskLevel = z.infer<typeof RiskLevelSchema>;

const ProfileStatusSchema = z.enum(['YES', 'NO', 'UNKNOWN', 'NOT_APPLICABLE']);
const OrganStatusSchema = z.enum(['NORMAL', 'IMPAIRED', 'UNKNOWN']);
const HistorySchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('UNKNOWN') }),
  z.strictObject({ status: z.literal('NONE_REPORTED') }),
  z.strictObject({ status: z.literal('REPORTED'), entries: z.array(NonBlankTextSchema).min(1) }),
]);

export const EmergencyContactSchema = z.strictObject({
  name: NonBlankTextSchema.max(80),
  relation: NonBlankTextSchema.max(40).optional(),
  phone: NonBlankTextSchema.max(40).optional(),
  wechatNote: NonBlankTextSchema.max(120).optional(),
}).refine((contact) => Boolean(contact.phone || contact.wechatNote), {
  message: '紧急联系人至少需提供电话或微信联系说明',
});
export type EmergencyContact = z.infer<typeof EmergencyContactSchema>;

// An unanswered medical question is not a negative answer.
export const FamilyProfileSchema = z.strictObject({
  id: EntityIdSchema,
  displayName: NonBlankTextSchema,
  ageGroup: z.enum(['INFANT', 'CHILD', 'ADOLESCENT', 'ADULT', 'OLDER_ADULT', 'UNKNOWN']),
  sex: z.enum(['FEMALE', 'MALE', 'INTERSEX', 'UNKNOWN']),
  pregnancy: ProfileStatusSchema,
  breastfeeding: ProfileStatusSchema,
  allergies: HistorySchema,
  liverFunction: OrganStatusSchema,
  kidneyFunction: OrganStatusSchema,
  chronicConditions: HistorySchema,
  emergencyContacts: z.array(EmergencyContactSchema).max(5).optional(),
});
export type FamilyProfile = z.infer<typeof FamilyProfileSchema>;
