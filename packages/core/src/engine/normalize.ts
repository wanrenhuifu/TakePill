import type { ActiveIngredient } from '../types';

export function normalizeName(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase().replace(/[\s_]+/g, ' ');
}

export function ingredientKey(ingredient: ActiveIngredient): string {
  const name = normalizeName(ingredient.inn ?? ingredient.labelName ?? '');
  if (name === '对乙酰氨基酚' || name === 'paracetamol') return 'acetaminophen';
  return name || (ingredient.rxcui ? 'rxcui:' + ingredient.rxcui : '');
}
