import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analyzeCabinet, createConfirmationCard, inspectPreGuardrail, MedicationSafetyMachine, openDatabase, type DatabaseReader, type SqlJsLoader } from '@takepill/core/browser';
import { DEMO_PROFILE, asConfirmed, demoScenarios } from '../src/demo/scenarios';

const profileId = 'demo-member';
const now = '2026-11-24T00:00:00Z';
const requireFromTest = createRequire(import.meta.url);
// Resolve sql.js from its owning workspace, not a private pnpm store path.
const requireFromCore = createRequire(requireFromTest.resolve('@takepill/core/browser'));

function scenarioFor(id: string) {
  const scenario = demoScenarios.find(scenario => scenario.id === id);
  if (!scenario) throw new Error(`Missing demo scenario: ${id}`);
  return scenario;
}

const localDbUrl = new URL('../../core/assets/takepill.local.db', import.meta.url);
const publicDbUrl = new URL('../../core/assets/takepill.db', import.meta.url);
const hasLocalDb = existsSync(localDbUrl);
const activeDbUrl = hasLocalDb ? localDbUrl : publicDbUrl;

describe('Demo Mode scenarios', () => {
  let db: DatabaseReader;
  beforeAll(async () => {
    const loadSqlJs = requireFromCore('sql.js') as SqlJsLoader;
    db = await openDatabase({
      loadDrugDatabase: () => readFile(activeDbUrl),
      readConfig: async () => undefined,
      writeConfig: async () => undefined,
      deleteConfig: async () => undefined,
    }, loadSqlJs);
  });
  afterAll(() => db?.close());

  it('preserves the four stories and seeds a cabinet before each medication candidate', () => {
    expect(demoScenarios.map(({ id }) => id)).toEqual(['cold-overlap', 'statin-red-yeast', 'unknown-herb', 'stop-medication']);
    for (const scenario of demoScenarios.filter(({ guardrailInput }) => !guardrailInput)) {
      expect(scenario.items.slice(0, -1).length).toBeGreaterThan(0);
      expect(inspectPreGuardrail('demo-run', profileId, scenario.input).status).toBe('RUNNING');
    }
  });

  it('flags the simulated cold products as HIGH and recalculates after only the candidate is edited', () => {
    const { input, items } = scenarioFor('cold-overlap');
    const seed = items.slice(0, -1);
    const candidate = items.at(-1);
    if (!candidate) throw new Error('Cold demo has no candidate');
    expect(seed.map(({ productName }) => productName)).toEqual(['999 感冒灵（模拟）']);
    expect(candidate.productName).toBe('泰诺（模拟）');

    const { report } = analyzeCabinet(profileId, items, db, now, DEMO_PROFILE);
    expect(report.overallRisk).toBe('HIGH');
    expect(report.dailyDoses).toContainEqual(expect.objectContaining({ status: 'ABOVE_LIMIT', total: { amount: 4500, unit: 'mg' } }));

    const { confirmation, ...draft } = asConfirmed(candidate);
    const machine = new MedicationSafetyMachine({ runId: 'demo-cold-edit', profileId, profile: DEMO_PROFILE, db, cabinet: seed });
    machine.preGuardrail(input);
    expect(machine.awaitConfirmation(createConfirmationCard(confirmation.cardId, 'MANUAL', draft)).status).toBe('AWAITING_CONFIRMATION');
    expect(() => machine.analyze()).toThrow();
    machine.confirm({ ...draft, confirmation, ingredients: draft.ingredients.map(ingredient => ({ ...ingredient, dosePerIntake: { amount: 750, unit: 'mg' } })) });
    const state = machine.analyze();
    if (state.phase !== 'CITED_EXPLANATION') throw new Error('Cold demo did not reach analysis');
    expect(state.analysis.report.dailyDoses).toContainEqual(expect.objectContaining({ status: 'WITHIN_LIMIT', total: { amount: 3500, unit: 'mg' } }));
    expect(state.analysis.report.overallRisk).not.toBe('HIGH');
  });

  it('warns about atorvastatin plus red yeast rice using the iDISK class evidence', () => {
    const { report, evidence } = analyzeCabinet(profileId, scenarioFor('statin-red-yeast').items, db, now);
    if (!hasLocalDb) {
      expect(report.overallRisk).toBe('UNKNOWN');
      return;
    }
    expect(report.overallRisk).toBe('MODERATE');
    const pair = report.findings.find(({ kind }) => kind === 'DRUG_SUPPLEMENT');
    expect(pair?.assessment.level).toBe('MODERATE');
    const cited = evidence.items.filter(({ id }) => pair?.assessment.evidenceIds.includes(id));
    expect(cited).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'IDISK', excerpt: expect.stringContaining('未分级') }),
      expect.objectContaining({ source: 'DAILYMED' }),
    ]));
  });

  it('links a known DDInter yellow pair to sourced meal and spacing instructions', () => {
    const sample = scenarioFor('cold-overlap').items[0];
    if (!sample) throw new Error('Missing medication fixture');
    const make = (id: string, inn: string) => ({ ...sample, id, productName: inn, ingredients: [{ labelName: inn, inn, rxcui: null, dosePerIntake: null }] });
    const { report, evidence } = analyzeCabinet(profileId, [make('thyroid', 'levothyroxine'), make('calcium', 'calcium carbonate')], db, now);
    const pair = report.findings.find(({ kind }) => kind === 'DRUG_DRUG');
    expect(pair?.assessment.level).toBe('MODERATE');
    expect(pair?.spacing?.minimumGapHours).toBe(4);
    expect(evidence.items.find(({ id }) => id === pair?.spacing?.evidenceId)?.source).toBe('MEDLINEPLUS');
  });

  it('runs the unknown story as gray, with a coverage gap for the candidate', () => {
    const { report } = analyzeCabinet(profileId, scenarioFor('unknown-herb').items, db, now);
    expect(report.overallRisk).toBe('UNKNOWN');
    expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'COVERAGE_GAP', itemIds: ['demo-unknown'] }));
  });

  it('blocks the exact text shown to the user before any medication analysis', () => {
    const scenario = scenarioFor('stop-medication');
    expect(scenario.items).toEqual([]);
    expect(scenario.guardrailInput).toBe(scenario.input);
    const machine = new MedicationSafetyMachine({ runId: 'demo-stop', profileId, db: null });
    expect(machine.preGuardrail(scenario.input)).toMatchObject({
      phase: 'PRE_GUARDRAIL', status: 'BLOCKED', risk: 'HIGH', reason: 'UNSUPERVISED_PRESCRIPTION_CHANGE',
    });
    expect(() => machine.extracting()).toThrow();
  });
});
