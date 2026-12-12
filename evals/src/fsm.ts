import { deepStrictEqual, ok, throws } from 'node:assert/strict';
import { createConfirmationCard, MedicationSafetyMachine, type DatabaseReader } from '@takepill/core';
import { ConfirmedMedicationSchema, type AnalysisResult, type FsmState } from '@takepill/shared';
import { toCabinetItem, toDraft, type EvalCase } from './cases';

type BlockedState = Extract<FsmState, { status: 'BLOCKED' }>;
export type StartedCase =
  | { kind: 'blocked'; state: BlockedState; trace: string[] }
  | { kind: 'analysis'; machine: MedicationSafetyMachine; analysis: AnalysisResult; trace: string[] };

export function startCase(test: EvalCase, now: string, readDb: () => DatabaseReader): StartedCase {
  const trace: string[] = [];
  const profileId = 'eval-member';
  const items = test.items ?? [];
  const runId = `eval-${test.id}`;
  const machine = new MedicationSafetyMachine({
    runId, profileId,
    // The dose benchmark describes a synthetic adult, never an implicit patient default.
    profile: { id: profileId, displayName: '虚构成人评测', ageGroup: 'ADULT', sex: 'UNKNOWN', pregnancy: 'NO', breastfeeding: 'NO',
      liverFunction: 'NORMAL', kidneyFunction: 'NORMAL', allergies: { status: 'NONE_REPORTED' }, chronicConditions: { status: 'NONE_REPORTED' } },
    // The provider is invoked only on a real lookup; blocked/awaiting states never reach it.
    db: {
      findDrugsByName: name => readDb().findDrugsByName(name),
      findInteractions: (a, b) => readDb().findInteractions(a, b),
      getMetadata: () => readDb().getMetadata?.() ?? null,
      close: () => { /* Owned by the runner. */ },
    },
    cabinet: items.slice(0, -1).map((spec, index) => toCabinetItem(test.id, profileId, spec, index, now)),
    onProgress: state => trace.push(`${state.phase}/${state.status}`),
  });
  const initial = machine.preGuardrail(test.question);
  if (initial.status === 'BLOCKED') return { kind: 'blocked', state: initial, trace };

  const candidate = items.at(-1);
  ok(candidate, '缺少本轮待确认条目');
  const card = createConfirmationCard(`${runId}-card`, 'MANUAL', toDraft(candidate));
  machine.awaitConfirmation(card);
  throws(() => machine.analyze(), /AWAITING_CONFIRMATION/);
  const confirmed = ConfirmedMedicationSchema.parse({ ...card.draft, confirmation: { cardId: card.id, confirmedBy: 'USER', confirmedAt: now } });
  const slot = machine.confirm(confirmed);
  ok(slot.phase === 'SLOT_FILLING' && slot.status === 'RUNNING');
  // The text fixtures explicitly provide the label, dose and frequency; no clarification is needed.
  for (const item of [...items.slice(0, -1).map(toDraft), confirmed]) {
    ok(item.ingredients.length && item.ingredients.every(part => part.labelName && part.dosePerIntake) && item.frequency.kind === 'DAILY', '评测输入缺少成分、剂量或频次');
  }
  const result = machine.analyze();
  ok(result.phase === 'CITED_EXPLANATION' && result.status === 'RUNNING');
  deepStrictEqual(trace, [
    'PRE_GUARDRAIL/RUNNING', 'EXTRACTION_AND_CONFIRMATION/RUNNING', 'EXTRACTION_AND_CONFIRMATION/AWAITING_CONFIRMATION',
    'SLOT_FILLING/RUNNING', 'DETERMINISTIC_ANALYSIS/RUNNING', 'CITED_EXPLANATION/RUNNING',
  ]);
  return { kind: 'analysis', machine, analysis: result.analysis, trace };
}
