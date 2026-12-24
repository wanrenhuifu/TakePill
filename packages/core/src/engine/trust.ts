import {
  AiSupplementaryFindingSchema,
  AnalysisResultSchema,
  CabinetItemSchema,
  computeEffectiveRiskLevel,
  DEFAULT_TRUST_POLICY,
  TrustPolicySchema,
  type AiSupplementaryFinding,
  type AnalysisResult,
  type CabinetItem,
  type IngredientProvenance,
  type LabelMaxDailyDose,
  type TrustPolicy,
} from '@takepill/shared';

/**
 * Resolve an effective TrustPolicy from optional overrides while enforcing the
 * evaluation safety lock: unverified or failed models can never grant green
 * conclusions from model memory.
 */
export function resolveTrustPolicy(override?: Partial<TrustPolicy>): TrustPolicy {
  const merged = TrustPolicySchema.parse({
    ...DEFAULT_TRUST_POLICY,
    ...override,
  });
  if (merged.modelEvalStatus !== 'VERIFIED' && merged.allowGreenFromModelMemory) {
    return { ...merged, allowGreenFromModelMemory: false };
  }
  return merged;
}

export function isProvenanceVerified(
  provenance: IngredientProvenance | undefined,
  policy: TrustPolicy,
): boolean {
  return provenance !== undefined && policy.verifiedProvenances.includes(provenance);
}

/**
 * Determine whether an ingredient provenance is trusted enough to allow a
 * LOW_SAFE / WITHIN_LIMIT result. Legacy items with undefined provenance keep
 * existing behavior so historical records and deterministic fixtures stay stable.
 */
export function isIngredientProvenanceTrustedForGreen(
  provenance: IngredientProvenance | undefined,
  policy: TrustPolicy,
): boolean {
  if (provenance === undefined) return true;
  if (policy.verifiedProvenances.includes(provenance)) return true;
  if (provenance === 'MODEL_MEMORY') {
    return policy.allowGreenFromModelMemory && policy.modelEvalStatus === 'VERIFIED';
  }
  if (provenance === 'USER_VERBAL') {
    return policy.allowGreenFromUserVerbal;
  }
  return false;
}

export function isLabelMaxDailyDoseTrusted(
  labelLimit: LabelMaxDailyDose | undefined,
  policy: TrustPolicy,
): boolean {
  if (!labelLimit) return false;
  if (!isProvenanceVerified(labelLimit.provenance, policy)) return false;
  if (labelLimit.provenance === 'PACKAGE_INSERT_PHOTO' && !policy.allowLabelMaxDailyDoseFromPhoto) {
    return false;
  }
  return true;
}

export function upgradeIngredientProvenance(
  item: CabinetItem,
  updates: {
    readonly ingredientIndex?: number;
    readonly provenance: IngredientProvenance;
    readonly labelMaxDailyDose?: LabelMaxDailyDose;
    readonly updatedAt?: string;
  },
): CabinetItem {
  if (updates.ingredientIndex !== undefined && (updates.ingredientIndex < 0 || updates.ingredientIndex >= item.ingredients.length)) {
    throw new Error(`成分索引 ${updates.ingredientIndex} 超出范围`);
  }
  const ingredients = item.ingredients.map((ingredient, index) => {
    const shouldUpdate = updates.ingredientIndex === undefined || updates.ingredientIndex === index;
    if (!shouldUpdate) return ingredient;
    return {
      ...ingredient,
      provenance: updates.provenance,
      ...(updates.labelMaxDailyDose !== undefined ? { labelMaxDailyDose: updates.labelMaxDailyDose } : {}),
    };
  });
  return CabinetItemSchema.parse({
    ...item,
    ingredients,
    ...(updates.updatedAt !== undefined ? { updatedAt: updates.updatedAt } : {}),
  });
}

/**
 * Attach AI supplementary findings using asymmetric authority: deterministic
 * report.overallRisk and report.findings are never mutated, and
 * effectiveOverallRisk can only stay equal or escalate.
 */
export function applyAiSupplementaryFindings(
  analysis: AnalysisResult,
  findings: readonly AiSupplementaryFinding[],
): AnalysisResult {
  const existing = analysis.aiSupplementaryFindings ?? [];
  const mergedMap = new Map<string, AiSupplementaryFinding>();
  for (const entry of existing) {
    const parsed = AiSupplementaryFindingSchema.parse(entry);
    mergedMap.set(parsed.id, parsed);
  }
  for (const entry of findings) {
    const parsed = AiSupplementaryFindingSchema.parse(entry);
    if (!mergedMap.has(parsed.id)) {
      mergedMap.set(parsed.id, parsed);
    }
  }
  const mergedFindings = [...mergedMap.values()];
  const effectiveOverallRisk = computeEffectiveRiskLevel(analysis.report.overallRisk, mergedFindings);
  return AnalysisResultSchema.parse({
    ...analysis,
    aiSupplementaryFindings: mergedFindings,
    effectiveOverallRisk,
  });
}
