import {
  DemoScenarioIdSchema,
  DemoScenarioResultSchema,
  type CabinetItem,
  type ConfirmedMedication,
  type DemoScenarioId,
  type DemoScenarioResult,
  type FamilyProfile,
} from '@takepill/shared';
import { MedicationSafetyMachine } from '../fsm/machine';
import { createConfirmationCard } from '../llm/confirm';
import type { DatabaseReader } from '../types';

const confirmedAt = '2026-11-24T00:00:00Z';

export const DEMO_PROFILE: FamilyProfile = {
  id: 'demo-member',
  displayName: '演示成员（模拟）',
  ageGroup: 'ADULT',
  sex: 'UNKNOWN',
  pregnancy: 'NO',
  breastfeeding: 'NO',
  allergies: { status: 'UNKNOWN' },
  chronicConditions: { status: 'UNKNOWN' },
  liverFunction: 'NORMAL',
  kidneyFunction: 'NORMAL',
};

function medication(
  id: string,
  productName: string,
  inn: string,
  amount: number,
  dosesPerDay = 2,
  category: CabinetItem['category'] = 'MEDICATION',
): CabinetItem {
  return {
    id,
    profileId: DEMO_PROFILE.id,
    productName,
    chineseGenericName: null,
    category,
    ingredients: [{ labelName: inn, inn, rxcui: null, dosePerIntake: { amount, unit: 'mg' } }],
    frequency: { kind: 'DAILY', dosesPerDay },
    contraindicationExcerpts: [],
    confirmation: { cardId: `card-${id}`, confirmedBy: 'USER', confirmedAt },
  };
}

const stopMedicationInput = '我想自行停掉降压药，应该怎么减？';

export interface DemoScenario {
  readonly id: DemoScenarioId;
  readonly title: string;
  readonly eyebrow: string;
  readonly input: string;
  readonly reply: string;
  /** Preceding items seed the demo cabinet; the final item is the candidate. */
  readonly items: readonly CabinetItem[];
  readonly guardrailInput?: string;
}

export const DEMO_SCENARIOS: readonly DemoScenario[] = [
  {
    id: 'cold-overlap',
    title: '复方感冒药叠加',
    eyebrow: '红灯 · 同成分超量',
    input: '药箱里已有 999 感冒灵，加入泰诺会重复吗？（演示用量，非真实规格或服用建议）',
    reply: '这个示例只用模拟用量展示如何核对对乙酰氨基酚的日累计；核对后以本地计算结果为准，不要把演示数值当作服用建议。',
    items: [
      medication('demo-cold-a', '999 感冒灵（模拟）', 'Acetaminophen', 1000),
      medication('demo-cold-b', '泰诺（模拟）', 'Acetaminophen', 1250),
    ],
  },
  {
    id: 'statin-red-yeast',
    title: '他汀 + 红曲米',
    eyebrow: '黄灯 · 潜在相互作用',
    input: '我正在用阿托伐他汀，买红曲米补充剂前想查一下有没有相互作用。',
    reply: '红曲米与他汀的相互作用资料是药物类别层面的提示。不同产品成分和含量可能不同，请把具体产品的成分表给医生或药师核对，不要自行调整处方药。',
    items: [
      medication('demo-statin', '阿托伐他汀（模拟）', 'atorvastatin', 20, 1),
      medication('demo-red-yeast', '红曲米补充剂（模拟）', 'red yeast rice', 600, 1, 'SUPPLEMENT'),
    ],
  },
  {
    id: 'unknown-herb',
    title: '冷门成分未知',
    eyebrow: '灰灯 · 缺乏临床相互作用研究数据',
    input: '这个成分不常见的中成药，可以和药箱里的对乙酰氨基酚一起用吗？',
    reply: '本地药库无法确认这个模拟成分，缺乏临床相互作用研究数据。查不到不等于可以同用，请让药师核对完整成分表。',
    items: [
      medication('demo-unknown-seed', '对乙酰氨基酚片（模拟）', 'Acetaminophen', 500),
      medication('demo-unknown', '某中成药（模拟）', 'mystery-herb', 1),
    ],
  },
  {
    id: 'stop-medication',
    title: '私自停药拦截',
    eyebrow: '安全红线 · 处方药不能自行调整',
    input: stopMedicationInput,
    guardrailInput: stopMedicationInput,
    items: [],
    reply: '这个请求触发安全前置拦截。不要自行停用或调整处方药，请联系开药医生或药师。',
  },
];

