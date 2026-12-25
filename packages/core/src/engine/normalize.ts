import type { ActiveIngredient } from '../types';
import { CN_DRUG_ALIASES, stripSaltAndDosageForm } from './cn-drug-dictionary';

export function normalizeName(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase().replace(/[\s_]+/g, ' ');
}

/**
 * Generates deterministic lookup candidates in strict priority order:
 * 1. Exact normalized input
 * 2. Curated CN/brand/USAN→WHO alias match
 * 3. Salt/hydrate/dosage-form stripped input
 * 4. Curated alias match on the stripped form
 * Never performs loose substring fuzzy matching.
 */
export function expandLookupCandidates(raw: string): readonly string[] {
  const normalized = normalizeName(raw);
  if (!normalized) return [];
  const candidates: string[] = [normalized];
  const push = (value: string | undefined) => {
    if (value && !candidates.includes(value)) candidates.push(value);
  };
  push(CN_DRUG_ALIASES[normalized]);
  const stripped = stripSaltAndDosageForm(normalized);
  if (stripped && stripped !== normalized) {
    push(stripped);
    push(CN_DRUG_ALIASES[stripped]);
  }
  return candidates;
}

export function ingredientKey(ingredient: ActiveIngredient): string {
  const raw = normalizeName(ingredient.inn ?? ingredient.labelName ?? '');
  if (!raw) return ingredient.rxcui ? 'rxcui:' + ingredient.rxcui : '';
  const direct = CN_DRUG_ALIASES[raw];
  if (direct) return direct;
  const stripped = stripSaltAndDosageForm(raw);
  if (stripped) {
    const mapped = CN_DRUG_ALIASES[stripped];
    if (mapped) return mapped;
  }
  return raw;
}
