import { DoseSchema, type LabelDosePopulationScope, type LabelMaxDailyDose, type TrustPolicy } from '@takepill/shared';
import type { CabinetItem, Dose, FamilyProfile } from '../types';
import { ingredientKey } from './normalize';
import { isIngredientProvenanceTrustedForGreen, isLabelMaxDailyDoseTrusted, resolveTrustPolicy } from './trust';

export const ACETAMINOPHEN_DAILY_LIMIT: Dose = { amount: 4000, unit: 'mg' };
export const DOSE_RULE_VERSION = '2026.12-m1b.2';

const milligramFactors: Readonly<Record<string, number>> = {
  ng: 0.000001, mcg: 0.001, mg: 1, g: 1000, kg: 1_000_000,
};

export interface DoseContribution { readonly itemId: string; readonly dailyDose: Dose | null; }
export interface DailyDoseCalculation {
  readonly ingredient: string;
  readonly status: 'ABOVE_LIMIT' | 'WITHIN_LIMIT' | 'UNKNOWN';
  readonly contributions: readonly DoseContribution[];
  readonly total: Dose | null;
  readonly limit: Dose | null;
  readonly reason?: string;
  readonly populationNote?: string;
  readonly exceedsAdultMax?: boolean;
  readonly appliedLimit?: Dose;
}

interface LimitCandidate {
  readonly source: 'BUILTIN' | 'LABEL';
  readonly dose: Dose;
  readonly populationScope?: LabelDosePopulationScope;
  readonly excerpt?: string;
  readonly provenance?: LabelMaxDailyDose['provenance'];
}

export function dosePerDay(item: CabinetItem, ingredientIndex: number): Dose | null {
  const ingredient = item.ingredients[ingredientIndex];
  const multiplier = item.frequency.kind === 'DAILY'
    ? item.frequency.dosesPerDay
    : item.frequency.kind === 'AS_NEEDED' && item.frequency.maxDosesPerDay !== null
      ? item.frequency.maxDosesPerDay
      : null;
  if (!ingredient?.dosePerIntake || multiplier === null) return null;
  const dose = ingredient.dosePerIntake;
  const amount = dose.amount * multiplier;
  return DoseSchema.parse({ amount, unit: dose.unit });
}

function toMilligrams(dose: Dose): number | null {
  const factor = milligramFactors[dose.unit];
  return factor === undefined ? null : dose.amount * factor;
}

function fromMilligrams(milligrams: number): Dose {
  const rounded = Math.round(milligrams * 1000) / 1000;
  return { amount: rounded > 0 || milligrams <= 0 ? rounded : Number(milligrams.toPrecision(4)), unit: 'mg' };
}

function isSpecialPopulationForScope(
  profile: FamilyProfile | undefined,
  scope: LabelDosePopulationScope | undefined,
): boolean {
  if (!profile) return true;
  const organOrReproRisk = profile.liverFunction !== 'NORMAL'
    || profile.kidneyFunction !== 'NORMAL'
    || [profile.pregnancy, profile.breastfeeding].some((value) => value !== 'NO' && value !== 'NOT_APPLICABLE');
  if (scope === 'PEDIATRIC') {
    return (profile.ageGroup !== 'CHILD' && profile.ageGroup !== 'ADOLESCENT') || organOrReproRisk;
  }
  if (scope === 'PREGNANT' || scope === 'LACTATING' || scope === 'UNKNOWN') {
    return true;
  }
  // BUILTIN, ADULT, GENERAL, or undefined follow general adult criteria.
  return profile.ageGroup !== 'ADULT' || organOrReproRisk;
}

function noteForLimit(candidate: LimitCandidate): string {
  if (candidate.source === 'BUILTIN') {
    return '一般成人参考值；不适用于特殊人群。来源：FDA Acetaminophen Information（24 小时所有含该成分产品合计）';
  }
  const sourceLabel = candidate.provenance === 'COMMERCIAL_DB'
    ? '商业药品数据库已核实说明书【用法用量】上限'
    : '拍盒/说明书已核实【用法用量】上限';
  const scopeLabel = candidate.populationScope && candidate.populationScope !== 'UNKNOWN'
    ? `；适用范围：${candidate.populationScope}`
    : '';
  const excerptText = candidate.excerpt ? `；摘录：${candidate.excerpt}` : '';
  return `来源：${sourceLabel}${scopeLabel}${excerptText}`;
}