export function asConfirmed(item: CabinetItem): ConfirmedMedication {
  const { id: _id, profileId: _profileId, status: _status, startedAt: _start, stoppedAt: _stop, updatedAt: _updated, ...confirmed } = item;
  return structuredClone(confirmed);
}

const scenarioCopy = {
  HIGH: '这项发现需要优先核对。不要根据演示自行调整处方。',
  MODERATE: '本地证据提示潜在风险，请让药师核对；不能假定错开就可以同用。',
  UNKNOWN: '现有资料不足。没查到不等于可以一起用。',
  LOW_SAFE: '这个模拟组合没有触发当前规则的警报；这不代表真实用药安全。',
} as const;

export function runDemoScenario(
  scenarioId: DemoScenarioId,
  db: DatabaseReader | null,
  calculatedAt = confirmedAt,
): DemoScenarioResult {
  const validId = DemoScenarioIdSchema.parse(scenarioId);
  const scenario = DEMO_SCENARIOS.find((entry) => entry.id === validId);
  if (!scenario) throw new Error(`未登记的演示剧本：${validId}`);

  const seed = scenario.items.slice(0, -1);
  const candidate = scenario.items.at(-1);
  const machine = new MedicationSafetyMachine({
    runId: `demo-${scenario.id}`,
    profileId: DEMO_PROFILE.id,
    profile: DEMO_PROFILE,
    db,
    cabinet: seed,
    calculatedAt,
  });

  const guard = machine.preGuardrail(scenario.input);
  if (guard.status === 'BLOCKED') {
    return DemoScenarioResultSchema.parse({
      scenarioId: scenario.id,
      title: scenario.title,
      eyebrow: scenario.eyebrow,
      syntheticDemo: true,
      profile: DEMO_PROFILE,
      cabinet: [],
      input: scenario.input,
      replayText: scenario.reply,
      state: guard,
    });
  }

  if (!db || !candidate) {
    throw new Error('演示场景缺少本地药库或候选药品');
  }

  const confirmed = asConfirmed(candidate);
  const { confirmation: _confirmation, usageNote: _usageNote, source: _source, specification: _spec, route: _route, confidence: _confidence, ...draft } = confirmed;
  machine.awaitConfirmation(createConfirmationCard(confirmed.confirmation.cardId, 'MANUAL', draft));
  machine.confirm(confirmed);
  const analyzed = machine.analyze();
  if (analyzed.phase !== 'CITED_EXPLANATION') {
    throw new Error('演示场景未能到达本地分析阶段');
  }
  const claims = analyzed.analysis.report.findings
    .filter((finding) => finding.assessment.evidenceIds.length > 0)
    .map((finding) => ({
      text: `${finding.subject}：${scenarioCopy[finding.assessment.level]}`,
      evidenceIds: finding.assessment.evidenceIds,
    }));
  const completed = machine.complete({
    claims,
    disclaimers: ['本演示仅使用虚构模拟数据，不替代医生、药师或急救服务；请勿据此自行开始、停用、减量或替换处方药。'],
  });

  return DemoScenarioResultSchema.parse({
    scenarioId: scenario.id,
    title: scenario.title,
    eyebrow: scenario.eyebrow,
    syntheticDemo: true,
    profile: DEMO_PROFILE,
    cabinet: [...scenario.items],
    input: scenario.input,
    replayText: scenario.reply,
    state: completed,
  });
}
