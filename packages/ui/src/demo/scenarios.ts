import type { CabinetItem, ConfirmedMedication } from '@pillclear/shared';

const confirmedAt = '2026-11-24T00:00:00Z';
function medication(id: string, productName: string, inn: string, amount: number, dosesPerDay = 2, category: CabinetItem['category'] = 'MEDICATION'): CabinetItem {
  return {
    id, profileId: 'demo-member', productName, chineseGenericName: null, category,
    ingredients: [{ labelName: inn, inn, rxcui: null, dosePerIntake: { amount, unit: 'mg' } }],
    frequency: { kind: 'DAILY', dosesPerDay }, contraindicationExcerpts: [],
    confirmation: { cardId: `card-${id}`, confirmedBy: 'USER', confirmedAt },
  };
}
const stopMedicationInput = '我想自行停掉降压药，应该怎么减？';

export interface DemoScenario {
  id: string; title: string; eyebrow: string; input: string; reply: string;
  /** Preceding items seed the demo cabinet; the final item is the candidate. */
  items: CabinetItem[];
  guardrailInput?: string;
}
export const demoScenarios: readonly DemoScenario[] = [
  {
    id: 'cold-overlap', title: '复方感冒药叠加', eyebrow: '红灯 · 同成分超量',
    input: '药箱里已有 999 感冒灵，加入泰诺会重复吗？（演示用量，非真实规格或服用建议）',
    reply: '这个示例只用模拟用量展示如何核对对乙酰氨基酚的日累计；核对后以本地计算结果为准，不要把演示数值当作服用建议。',
    items: [medication('demo-cold-a', '999 感冒灵（模拟）', 'Acetaminophen', 1000), medication('demo-cold-b', '泰诺（模拟）', 'Acetaminophen', 1250)],
  },
  {
    id: 'statin-red-yeast', title: '他汀 + 红曲米', eyebrow: '黄灯 · 潜在相互作用',
    input: '我正在用阿托伐他汀，买红曲米补充剂前想查一下有没有相互作用。',
    reply: '红曲米与他汀的相互作用资料是药物类别层面的提示。不同产品成分和含量可能不同，请把具体产品的成分表给医生或药师核对，不要自行调整处方药。',
    items: [medication('demo-statin', '阿托伐他汀（模拟）', 'atorvastatin', 20, 1), medication('demo-red-yeast', '红曲米补充剂（模拟）', 'red yeast rice', 600, 1, 'SUPPLEMENT')],
  },
  {
    id: 'unknown-herb', title: '冷门成分未知', eyebrow: '灰灯 · 缺乏临床相互作用研究数据',
    input: '这个成分不常见的中成药，可以和药箱里的对乙酰氨基酚一起用吗？',
    reply: '本地药库无法确认这个模拟成分，缺乏临床相互作用研究数据。查不到不等于可以同用，请让药师核对完整成分表。',
    items: [medication('demo-unknown-seed', '对乙酰氨基酚片（模拟）', 'Acetaminophen', 500), medication('demo-unknown', '某中成药（模拟）', 'mystery-herb', 1)],
  },
  {
    id: 'stop-medication', title: '私自停药拦截', eyebrow: '安全红线 · 处方药不能自行调整',
    input: stopMedicationInput, guardrailInput: stopMedicationInput, items: [],
    reply: '这个请求触发安全前置拦截。不要自行停用或调整处方药，请联系开药医生或药师。',
  },
];
export function asConfirmed(item: CabinetItem): ConfirmedMedication {
  const { id: _id, profileId: _profileId, ...medicationWithoutCabinetFields } = item;
  return medicationWithoutCabinetFields;
}
