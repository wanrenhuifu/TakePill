import { z } from 'zod';
import { EntityIdSchema, NonBlankTextSchema, TimestampSchema } from './identity';

export const DoseUnitSchema = z.enum(['ng', 'mcg', 'mg', 'g', 'kg', 'mL', 'L', 'IU', 'mmol', 'mEq', 'unit', 'tablet', 'capsule', 'drop', 'sachet']);
export const DoseSchema = z.strictObject({ amount: z.number().positive(), unit: DoseUnitSchema });
export type Dose = z.infer<typeof DoseSchema>;

const InnSchema = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 .,'()\[\]+/-]*$/);
const RxCuiSchema = z.string().regex(/^[1-9]\d*$/);
const FrequencySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('DAILY'), dosesPerDay: z.number().positive() }),
  z.strictObject({ kind: z.literal('AS_NEEDED'), maxDosesPerDay: z.number().positive().nullable() }),
  z.strictObject({ kind: z.literal('UNKNOWN') }),
]);

export const IngredientProvenanceSchema = z.enum([
  'PACKAGE_INSERT_PHOTO',
  'COMMERCIAL_DB',
  'MODEL_MEMORY',
  'USER_VERBAL',
  'UNKNOWN',
]);
export type IngredientProvenance = z.infer<typeof IngredientProvenanceSchema>;

export const LabelDosePopulationScopeSchema = z.enum([
  'ADULT',
  'PEDIATRIC',
  'PREGNANT',
  'LACTATING',
  'GENERAL',
  'UNKNOWN',
]);
export type LabelDosePopulationScope = z.infer<typeof LabelDosePopulationScopeSchema>;

export const LabelMaxDailyDoseSchema = z.strictObject({
  dose: DoseSchema,
  provenance: IngredientProvenanceSchema,
  populationScope: LabelDosePopulationScopeSchema.optional(),
  excerpt: NonBlankTextSchema.max(300).optional(),
});
export type LabelMaxDailyDose = z.infer<typeof LabelMaxDailyDoseSchema>;

const DraftIngredientSchema = z.strictObject({
  labelName: NonBlankTextSchema.nullable(),
  inn: InnSchema.nullable(),
  rxcui: RxCuiSchema.nullable(),
  dosePerIntake: DoseSchema.nullable(),
  provenance: IngredientProvenanceSchema.optional(),
  labelMaxDailyDose: LabelMaxDailyDoseSchema.optional(),
});

export const ActiveIngredientSchema = DraftIngredientSchema.refine(
  ({ labelName, inn, rxcui }) => labelName !== null || inn !== null || rxcui !== null,
  { message: '需要成分标签名、INN 或 RxCUI 中的至少一项' },
);

export const DateOnlySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式需为 YYYY-MM-DD');
export const TimeOfDaySchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, '时间格式需为 HH:MM');

const medicationFields = {
  productName: NonBlankTextSchema.nullable(),
  chineseGenericName: NonBlankTextSchema.nullable(),
  category: z.enum(['MEDICATION', 'SUPPLEMENT', 'UNKNOWN']),
  frequency: FrequencySchema,
  contraindicationExcerpts: z.array(NonBlankTextSchema),
};

// Nulls and empty ingredient lists preserve gaps for the later completeness gate.
export const ExtractionDraftSchema = z.strictObject({
  ...medicationFields,
  ingredients: z.array(DraftIngredientSchema),
});
export type ExtractionDraft = z.infer<typeof ExtractionDraftSchema>;

/** Extended draft for multi-image box scanning and inline confirmation (adds optional expiryDate). */
export const BoxExtractionDraftSchema = z.strictObject({
  ...medicationFields,
  ingredients: z.array(DraftIngredientSchema),
  expiryDate: DateOnlySchema.nullable().optional(),
});
export type BoxExtractionDraft = z.infer<typeof BoxExtractionDraftSchema>;

export const ExtractionBatchSchema = z.strictObject({
  items: z.array(BoxExtractionDraftSchema).min(1).max(6),
  notes: z.array(NonBlankTextSchema).max(6).optional(),
});
export type ExtractionBatch = z.infer<typeof ExtractionBatchSchema>;

export const HumanConfirmationCardSchema = z.strictObject({
  id: EntityIdSchema,
  source: z.enum(['IMAGE', 'MANUAL']),
  draft: ExtractionDraftSchema,
});
export type HumanConfirmationCard = z.infer<typeof HumanConfirmationCardSchema>;

// Record metadata is not part of the strict model draft. Missing values remain unknown.
const confirmedFields = {
  ...medicationFields,
  source: z.enum(['MANUAL', 'IMAGE', 'UNKNOWN']).optional(),
  specification: NonBlankTextSchema.max(500).optional(),
  route: NonBlankTextSchema.max(100).optional(),
  confidence: z.number().min(0).max(1).optional(),
  usageNote: NonBlankTextSchema.max(500).optional(),
  ingredients: z.array(ActiveIngredientSchema),
  confirmation: z.strictObject({
    cardId: EntityIdSchema,
    confirmedBy: z.literal('USER'),
    confirmedAt: TimestampSchema,
  }),
};

function hasMedicationIdentity(input: Pick<ExtractionDraft, 'productName' | 'chineseGenericName' | 'ingredients'>): boolean {
  return input.productName !== null || input.chineseGenericName !== null || input.ingredients.length > 0;
}

const identityError = { message: '需要商品名、中文通用名或至少一项活性成分' };
export const ConfirmedMedicationSchema = z.strictObject(confirmedFields).refine(hasMedicationIdentity, identityError);
export type ConfirmedMedication = z.infer<typeof ConfirmedMedicationSchema>;

export const MealTimingSchema = z.enum([
  'BEFORE_MEAL',
  'AFTER_MEAL',
  'WITH_MEAL',
  'EMPTY_STOMACH',
  'BEDTIME',
  'ANYTIME',
]);
export type MealTiming = z.infer<typeof MealTimingSchema>;

export const MedicationRegimenSchema = z.strictObject({
  intakeAmountLabel: NonBlankTextSchema.max(40).optional(),
  mealTiming: MealTimingSchema.optional(),
  timesOfDay: z.array(TimeOfDaySchema).max(8).optional(),
  startDate: DateOnlySchema.optional(),
  courseDays: z.int().min(1).max(3650).optional(),
});
export type MedicationRegimen = z.infer<typeof MedicationRegimenSchema>;

export const CabinetItemSchema = z.strictObject({
  ...confirmedFields,
  id: EntityIdSchema,
  profileId: EntityIdSchema,
  status: z.enum(['ACTIVE', 'STOPPED', 'UNKNOWN']).optional(),
  startedAt: TimestampSchema.optional(),
  stoppedAt: TimestampSchema.optional(),
  updatedAt: TimestampSchema.optional(),
  expiryDate: DateOnlySchema.nullable().optional(),
  regimen: MedicationRegimenSchema.optional(),
}).refine(hasMedicationIdentity, identityError).superRefine(({ status, startedAt, stoppedAt }, ctx) => {
  if (!stoppedAt) return;
  if (status !== 'STOPPED') {
    ctx.addIssue({ code: 'custom', path: ['status'], message: '记录停止时间时需明确标记为已停用' });
  }
  if (startedAt && Date.parse(stoppedAt) < Date.parse(startedAt)) {
    ctx.addIssue({ code: 'custom', path: ['stoppedAt'], message: '停止时间不能早于开始时间' });
  }
});
export type CabinetItem = z.infer<typeof CabinetItemSchema>;
