import { DoseSchema } from '@takepill/shared';
import type { CabinetItem, Dose, FamilyProfile } from '../types';
import { ingredientKey } from './normalize';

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
}

export function dosePerDay(item: CabinetItem, ingredientIndex: number): Dose | null {
  const ingredient = item.ingredients[ingredientIndex];
  if (!ingredient?.dosePerIntake || item.frequency.kind !== 'DAILY') return null;
  const dose = ingredient.dosePerIntake;
  const amount = dose.amount * item.frequency.dosesPerDay;
  return DoseSchema.parse({ amount, unit: dose.unit });
}

function toMilligrams(dose: Dose): number | null {
  const factor = milligramFactors[dose.unit];
  return factor === undefined ? null : dose.amount * factor;
}

function fromMilligrams(milligrams: number): Dose { return { amount: Math.round(milligrams * 1000) / 1000, unit: 'mg' }; }

export function calculateDailyDoses(items: readonly CabinetItem[], profile?: FamilyProfile): readonly DailyDoseCalculation[] {
  const groups = new Map<string, { ingredient: string; contributions: DoseContribution[] }>();
  for (const item of items) {
    item.ingredients.forEach((ingredient, index) => {
      const key = ingredientKey(ingredient);
      if (!key) return;
      const group = groups.get(key) ?? { ingredient: key, contributions: [] };
      group.contributions.push({ itemId: item.id, dailyDose: dosePerDay(item, index) });
      groups.set(key, group);
    });
  }
  return [...groups.values()].map((group) => {
    const isAcetaminophen = group.ingredient === 'acetaminophen';
    const limit = isAcetaminophen ? ACETAMINOPHEN_DAILY_LIMIT : null;
    const missingDose = group.contributions.some(({ dailyDose }) => dailyDose === null);
    const milligrams = group.contributions.map(({ dailyDose }) => dailyDose && toMilligrams(dailyDose));
    const unconvertible = !missingDose && milligrams.some((value) => value === null);
    const knownMg = milligrams.reduce<number>((sum, value) => sum + (value ?? 0), 0);
    if (!limit || missingDose || unconvertible) {
      const reason = !limit
        ? '尚未配置该成分的日剂量安全上限'
        : missingDose
          ? '缺少单次剂量或每日频次'
          : '剂量单位无法换算';
      return { ...group, status: 'UNKNOWN', total: null, limit: null, reason, exceedsAdultMax: Boolean(limit && knownMg > limit.amount) };
    }
    const totalMg = knownMg;
    const limitMilligrams = toMilligrams(limit);
    if (limitMilligrams === null) return { ...group, status: 'UNKNOWN', total: null, limit, reason: '日剂量上限无法换算' };
    const exceedsAdultMax = totalMg > limitMilligrams;

    const special = !profile || profile.ageGroup !== 'ADULT' || profile.liverFunction !== 'NORMAL' ||
      profile.kidneyFunction !== 'NORMAL' || [profile.pregnancy, profile.breastfeeding].some(value => value !== 'NO' && value !== 'NOT_APPLICABLE');
    if (special) {
      return {
        ...group, status: 'UNKNOWN', total: null, limit: null, exceedsAdultMax,
        reason: '未确认适用一般成人规则的年龄、孕哺和肝肾情况，或属于特殊人群，不能据此判定个人剂量上限',
        populationNote: '请携带用药清单向医生或药师核对适用上限',
      };
    }
    return {
      ...group,
      status: exceedsAdultMax ? 'ABOVE_LIMIT' : 'WITHIN_LIMIT',
      total: fromMilligrams(totalMg),
      limit,
      populationNote: '一般成人参考值；不适用于特殊人群。来源：FDA Acetaminophen Information（24 小时所有含该成分产品合计）',
    };
  });
}
