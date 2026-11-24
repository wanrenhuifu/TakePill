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
});
export type FamilyProfile = z.infer<typeof FamilyProfileSchema>;
