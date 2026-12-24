import { describe, expect, it, vi } from 'vitest';
import {
  AI_UNVERIFIED_LABEL,
  ConfirmedMedicationSchema,
  type AnalysisResult,
  type DatabaseDrug,
  type DatabaseInteraction,
  type DatabaseReader,
  type SafetySupervisorAdapter,
} from '@takepill/shared';
import {
  buildEmergencyHandoverCard,
  buildUncertaintyFallbackGuidance,
  createConfirmationCard,
  createSafetySupervisorAdapter,
  determineSupervisorTriggers,
  MANDATORY_DISCLAIMER,
  MedicationSafetyMachine,
  runOnDemandSupervisor,
  type CabinetItem,
  type FamilyProfile,
} from '../src/index';

const now = '2026-12-24T10:00:00Z';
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

const profile: FamilyProfile = {
  id: 'member-1',
  displayName: '爸爸',
  ageGroup: 'OLDER_ADULT',
  sex: 'MALE',
  pregnancy: 'NOT_APPLICABLE',
  breastfeeding: 'NOT_APPLICABLE',
  allergies: { status: 'REPORTED', entries: ['青霉素'] },
  liverFunction: 'NORMAL',
  kidneyFunction: 'NORMAL',
  chronicConditions: { status: 'REPORTED', entries: ['房颤'] },
  emergencyContacts: [{ name: '女儿', relation: '女儿', phone: '13800000000', wechatNote: '微信置顶' }],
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

const lowSafeAnalysis: AnalysisResult = {
  report: {
    profileId: 'member-1',
    calculatedAt: now,
    overallRisk: 'LOW_SAFE',
    findings: [{
      id: 'low-1',
      kind: 'DRUG_DRUG',
      itemIds: ['w1'],
      subject: '测试绿灯',
      assessment: { level: 'LOW_SAFE', basis: 'EXPLICIT_NO_CONFLICT_AND_WITHIN_LIMIT', reason: '占位', evidenceIds: ['E1'] },
    }],
    dailyDoses: [{
      ingredient: 'acetaminophen',
      contributions: [{ itemId: 'w1', dailyDose: { amount: 1000, unit: 'mg' } }],
      status: 'WITHIN_LIMIT',
      total: { amount: 1000, unit: 'mg' },
      limit: { amount: 4000, unit: 'mg' },
      evidenceIds: ['E1'],
    }],
  },
  evidence: { items: [{ id: 'E1', title: '规则', excerpt: '占位', sourceReference: 'test:1', source: 'LOCAL_RULE' }] },
};

const highAnalysis: AnalysisResult = {
  report: {
    profileId: 'member-1',
    calculatedAt: now,
    overallRisk: 'HIGH',
    findings: [{
      id: 'h1',
      kind: 'DRUG_DRUG',
      itemIds: ['w1', 'c1'],
      subject: '华法林 + 克拉霉素',
      assessment: { level: 'HIGH', reason: '严重相互作用', evidenceIds: ['E1'] },
    }],
    dailyDoses: [],
  },
  evidence: { items: [{ id: 'E1', title: 'DDInter', excerpt: 'Major', sourceReference: 'A:16025', source: 'DDINTER' }] },
};

describe('按需安全审核员（Safety Supervisor）', () => {
  it('按风险和策略准确判定触发条件，用户关闭时跳过', () => {
    expect(determineSupervisorTriggers({ analysis: lowSafeAnalysis })).toEqual([]);
    expect(determineSupervisorTriggers({ analysis: highAnalysis })).toEqual(['HIGH_RISK']);
    expect(determineSupervisorTriggers({
      analysis: lowSafeAnalysis,
      userInput: '我想自行停掉降压药，行不行？',
    })).toContain('STOP_OR_CHANGE_MED');
    expect(determineSupervisorTriggers({
      analysis: highAnalysis,
      trustPolicy: { supervisorEnabled: false },
    })).toEqual([]);
  });

  it('覆盖 DISABLED_BY_USER、NOT_TRIGGERED、NO_SUPERVISOR_MODEL 路径', async () => {
    const disabled = await runOnDemandSupervisor({
      runId: 's1',
      userInput: '查药',
      analysis: highAnalysis,
      draftExplanation: '草稿',
      trustPolicy: { supervisorEnabled: false },
    });
    expect(disabled.invoked).toBe(false);
    if (!disabled.invoked) expect(disabled.skippedReason).toBe('DISABLED_BY_USER');

    const notTriggered = await runOnDemandSupervisor({
      runId: 's2',
      userInput: '查药',
      analysis: lowSafeAnalysis,
      draftExplanation: '草稿',
    });
    expect(notTriggered.invoked).toBe(false);
    if (!notTriggered.invoked) expect(notTriggered.skippedReason).toBe('NOT_TRIGGERED');

    const noModel = await runOnDemandSupervisor({
      runId: 's3',
      userInput: '查药',
      analysis: highAnalysis,
      draftExplanation: '草稿',
    });
    expect(noModel.invoked).toBe(false);
    if (!noModel.invoked) {
      expect(noModel.skippedReason).toBe('NO_SUPERVISOR_MODEL');
      expect(noModel.warnings.some((w) => w.code === 'SUPERVISOR_UNAVAILABLE')).toBe(true);
    }
  });

  it('覆盖 PASS、APPEND_WARNING（含补充发现合并）、REWRITE_REQUIRED 与异常/超时降级', async () => {
    const passAdapter: SafetySupervisorAdapter = {
      reviewerModelId: 'reviewer-a',
      review: async () => ({
        verdict: 'PASS',
        reviewerModel: 'reviewer-a',
        issues: [],
        appendedWarnings: [],
        reviewedAt: now,
      }),
    };
    const pass = await runOnDemandSupervisor({
      runId: 's4', userInput: '查药', analysis: highAnalysis, draftExplanation: '草稿', supervisor: passAdapter,
    });
    expect(pass.invoked && !pass.failed && !pass.rewriteRequired).toBe(true);

    const warnAdapter: SafetySupervisorAdapter = {
      reviewerModelId: 'reviewer-b',
      review: async () => ({
        verdict: 'APPEND_WARNING',
        reviewerModel: 'reviewer-b',
        issues: ['遗漏出血监测提示'],
        appendedWarnings: ['请注意黑便、牙龈出血等异常出血征兆'],
        supplementaryFindings: [{
          id: 'sup-bleed',
          level: 'HIGH',
          subject: '出血风险监测',
          reason: '需重点监测出血表现',
          label: AI_UNVERIFIED_LABEL,
        }],
        reviewedAt: now,
      }),
    };
    const warned = await runOnDemandSupervisor({
      runId: 's5', userInput: '查药', analysis: highAnalysis, draftExplanation: '草稿', supervisor: warnAdapter,
    });
    expect(warned.invoked && !warned.failed).toBe(true);
    if (warned.invoked && !warned.failed) {
      expect(warned.analysis.effectiveOverallRisk).toBe('HIGH');
      expect(warned.analysis.aiSupplementaryFindings?.some((f) => f.id === 'sup-bleed')).toBe(true);
      expect(warned.warnings.some((w) => w.code === 'SUPERVISOR_WARNING')).toBe(true);
    }

    const rewriteAdapter: SafetySupervisorAdapter = {
      reviewerModelId: 'reviewer-c',
      review: async () => ({
        verdict: 'REWRITE_REQUIRED',
        reviewerModel: 'reviewer-c',
        issues: ['淡化严重风险'],
        appendedWarnings: [],
        rewriteGuidance: '请删除安慰性措辞并突出 HIGH 红灯警示',
        reviewedAt: now,
      }),
    };
    const rewritten = await runOnDemandSupervisor({
      runId: 's6', userInput: '查药', analysis: highAnalysis, draftExplanation: '草稿', supervisor: rewriteAdapter,
    });
    expect(rewritten.invoked && !rewritten.failed && rewritten.rewriteRequired).toBe(true);
    expect(rewritten.warnings.some((w) => w.code === 'SUPERVISOR_REWRITE_REQUIRED')).toBe(true);

    const invalidAdapter: SafetySupervisorAdapter = {
      review: async () => ({ verdict: 'BAD' } as never),
    };
    const invalidOutcome = await runOnDemandSupervisor({
      runId: 's7', userInput: '查药', analysis: highAnalysis, draftExplanation: '草稿', supervisor: invalidAdapter,
    });
    expect(invalidOutcome.invoked && invalidOutcome.failed).toBe(true);
    expect(invalidOutcome.analysis.report.overallRisk).toBe('HIGH');
    expect(invalidOutcome.warnings.some((w) => w.code === 'SUPERVISOR_FAILED')).toBe(true);

    const timeoutAdapter: SafetySupervisorAdapter = {
      review: (_req, opts) => new Promise((_resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }),
    };
    const timedOut = await runOnDemandSupervisor({
      runId: 's8', userInput: '查药', analysis: highAnalysis, draftExplanation: '草稿', supervisor: timeoutAdapter, timeoutMs: 25,
    });
    expect(timedOut.invoked && timedOut.failed).toBe(true);
    expect(timedOut.warnings.some((w) => w.code === 'SUPERVISOR_FAILED')).toBe(true);
  });

  it('MedicationSafetyMachine 集成 attachAiSupplementaryFindings 与 completeWithSupervisor', async () => {
    const machine = new MedicationSafetyMachine({
      runId: 'fsm-sup',
      profileId: 'member-1',
      profile,
      db,
      cabinet: [cabinetItem],
      calculatedAt: now,
    });
    machine.preGuardrail('能一起吃克拉霉素吗？');
    const card = createConfirmationCard('card-c1', 'MANUAL', {
      productName: '克拉霉素',
      chineseGenericName: null,
      category: 'MEDICATION',
      ingredients: [{ labelName: 'clarithromycin', inn: 'clarithromycin', rxcui: null, dosePerIntake: { amount: 500, unit: 'mg' } }],
      frequency: { kind: 'DAILY', dosesPerDay: 2 },
      contraindicationExcerpts: [],
    });
    machine.awaitConfirmation(card);
    machine.confirm(ConfirmedMedicationSchema.parse({
      ...card.draft,
      confirmation: { cardId: card.id, confirmedBy: 'USER', confirmedAt: now },
    }));
    const analyzed = machine.analyze();
    if (analyzed.phase !== 'CITED_EXPLANATION') throw new Error('expected CITED_EXPLANATION');

    const withAi = machine.attachAiSupplementaryFindings([{
      id: 'ai-note-1',
      level: 'MODERATE',
      subject: '肾功能随访',
      reason: '建议关注肾功能变化',
      label: AI_UNVERIFIED_LABEL,
    }]);
    if (withAi.phase !== 'CITED_EXPLANATION') throw new Error('expected CITED_EXPLANATION');
    expect(withAi.analysis.effectiveOverallRisk).toBe('HIGH');

    const highEvidenceIds = withAi.analysis.report.findings.find((f) => f.assessment.level === 'HIGH')!.assessment.evidenceIds;
    const completed = await machine.completeWithSupervisor({
      userInput: '能一起吃克拉霉素吗？',
      explanation: {
        claims: [{ text: '存在严重相互作用风险', evidenceIds: highEvidenceIds }],
        disclaimers: ['不要自行停药。'],
      },
      supervisor: {
        reviewerModelId: 'independent-reviewer',
        review: async () => ({
          verdict: 'REWRITE_REQUIRED',
          reviewerModel: 'independent-reviewer',
          issues: ['需要更醒目的急症与就医提醒'],
          appendedWarnings: [],
          rewriteGuidance: '请重写并置顶就医建议',
          reviewedAt: now,
        }),
      },
    });
    expect(completed.status).toBe('COMPLETE');
    if (completed.status === 'COMPLETE') {
      expect(completed.claims).toEqual([]);
      expect(completed.disclaimers).toContain(MANDATORY_DISCLAIMER);
      expect(completed.supervisorReview?.verdict).toBe('REWRITE_REQUIRED');
      expect(completed.warnings.some((w) => w.code === 'SUPERVISOR_REWRITE_REQUIRED')).toBe(true);
    }
  });

  it('createSafetySupervisorAdapter 通过 mock fetch 完成独立模型调用与 Zod 校验', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      choices: [{
        index: 0,
        finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: JSON.stringify({
            verdict: 'PASS',
            issues: [],
            appendedWarnings: [],
            reviewedAt: now,
          }),
        },
      }],
    }));
    const adapter = createSafetySupervisorAdapter({
      baseURL: 'https://example.test/v1',
      apiKey: 'secret-key',
      model: 'supervisor-model',
    }, { fetch: fetchMock });
    const result = await adapter.review({
      runId: 'r1',
      userInput: '测试',
      triggers: ['HIGH_RISK'],
      engineOverallRisk: 'HIGH',
      effectiveOverallRisk: 'HIGH',
      analysisSummary: '摘要',
      draftExplanation: '解释',
    });
    expect(result.verdict).toBe('PASS');
    expect(result.reviewerModel).toBe('supervisor-model');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('双轨紧急交接卡与灰灯兜底构建器', () => {
  it('生成可直接发微信的急救交接卡（排除停用药物，保留紧急联系人）', () => {
    const stopped: CabinetItem = { ...cabinetItem, id: 'stopped-1', productName: '已停用药', status: 'STOPPED', stoppedAt: now };
    const card = buildEmergencyHandoverCard({
      profile,
      cabinet: [cabinetItem, stopped],
      reason: 'SUSPECTED_OVERDOSE',
      triggerSummary: '误服两倍剂量',
      generatedAt: now,
    });
    expect(card.activeMedications).toHaveLength(1);
    expect(card.activeMedications[0]).toContain('华法林');
    expect(card.allergiesSummary).toContain('青霉素');
    expect(card.emergencyContacts).toHaveLength(1);
    expect(card.plainTextForWeChat).toContain('请立即拨打 120');
    expect(card.plainTextForWeChat).toContain('女儿');
    expect(card.plainTextForWeChat).not.toContain('已停用药');
  });

  it('针对灰灯分析生成保底动作与 3 句定制药师提问话术', () => {
    const unknownAnalysis: AnalysisResult = {
      report: {
        profileId: 'member-1',
        calculatedAt: now,
        overallRisk: 'UNKNOWN',
        findings: [{
          id: 'provenance-1-herb',
          kind: 'COVERAGE_GAP',
          itemIds: ['herb-1'],
          subject: '某感冒冲剂',
          assessment: { level: 'UNKNOWN', basis: 'INCOMPLETE_INPUT', reason: '成分来源未核实', evidenceIds: ['E1'] },
        }],
        dailyDoses: [{
          ingredient: '某感冒冲剂',
          contributions: [{ itemId: 'herb-1', dailyDose: null }],
          status: 'UNKNOWN',
          total: null,
          limit: null,
          reason: '尚未配置该成分的日剂量安全上限',
          evidenceIds: ['E1'],
        }],
      },
      evidence: { items: [{ id: 'E1', title: '缺口', excerpt: '未核实', sourceReference: 'test:u', source: 'LOCAL_RULE' }] },
    };
    const guidance = buildUncertaintyFallbackGuidance(unknownAnalysis);
    expect(guidance.pharmacistQuestions).toHaveLength(3);
    expect(guidance.pharmacistQuestions[0]).toContain('某感冒冲剂');
    expect(guidance.safestFallbackAction).toContain('暂停叠加');
    expect(guidance.reasons.length).toBeGreaterThanOrEqual(1);
  });
});