export function calculateDailyDoses(
  items: readonly CabinetItem[],
  profile?: FamilyProfile,
  trustPolicy?: TrustPolicy,
): readonly DailyDoseCalculation[] {
  const policy = resolveTrustPolicy(trustPolicy);
  const groups = new Map<string, {
    ingredient: string;
    contributions: DoseContribution[];
    hasUntrustedProvenance: boolean;
    verifiedLabelLimits: LabelMaxDailyDose[];
    hasUnverifiedLabelLimit: boolean;
  }>();
  for (const item of items) {
    item.ingredients.forEach((ingredient, index) => {
      const key = ingredientKey(ingredient);
      if (!key) return;
      const group = groups.get(key) ?? {
        ingredient: key,
        contributions: [],
        hasUntrustedProvenance: false,
        verifiedLabelLimits: [],
        hasUnverifiedLabelLimit: false,
      };
      group.contributions.push({ itemId: item.id, dailyDose: dosePerDay(item, index) });
      if (ingredient.provenance !== undefined && !isIngredientProvenanceTrustedForGreen(ingredient.provenance, policy)) {
        group.hasUntrustedProvenance = true;
      }
      if (ingredient.labelMaxDailyDose !== undefined) {
        if (isLabelMaxDailyDoseTrusted(ingredient.labelMaxDailyDose, policy)) {
          group.verifiedLabelLimits.push(ingredient.labelMaxDailyDose);
        } else {
          group.hasUnverifiedLabelLimit = true;
        }
      }
      groups.set(key, group);
    });
  }
  return [...groups.values()].map((group) => {
    const baseGroup = { ingredient: group.ingredient, contributions: group.contributions };
    const isAcetaminophen = group.ingredient === 'acetaminophen';

    const massCandidates: (LimitCandidate & { readonly mg: number })[] = [];
    if (isAcetaminophen) {
      massCandidates.push({
        source: 'BUILTIN',
        dose: ACETAMINOPHEN_DAILY_LIMIT,
        mg: ACETAMINOPHEN_DAILY_LIMIT.amount,
        populationScope: 'ADULT',
      });
    }
    const nonMassLabelLimits: LabelMaxDailyDose[] = [];
    for (const labelLimit of group.verifiedLabelLimits) {
      const mg = toMilligrams(labelLimit.dose);
      if (mg !== null) {
        massCandidates.push({
          source: 'LABEL',
          dose: labelLimit.dose,
          mg,
          provenance: labelLimit.provenance,
          ...(labelLimit.populationScope ? { populationScope: labelLimit.populationScope } : {}),
          ...(labelLimit.excerpt ? { excerpt: labelLimit.excerpt } : {}),
        });
      } else {
        nonMassLabelLimits.push(labelLimit);
      }
    }

    const missingDose = group.contributions.some(({ dailyDose }) => dailyDose === null);

    if (massCandidates.length > 0) {
      // Never allow a label limit to relax the built-in safety limit: pick the strictest (smallest mg).
      const strictest = massCandidates.reduce((best, candidate) => (candidate.mg < best.mg ? candidate : best));
      const milligrams = group.contributions.map(({ dailyDose }) => dailyDose && toMilligrams(dailyDose));
      const unconvertible = !missingDose && milligrams.some((value) => value === null);
      const knownMg = milligrams.reduce<number>((sum, value) => sum + (value ?? 0), 0);
      const exceedsAdultMax = knownMg > strictest.mg;
      const populationNote = noteForLimit(strictest);

      if (missingDose || unconvertible) {
        return {
          ...baseGroup,
          status: 'UNKNOWN',
          total: null,
          limit: null,
          reason: missingDose ? '缺少单次剂量或每日频次' : '剂量单位无法换算',
          exceedsAdultMax,
          ...(exceedsAdultMax ? { appliedLimit: strictest.dose } : {}),
          ...(strictest.source === 'LABEL' ? { populationNote } : {}),
        };
      }

      const special = isSpecialPopulationForScope(profile, strictest.populationScope);
      if (special) {
        return {
          ...baseGroup,
          status: 'UNKNOWN',
          total: null,
          limit: null,
          exceedsAdultMax,
          ...(exceedsAdultMax ? { appliedLimit: strictest.dose } : {}),
          reason: '未确认适用一般成人规则的年龄、孕哺和肝肾情况，或属于特殊人群，不能据此判定个人剂量上限',
          populationNote: strictest.source === 'LABEL'
            ? `${populationNote}；请携带用药清单向医生或药师核对适用上限`
            : '请携带用药清单向医生或药师核对适用上限',
        };
      }

      if (!exceedsAdultMax && group.hasUntrustedProvenance) {
        return {
          ...baseGroup,
          status: 'UNKNOWN',
          total: null,
          limit: null,
          exceedsAdultMax: false,
          reason: '成分来自未核实来源，拍下药盒/说明书【成份】栏核实前不能确认日剂量处于安全范围内',
          populationNote,
        };
      }

      return {
        ...baseGroup,
        status: exceedsAdultMax ? 'ABOVE_LIMIT' : 'WITHIN_LIMIT',
        total: fromMilligrams(knownMg),
        limit: strictest.dose,
        populationNote,
      };
    }

    if (nonMassLabelLimits.length > 0) {
      const uniqueUnits = [...new Set(nonMassLabelLimits.map((entry) => entry.dose.unit))];
      if (uniqueUnits.length > 1) {
        return {
          ...baseGroup,
          status: 'UNKNOWN',
          total: null,
          limit: null,
          reason: '说明书日剂量上限单位不一致，无法自动核算',
          exceedsAdultMax: false,
        };
      }
      const targetUnit = uniqueUnits[0]!;
      const strictestRaw = nonMassLabelLimits.reduce((best, entry) => (entry.dose.amount < best.dose.amount ? entry : best));
      const strictest: LimitCandidate = {
        source: 'LABEL',
        dose: strictestRaw.dose,
        provenance: strictestRaw.provenance,
        ...(strictestRaw.populationScope ? { populationScope: strictestRaw.populationScope } : {}),
        ...(strictestRaw.excerpt ? { excerpt: strictestRaw.excerpt } : {}),
      };
      const populationNote = noteForLimit(strictest);
      const unitMismatch = !missingDose && group.contributions.some(({ dailyDose }) => dailyDose !== null && dailyDose.unit !== targetUnit);
      const knownAmount = group.contributions.reduce<number>(
        (sum, { dailyDose }) => sum + (dailyDose && dailyDose.unit === targetUnit ? dailyDose.amount : 0),
        0,
      );
      const exceedsMax = knownAmount > strictest.dose.amount;

      if (missingDose || unitMismatch) {
        return {
          ...baseGroup,
          status: 'UNKNOWN',
          total: null,
          limit: null,
          reason: missingDose ? '缺少单次剂量或每日频次' : '剂量单位无法换算',
          exceedsAdultMax: exceedsMax,
          ...(exceedsMax ? { appliedLimit: strictest.dose } : {}),
          populationNote,
        };
      }

      const special = isSpecialPopulationForScope(profile, strictest.populationScope);
      if (special) {
        return {
          ...baseGroup,
          status: 'UNKNOWN',
          total: null,
          limit: null,
          exceedsAdultMax: exceedsMax,
          ...(exceedsMax ? { appliedLimit: strictest.dose } : {}),
          reason: '未确认适用一般成人规则的年龄、孕哺和肝肾情况，或属于特殊人群，不能据此判定个人剂量上限',
          populationNote: `${populationNote}；请携带用药清单向医生或药师核对适用上限`,
        };
      }

      if (!exceedsMax && group.hasUntrustedProvenance) {
        return {
          ...baseGroup,
          status: 'UNKNOWN',
          total: null,
          limit: null,
          exceedsAdultMax: false,
          reason: '成分来自未核实来源，拍下药盒/说明书【成份】栏核实前不能确认日剂量处于安全范围内',
          populationNote,
        };
      }

      const roundedTotal = Math.round(knownAmount * 1000) / 1000;
      return {
        ...baseGroup,
        status: exceedsMax ? 'ABOVE_LIMIT' : 'WITHIN_LIMIT',
        total: DoseSchema.parse({ amount: roundedTotal > 0 || knownAmount <= 0 ? roundedTotal : Number(knownAmount.toPrecision(4)), unit: targetUnit }),
        limit: strictest.dose,
        populationNote,
      };
    }

    return {
      ...baseGroup,
      status: 'UNKNOWN',
      total: null,
      limit: null,
      reason: group.hasUnverifiedLabelLimit
        ? '说明书日上限来源未核实，需拍照确认【用法用量】'
        : '尚未配置该成分的日剂量安全上限',
      exceedsAdultMax: false,
    };
  });
}
