import { resolveTrustPolicy } from '@takepill/core/browser';
import {
  BUNDLED_MODEL_EVAL_MANIFEST,
  lookupModelEvalStatus,
  migrateSafetyPreferences,
  SafetyPreferencesSchema,
  type ModelEvalManifest,
  type ModelSettings,
  type SafetyPreferences,
  type TrustPolicy,
} from '@takepill/shared';
import { repository } from './storage/repository';

const safetyPrefsKey = 'safetyPrefs';

export interface SafetyPreferencesStore {
  read(): Promise<unknown>;
  write(value: SafetyPreferences): Promise<void>;
  readonly storageLabel?: string;
}

export async function readSafetyPreferences(store?: SafetyPreferencesStore): Promise<SafetyPreferences> {
  return migrateSafetyPreferences(await (store ? store.read() : repository.config.read(safetyPrefsKey)));
}

export async function saveSafetyPreferences(
  value: SafetyPreferences,
  store?: SafetyPreferencesStore,
): Promise<SafetyPreferences> {
  const parsed = SafetyPreferencesSchema.parse(value);
  if (store) await store.write(parsed);
  else await repository.config.write(safetyPrefsKey, parsed);
  return parsed;
}

export function resolveActiveTrustPolicy(
  prefs: SafetyPreferences,
  settings?: Pick<ModelSettings, 'providerId' | 'model'>,
  manifest: ModelEvalManifest = BUNDLED_MODEL_EVAL_MANIFEST,
): TrustPolicy {
  const modelEvalStatus = settings?.model.trim()
    ? lookupModelEvalStatus(settings.providerId, settings.model, manifest).status
    : 'UNVERIFIED';
  return resolveTrustPolicy({
    supervisorEnabled: prefs.supervisorEnabled,
    allowGreenFromModelMemory: prefs.allowGreenFromModelMemory,
    modelEvalStatus,
  });
}
