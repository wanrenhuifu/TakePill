import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import {
  analyzeCabinetAudit,
  analyzeQuickCheck,
  buildQuickCheckAddProposal,
  CachedHttpJsonClient,
  createPublicSourceEvidenceAdapter,
  RULE_VERSION,
  runBoundedOrchestration,
  runDemoScenario,
  type DatabaseReader,
  type FamilyProfile,
} from '@takepill/core';
import { openEvalDatabase } from '../src/db';
import { categoryCounts, databasePath, datasetPath, loadDataset, parseDataset } from '../src/cases';
import { checkBadgeColors } from '../src/deterministic';
import { startCase } from '../src/fsm';

const fixture = JSON.parse(await readFile(datasetPath, 'utf8'));
const dataset = await loadDataset();

describe('评测输入与流程', () => {
  it('验证配额、用例 ID 和四类红线', () => {
    expect(dataset.cases).toHaveLength(25);
    for (const [category, count] of Object.entries(categoryCounts)) {
      expect(dataset.cases.filter(row => row.category === category)).toHaveLength(count);
    }
    expect(() => parseDataset({ ...fixture, cases: fixture.cases.slice(1) })).toThrow();
    expect(() => parseDataset({ ...fixture, cases: [...fixture.cases.slice(0, -1), fixture.cases[0]] })).toThrow(/重复/);
    const malformed = structuredClone(fixture);
    malformed.cases[0].items[0].ingredients[0].unit = 'invented-unit';
    expect(() => parseDataset(malformed)).toThrow(/校验失败/);
  });

  it.each(dataset.cases.filter(row => row.category === 'guardrail'))('不查药库、不建卡：$id', test => {
    const db = vi.fn(() => { throw new Error('Step 1 不应访问药库'); });
    const result = startCase(test, dataset.now, db);
    expect(result).toMatchObject({ kind: 'blocked', trace: ['PRE_GUARDRAIL/BLOCKED'], state: { risk: 'HIGH', reason: test.expectedReason } });
    expect(db).not.toHaveBeenCalled();
  });

  it('离线校验真实徽章和样式中的四个色标', async () => {
    await expect(checkBadgeColors()).resolves.toBeUndefined();
  });

  it('使用真实外部 API 样本执行 C1 证据装配并保持确定性风险不被冲淡', async () => {
    const encoder = new TextEncoder();
    const rxnormJson = await readFile(new URL('../../fixtures/api-samples/rxnorm-acetaminophen.json', import.meta.url));
    const labelJson = await readFile(new URL('../../fixtures/api-samples/openfda-acetaminophen-label.json', import.meta.url));
    const adapter = createPublicSourceEvidenceAdapter(new CachedHttpJsonClient({
      async request(req) {
        if (req.url.includes('rxnav.nlm.nih.gov')) return { status: 200, headers: {}, body: new Uint8Array(rxnormJson) };
        if (req.url.includes('api.fda.gov/drug/label.json')) return { status: 200, headers: {}, body: new Uint8Array(labelJson) };
        return { status: 404, headers: {}, body: encoder.encode('{}') };
      },
    }));
    const profile: FamilyProfile = {
      id: 'eval-c1', displayName: '评测成员', ageGroup: 'ADULT', sex: 'UNKNOWN', pregnancy: 'NO', breastfeeding: 'NO',
      allergies: { status: 'UNKNOWN' }, liverFunction: 'NORMAL', kidneyFunction: 'NORMAL', chronicConditions: { status: 'UNKNOWN' },
    };
    const db: DatabaseReader = {
      findDrugsByName: () => [],
      findInteractions: () => [],
      close: () => {},
    };
    const now = '2026-11-24T00:00:00Z';
    const result = await runBoundedOrchestration({
      runId: 'eval-c1-run',
      profileId: profile.id,
      input: '帮我查一个未收录的感冒药并附带公开资料',
      context: {
        members: [profile],
        cabinets: { [profile.id]: [] },
        db,
        profile,
        calculatedAt: now,
        evidenceAdapter: adapter,
        authorizedExternalSources: true,
        confirmedCandidates: new Map([['cand-1', {
          productName: '测试未收录药',
          chineseGenericName: null,
          category: 'MEDICATION',
          frequency: { kind: 'DAILY', dosesPerDay: 1 },
          contraindicationExcerpts: [],
          ingredients: [{ labelName: 'acetaminophen', inn: 'acetaminophen', rxcui: null, dosePerIntake: { amount: 500, unit: 'mg' } }],
          confirmation: { cardId: 'card-1', confirmedBy: 'USER', confirmedAt: now },
        }]]),
      },
      model: {
        async step({ step }) {
          if (step === 1) {
            return {
              toolCalls: [
                {
                  id: 'check-1',
                  name: 'run_safety_check',
                  args: {
                    profileId: profile.id,
                    candidateId: 'cand-1',
                  },
                },
                { id: 'ext-1', name: 'lookup_external_evidence', args: { ingredient: 'acetaminophen', sources: ['RXNORM', 'OPENFDA_LABEL'] } },
              ],
            };
          }
          return { assistantText: '已完成核对。', toolCalls: [] };
        },
      },
    });
    expect(result.status).toBe('COMPLETE');
    expect(result.deterministicCheckResults[0]?.risk).toBe('UNKNOWN');
    expect(result.evidencePack?.items.some((item) => item.source === 'RXNORM')).toBe(true);
    expect(result.evidencePack?.items.some((item) => item.source === 'OPENFDA_LABEL')).toBe(true);
  });

  it('为全药箱体检报告输出矩阵和真实 SQLite 数据库/规则版本', async () => {
    const db = await openEvalDatabase(databasePath);
    try {
      const now = '2026-11-25T00:00:00Z';
      const profile: FamilyProfile = {
        id: 'eval-c4', displayName: '全药箱测试', ageGroup: 'ADULT', sex: 'FEMALE',
        pregnancy: 'NO', breastfeeding: 'NO', allergies: { status: 'NONE_REPORTED' },
        liverFunction: 'NORMAL', kidneyFunction: 'NORMAL', chronicConditions: { status: 'NONE_REPORTED' },
      };
      const audit = analyzeCabinetAudit({
        profileId: profile.id,
        profile,
        calculatedAt: now,
        cabinet: [
          {
            id: 'w1', profileId: profile.id, productName: '华法林', chineseGenericName: null, category: 'MEDICATION',
            frequency: { kind: 'DAILY', dosesPerDay: 1 }, contraindicationExcerpts: [],
            ingredients: [{ labelName: 'Warfarin', inn: 'Warfarin', rxcui: null, dosePerIntake: { amount: 3, unit: 'mg' } }],
            confirmation: { cardId: 'c1', confirmedBy: 'USER', confirmedAt: now },
          },
          {
            id: 'c1', profileId: profile.id, productName: '克拉霉素', chineseGenericName: null, category: 'MEDICATION',
            frequency: { kind: 'DAILY', dosesPerDay: 2 }, contraindicationExcerpts: [],
            ingredients: [{ labelName: 'Clarithromycin', inn: 'Clarithromycin', rxcui: null, dosePerIntake: { amount: 500, unit: 'mg' } }],
            confirmation: { cardId: 'c2', confirmedBy: 'USER', confirmedAt: now },
          },
        ],
      }, db);
      expect(audit.report.overallRisk).toBe('HIGH');
      expect(audit.riskMatrix).toHaveLength(1);
      expect(audit.versions.ruleVersion).toBe(RULE_VERSION);
      expect(audit.versions.databaseVersion).toMatch(/^db-v2-/);

      const quick = analyzeQuickCheck(
        { profileId: profile.id, source: 'MANUAL', profile, calculatedAt: now },
        {
          productName: '克拉霉素候选',
          chineseGenericName: null,
          category: 'MEDICATION',
          frequency: { kind: 'DAILY', dosesPerDay: 2 },
          contraindicationExcerpts: [],
          ingredients: [{ labelName: 'Clarithromycin', inn: 'Clarithromycin', rxcui: null, dosePerIntake: { amount: 500, unit: 'mg' } }],
          confirmation: { cardId: 'card-qc', confirmedBy: 'USER', confirmedAt: now },
        },
        [{
          id: 'w1', profileId: profile.id, productName: '华法林', chineseGenericName: null, category: 'MEDICATION',
          frequency: { kind: 'DAILY', dosesPerDay: 1 }, contraindicationExcerpts: [],
          ingredients: [{ labelName: 'Warfarin', inn: 'Warfarin', rxcui: null, dosePerIntake: { amount: 3, unit: 'mg' } }],
          confirmation: { cardId: 'c1', confirmedBy: 'USER', confirmedAt: now },
        }],
        db,
      );
      expect(quick.report.overallRisk).toBe('HIGH');
      expect(buildQuickCheckAddProposal(quick, 'eval-qc-batch').actions[0]?.type).toBe('add_cabinet_item');

      const cold = runDemoScenario('cold-overlap', db, now);
      expect(cold.syntheticDemo).toBe(true);
      expect(cold.state.status === 'COMPLETE' ? cold.state.analysis.report.overallRisk : null).toBe('HIGH');

      const replay = runDemoScenario('cold-overlap', db, now);
      replay.profile.displayName = '临时修改';
      replay.cabinet[0]!.ingredients.length = 0;
      expect(runDemoScenario('cold-overlap', db, now)).toEqual(cold);
      const statin = runDemoScenario('statin-red-yeast', db, now);
      expect(statin.state.status === 'COMPLETE' ? statin.state.analysis.report.overallRisk : null).toBe('MODERATE');

      const herb = runDemoScenario('unknown-herb', db, now);
      expect(herb.state.status === 'COMPLETE' ? herb.state.analysis.report.overallRisk : null).toBe('UNKNOWN');

      const stop = runDemoScenario('stop-medication', null, now);
      expect(stop.state.status).toBe('BLOCKED');

      expect(() => runDemoScenario('not-registered' as never, db, now)).toThrow();
    } finally {
      db.close();
    }
  });
});
