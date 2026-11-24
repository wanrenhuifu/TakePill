import { describe, expect, it } from 'vitest';
import { ActionProposalBatchSchema, CalendarScheduleSchema } from '../src';

const current = { scope: 'current' };
const created = { scope: 'created', actionId: 'profile' };
const schedule = { medication: '演示药品', doseNote: '以原记录为准', startDate: '2026-12-01', times: ['08:00', '20:00'], days: 7, notes: null };
const actions = [
  { type: 'upsert_profile', mode: 'create', actionId: 'profile', profile: { displayName: '演示成员', ageGroup: 'OLDER_ADULT' } },
  { type: 'add_cabinet_item', actionId: 'add', member: created, usageNote: '备注', medication: { productName: '模拟条目', chineseGenericName: null, category: 'UNKNOWN', ingredients: [], frequency: { kind: 'UNKNOWN' }, contraindicationExcerpts: [] } },
  { type: 'update_cabinet_item', actionId: 'edit', member: current, target: { name: '示例' }, dosesPerDay: 2 },
  { type: 'remove_cabinet_item', actionId: 'remove', member: current, target: { itemId: 'item-1' }, selected: false },
  { type: 'export_ics_schedule', actionId: 'export', member: created, schedule },
];
const batch = { batchId: 'local-batch', summary: '待核对操作', actions, warnings: ['剂量未知'] };

describe('ActionProposalBatchSchema', () => {
  it('accepts all five variants, defaults selected to true and preserves explicitly unselected actions', () => {
    expect(ActionProposalBatchSchema.parse(batch).actions.map(action => action.selected)).toEqual([true, true, true, false, true]);
  });
  it('rejects duplicate IDs, missing dependencies, unknown action types and extra fields', () => {
    for (const variants of [[actions[0], actions[0]], [actions[1]], [{ ...actions[2], type: 'execute' }], [{ ...actions[2], profileId: 'other' }]]) {
      expect(ActionProposalBatchSchema.safeParse({ ...batch, actions: variants }).success).toBe(false);
    }
  });
  it('allows an incomplete draft but not an incomplete executable schedule', () => {
    expect(ActionProposalBatchSchema.safeParse({ ...batch, actions: [{ ...actions[4], member: current, schedule: {} }] }).success).toBe(true);
    expect(CalendarScheduleSchema.safeParse({}).success).toBe(false);
    for (const invalid of [{ startDate: '2026-02-30' }, { times: ['24:00'] }, { times: ['08:00', '08:00'] }, { days: 0 }]) {
      expect(CalendarScheduleSchema.safeParse({ ...schedule, ...invalid }).success).toBe(false);
    }
  });
});
