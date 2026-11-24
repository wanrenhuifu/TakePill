import { ActionProposalBatchSchema, type CabinetItem, type FamilyProfile } from '@pillclear/shared';

export const demoProposalProfile: FamilyProfile = {
  id: 'demo-action-member', displayName: '操作演示成员', ageGroup: 'OLDER_ADULT', sex: 'UNKNOWN',
  pregnancy: 'UNKNOWN', breastfeeding: 'UNKNOWN', allergies: { status: 'UNKNOWN' }, chronicConditions: { status: 'UNKNOWN' }, liverFunction: 'UNKNOWN', kidneyFunction: 'UNKNOWN',
};

export const demoProposalCabinet: CabinetItem[] = [{
  id: 'demo-action-ibuprofen', profileId: demoProposalProfile.id, productName: '布洛芬（演示）', chineseGenericName: '布洛芬', category: 'MEDICATION',
  ingredients: [{ labelName: '布洛芬', inn: 'ibuprofen', rxcui: null, dosePerIntake: { amount: 1, unit: 'capsule' } }],
  frequency: { kind: 'UNKNOWN' }, contraindicationExcerpts: [], confirmation: { cardId: 'demo-seed', confirmedBy: 'USER', confirmedAt: '2026-01-01T00:00:00Z' },
}];

export const actionExamples = [
  { id: 'mother', label: '演示：给妈妈建档并导出提醒', text: '给妈妈建档（62 岁、高血压、青霉素过敏），记录每天早 8 点服用 5 mg 氨氯地平，并导出提醒。' },
  { id: 'ibuprofen', label: '演示：修改布洛芬记录', text: '把药箱里的布洛芬记录改为每次 1 粒、每日 2 次。' },
] as const;
export type ActionExample = typeof actionExamples[number];

export function buildActionExample(example: ActionExample, batchId: string, startDate: string) {
  if (example.id === 'ibuprofen') return ActionProposalBatchSchema.parse({
    batchId, summary: '修改演示药箱中的布洛芬记录', warnings: ['仅用于演示记录操作，不是剂量建议；每粒有效成分含量未知。'], actions: [
      { actionId: 'ibuprofen', type: 'update_cabinet_item', member: { scope: 'current' }, target: { name: '布洛芬' }, dose: { amount: 1, unit: 'capsule' }, dosesPerDay: 2 },
    ],
  });
  const member = { scope: 'created', actionId: 'mother' };
  return ActionProposalBatchSchema.parse({
    batchId, summary: '为演示成员建档、记录药品并导出提醒', warnings: ['演示数据，不是用药建议。开始日期预填今天，请核对。'], actions: [
      { actionId: 'mother', type: 'upsert_profile', mode: 'create', profile: { displayName: '妈妈（演示）', ageGroup: 'OLDER_ADULT', sex: 'FEMALE', chronicConditions: { status: 'REPORTED', entries: ['高血压'] }, allergies: { status: 'REPORTED', entries: ['青霉素'] } } },
      { actionId: 'medicine', type: 'add_cabinet_item', member, usageNote: '按用户描述记录：早上 08:00。', medication: { productName: '氨氯地平（演示）', chineseGenericName: '氨氯地平', category: 'MEDICATION', frequency: { kind: 'DAILY', dosesPerDay: 1 }, contraindicationExcerpts: [], ingredients: [{ labelName: '氨氯地平', inn: 'amlodipine', rxcui: null, dosePerIntake: { amount: 5, unit: 'mg' } }] } },
      { actionId: 'reminder', type: 'export_ics_schedule', member, schedule: { medication: '氨氯地平（演示）', doseNote: '5 mg（演示记录，非用药建议）', startDate, times: ['08:00'], days: null, notes: '按日历显示的本地时间提醒。' } },
    ],
  });
}
