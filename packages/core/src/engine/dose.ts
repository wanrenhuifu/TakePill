import { z } from 'zod';
import { DoseSchema } from '@pillclear/shared';
import type { CabinetItem, Dose } from '../types';
import { ingredientKey } from './normalize';

export const ACETAMINOPHEN_DAILY_LIMIT: Dose = { amount: 4000, unit: 'mg' };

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

export function calculateDailyDoses(items: readonly CabinetItem[]): readonly DailyDoseCalculation[] {
  const groups = new Map<string, { ingredient: string; contributions: DoseContribution[] }>();
  for (const item of items) {
    item.ingredients.forEach((ingredient, index) => {
      const key = ingredientKey(ingredient);
      if (!key) return;
      const group = groups.get(key) ?? { ingredient: ingredient.inn ?? ingredient.labelName ?? key, contributions: [] };
      group.contributions.push({ itemId: item.id, dailyDose: dosePerDay(item, index) });
      groups.set(key, group);
    });
  }
  return [...groups.values()].map((group) => {
    const isAcetaminophen = group.ingredient.toLocaleLowerCase() === 'acetaminophen' || group.ingredient === '对乙酰氨基酚';
    const limit = isAcetaminophen ? ACETAMINOPHEN_DAILY_LIMIT : null;
    const missingDose = group.contributions.some(({ dailyDose }) => dailyDose === null);
    const milligrams = group.contributions.map(({ dailyDose }) => dailyDose && toMilligrams(dailyDose));
    const unconvertible = !missingDose && milligrams.some((value) => value === null);
    if (!limit || missingDose || unconvertible) {
      const reason = !limit
        ? '尚未配置该成分的日剂量安全上限'
        : missingDose
          ? '缺少单次剂量或每日频次'
          : '剂量单位无法换算';
      return { ...group, status: 'UNKNOWN', total: null, limit, reason };
    }
    const knownMilligrams = milligrams.filter((value): value is number => value !== null && value !== undefined);
    const totalMg = knownMilligrams.reduce((sum, value) => sum + value, 0);
    const limitMilligrams = toMilligrams(limit);
    if (limitMilligrams === null) return { ...group, status: 'UNKNOWN', total: null, limit, reason: '日剂量上限无法换算' };
    return { ...group, status: totalMg > limitMilligrams ? 'ABOVE_LIMIT' : 'WITHIN_LIMIT', total: fromMilligrams(totalMg), limit };
  });
}
