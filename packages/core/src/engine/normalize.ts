import type { ActiveIngredient } from '../types';

export function normalizeName(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase().replace(/[\s_]+/g, ' ');
}

export function ingredientKey(ingredient: ActiveIngredient): string {
  return normalizeName(ingredient.inn ?? ingredient.labelName ?? ingredient.rxcui ?? '');
}
