export {
  asConfirmed,
  DEMO_PROFILE,
  DEMO_SCENARIOS as demoScenarios,
  runDemoScenario,
} from '@takepill/core/browser';

import { DEMO_PROFILE, type DemoScenario as LocalScenario } from '@takepill/core/browser';
export type DemoScenario = Omit<LocalScenario, 'id'> & { id: LocalScenario['id'] | 'warfarin-omega3' };

// Same synthetic pair as the deterministic supplement-omega3-warfarin case; new imports use physical CSV line numbers.
export const publicSupplementExample: DemoScenario = {
  id: 'warfarin-omega3', title: '华法林 + Omega-3', eyebrow: '药物与补充剂',
  input: '华法林和 Omega-3 补充剂之间有哪些需要核对的风险？（虚构样本，非用药建议）',
  reply: '请核对证据与资料缺口，不要根据示例调整用药。',
  items: [
    { name: '华法林', inn: 'Warfarin', amount: 3 },
    { name: 'Omega-3 补充剂', inn: 'Omega-3 Fatty Acids', amount: 1000 },
  ].map<DemoScenario['items'][number]>(({ name, inn, amount }, index) => ({
    id: 'demo-public-' + index, profileId: DEMO_PROFILE.id, productName: name + '（模拟）', chineseGenericName: null,
    category: index === 0 ? 'MEDICATION' : 'SUPPLEMENT', frequency: { kind: 'DAILY', dosesPerDay: 1 },
    contraindicationExcerpts: [], ingredients: [{ labelName: name, inn, rxcui: null, dosePerIntake: { amount, unit: 'mg' } }],
    confirmation: { cardId: 'demo-public-card-' + index, confirmedBy: 'USER', confirmedAt: '2026-12-12T00:00:00Z' },
  })),
};
