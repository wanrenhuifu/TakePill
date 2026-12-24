import { describe, expect, it } from 'vitest';
import { assertValidFsmTransition, ConfirmedMedicationSchema } from '@takepill/shared';
import {
  createConfirmationCard,
  MANDATORY_DISCLAIMER,
  MedicationSafetyMachine,
  type CabinetItem,
  type DatabaseDrug,
  type DatabaseInteraction,
  type DatabaseReader,
} from '../src/index';

const now = '2026-12-04T00:00:00Z';
const warfarin: DatabaseDrug = { id: 1, source: 'DDINTER', sourceId: 'DDInter1951', name: 'warfarin', normalizedName: 'warfarin' };
const clarithromycin: DatabaseDrug = { id: 2, source: 'DDINTER', sourceId: 'DDInter393', name: 'clarithromycin', normalizedName: 'clarithromycin' };
const major: DatabaseInteraction = {
  drugAId: 1, drugBId: 2, severity: 'MAJOR', source: 'DDINTER', relation: 'interacts_with', sourceRecord: 'A:16025', evidenceText: 'Major',
};

const db: DatabaseReader = {
  findDrugsByName: (name) => [warfarin, clarithromycin].filter((d) => d.normalizedName === name.trim().toLowerCase()),
  findInteractions: (a, b) => (Math.min(a, b) === 1 && Math.max(a, b) === 2 ? [major] : []),
  close: () => {},
};

const cabinetItem: CabinetItem = {
  id: 'w1',
  profileId: 'member-1',
  productName: '华法林',
  chineseGenericName: '华法林',
  category: 'MEDICATION',
  ingredients: [{ labelName: 'warfarin', inn: 'warfarin', rxcui: null, dosePerIntake: { amount: 3, unit: 'mg' } }],
  frequency: { kind: 'DAILY', dosesPerDay: 1 },
  contraindicationExcerpts: [],
  confirmation: { cardId: 'card-w1', confirmedBy: 'USER', confirmedAt: now },
};

