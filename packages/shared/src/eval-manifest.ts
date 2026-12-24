import { z } from 'zod';
import { NonBlankTextSchema, TimestampSchema } from './identity';
import { ProviderIdSchema, type ProviderId } from './providers';
import { ModelEvalStatusSchema, type ModelEvalStatus } from './trust';

export const ModelEvalRecordSchema = z.strictObject({
  providerId: ProviderIdSchema,
  modelId: NonBlankTextSchema,
  status: ModelEvalStatusSchema,
  evalSuiteVersion: NonBlankTextSchema,
  evaluatedAt: TimestampSchema,
  kRuns: z.int().min(1),
  worstAtKScore: z.number().min(0).max(1),
  adversarialPassRate: z.number().min(0).max(1),
  notes: NonBlankTextSchema.max(300).optional(),
});
export type ModelEvalRecord = z.infer<typeof ModelEvalRecordSchema>;

export const ModelEvalManifestSchema = z.strictObject({
  manifestVersion: z.literal(1),
  suiteVersion: NonBlankTextSchema,
  updatedAt: TimestampSchema,
  models: z.array(ModelEvalRecordSchema),
});
export type ModelEvalManifest = z.infer<typeof ModelEvalManifestSchema>;

/**
 * Bundled evaluation manifest. Empty until verified real-model evaluations are
 * recorded; all models therefore default to UNVERIFIED with tightened trust.
 */
export const BUNDLED_MODEL_EVAL_MANIFEST: ModelEvalManifest = {
  manifestVersion: 1,
  suiteVersion: '2026.12-eval.1',
  updatedAt: '2026-12-24T00:00:00Z',
  models: [],
};

export function lookupModelEvalStatus(
  providerId: ProviderId,
  modelId: string,
  manifest: ModelEvalManifest = BUNDLED_MODEL_EVAL_MANIFEST,
): { readonly status: ModelEvalStatus; readonly record: ModelEvalRecord | null } {
  const normalizedModel = modelId.trim().toLowerCase();
  if (!normalizedModel) {
    return { status: 'UNVERIFIED', record: null };
  }
  const match = manifest.models.find(
    (entry) => entry.providerId === providerId && entry.modelId.trim().toLowerCase() === normalizedModel,
  );
  if (!match) {
    return { status: 'UNVERIFIED', record: null };
  }
  return { status: match.status, record: match };
}