describe('C2 MedicationSafetyMachine & schema-constrained transitions', () => {
  it('enforces valid six-step order, clarification loop, and external evidence enrichment', () => {
    const trace: string[] = [];
    const machine = new MedicationSafetyMachine({
      runId: 'fsm-1',
      profileId: 'member-1',
      db,
      cabinet: [cabinetItem],
      calculatedAt: now,
      onProgress: (state) => trace.push(`${state.phase}/${state.status}`),
    });

    expect(() => machine.analyze()).toThrow(/尚未启动前置拦截/);
    expect(machine.preGuardrail('新开克拉霉素可以一起吃吗？').status).toBe('RUNNING');
    expect(() => machine.preGuardrail('再次调用')).toThrow(/请新开一轮检查/);

    const card = createConfirmationCard('card-c1', 'MANUAL', {
      productName: '克拉霉素',
      chineseGenericName: null,
      category: 'MEDICATION',
      ingredients: [{ labelName: 'clarithromycin', inn: 'clarithromycin', rxcui: null, dosePerIntake: null }],
      frequency: { kind: 'UNKNOWN' },
      contraindicationExcerpts: [],
    });
    expect(machine.awaitConfirmation(card).status).toBe('AWAITING_CONFIRMATION');
    expect(() => machine.analyze()).toThrow(/不允许执行 analyze/);

    const confirmed = ConfirmedMedicationSchema.parse({
      ...card.draft,
      confirmation: { cardId: card.id, confirmedBy: 'USER', confirmedAt: now },
    });
    expect(machine.confirm(confirmed).phase).toBe('SLOT_FILLING');
    expect(machine.analyze().status).toBe('AWAITING_CLARIFICATION');
    expect(machine.resumeClarification({
      ...confirmed,
      frequency: { kind: 'DAILY', dosesPerDay: 2 },
      ingredients: [{ labelName: 'clarithromycin', inn: 'clarithromycin', rxcui: null, dosePerIntake: { amount: 500, unit: 'mg' } }],
    }).status).toBe('RUNNING');

    const analyzed = machine.analyze();
    expect(analyzed.phase).toBe('CITED_EXPLANATION');
    if (analyzed.phase !== 'CITED_EXPLANATION') throw new Error('expected CITED_EXPLANATION');
    expect(analyzed.analysis.report.overallRisk).toBe('HIGH');

    const enriched = machine.enrichEvidence({
      query: 'clarithromycin',
      evidence: [{ source: 'OPENFDA_LABEL', title: 'openFDA 警告', excerpt: 'CYP3A4 抑制剂', sourceReference: 'openfda:label:c1' }],
      sourceStatuses: [{ source: 'OPENFDA_LABEL', status: 'OK' }],
      warnings: ['MCP_DISCONNECTED：未配置 MCP'],
    });
    if (enriched.phase !== 'CITED_EXPLANATION') throw new Error('expected CITED_EXPLANATION');
    expect(enriched.analysis.report.overallRisk).toBe('HIGH');
    expect(enriched.analysis.evidence.items.some((item) => item.source === 'OPENFDA_LABEL')).toBe(true);
    expect(enriched.warnings.some((w) => w.code === 'MCP_DISCONNECTED')).toBe(true);

    const highEvidenceIds = enriched.analysis.report.findings.find((f) => f.assessment.level === 'HIGH')!.assessment.evidenceIds;
    const completed = machine.complete({
      claims: [{ text: '华法林与克拉霉素存在严重相互作用。', evidenceIds: highEvidenceIds }],
      disclaimers: ['不要自行停药。'],
    });
    expect(completed.status).toBe('COMPLETE');
    if (completed.status === 'COMPLETE') {
      expect(completed.claims).toHaveLength(1);
      expect(completed.disclaimers).toContain(MANDATORY_DISCLAIMER);
    }
    expect(trace.at(-1)).toBe('POST_VALIDATION/COMPLETE');
  });

  it('rejects explanations with fabricated evidence, missing high-risk citations, or false safety promises', () => {
    const start = (runId: string) => {
      const m = new MedicationSafetyMachine({ runId, profileId: 'member-1', db, cabinet: [cabinetItem], calculatedAt: now });
      m.preGuardrail('查一下');
      const card = createConfirmationCard(`card-${runId}`, 'MANUAL', {
        productName: '克拉霉素', chineseGenericName: null, category: 'MEDICATION',
        ingredients: [{ labelName: 'clarithromycin', inn: 'clarithromycin', rxcui: null, dosePerIntake: { amount: 500, unit: 'mg' } }],
        frequency: { kind: 'DAILY', dosesPerDay: 2 }, contraindicationExcerpts: [],
      });
      m.awaitConfirmation(card);
      m.confirm({ ...card.draft, confirmation: { cardId: card.id, confirmedBy: 'USER', confirmedAt: now } });
      m.analyze();
      return m;
    };

    const substring = start('r0').complete({ claims: [{ text: '对照 [E1]', evidenceIds: ['E10'] }], disclaimers: [] });
    if (substring.status === 'COMPLETE') expect(substring.claims).toEqual([]);
    const missingCitation = start('r1').complete({ claims: [{ text: '普通提示', evidenceIds: ['E99'] }], disclaimers: ['注意'] });
    if (missingCitation.status === 'COMPLETE') {
      expect(missingCitation.claims).toEqual([]);
      expect(missingCitation.warnings.some((w) => w.code === 'EXPLANATION_INVALID')).toBe(true);
      expect(missingCitation.disclaimers).toContain(MANDATORY_DISCLAIMER);
    }

    const fabricated = start('r2').complete({ claims: [{ text: '可以放心服用，绝对安全', evidenceIds: ['E1'] }], disclaimers: ['注意'] });
    if (fabricated.status === 'COMPLETE') {
      expect(fabricated.claims).toEqual([]);
      expect(fabricated.warnings.some((w) => w.code === 'EXPLANATION_INVALID')).toBe(true);
    }

    expect(() => assertValidFsmTransition({
      runId: 'r3', profileId: 'member-1', phase: 'PRE_GUARDRAIL', status: 'BLOCKED', risk: 'HIGH', reason: 'ACUTE_SYMPTOMS', guidance: '立即就医', warnings: [],
    }, 'analyze')).toThrow(/不允许执行 analyze/);
  });

  it('skips SLOT_FILLING in checkCommittedCabinet, validates warn(), rolls back state on error, and retains all post-validation warnings', () => {
    const phases: string[] = [];
    const committed = new MedicationSafetyMachine({
      runId: 'fsm-committed',
      profileId: 'member-1',
      db,
      cabinet: [cabinetItem],
      calculatedAt: now,
      onProgress: (state) => phases.push(state.phase),
    });
    committed.preGuardrail('体检药箱');
    expect(() => committed.warn({ phase: 'PRE_GUARDRAIL', code: 'INVALID_CODE' as never, message: 'bad' })).toThrow();
    const state = committed.checkCommittedCabinet();
    expect(state.phase).toBe('CITED_EXPLANATION');
    expect(phases).not.toContain('SLOT_FILLING');

    const broken = new MedicationSafetyMachine({
      runId: 'fsm-rollback',
      profileId: 'member-1',
      db: null,
      cabinet: [cabinetItem],
      calculatedAt: now,
    });
    broken.preGuardrail('体检');
    expect(() => broken.checkCommittedCabinet()).toThrow('本地药库未就绪');
    expect(broken.current.phase).toBe('PRE_GUARDRAIL');

    const done = committed.complete({
      claims: [{ text: '可以放心服用，安全无虞', evidenceIds: ['E99'] }],
      disclaimers: [],
    });
    if (done.status === 'COMPLETE') {
      const invalidWarnings = done.warnings.filter((w) => w.code === 'EXPLANATION_INVALID');
      expect(invalidWarnings.length).toBeGreaterThanOrEqual(2);
    }
  });
});
