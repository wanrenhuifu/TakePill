import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionProposalBatchSchema, type CabinetItem, type FamilyProfile } from '@takepill/shared';
import { cancelProposal, executeProposal, listProposals, saveProposal, type ProposalRecord } from '../src/storage/action-proposals';

// Simulate serialized IndexedDB writes and rollback. fake-indexeddb is not installed.
const { local, demo } = vi.hoisted(() => {
  function table<T>(keyOf: (row: T) => string) {
    const rows = new Map<string, T>();
    return {
      rows,
      get: async (key: string) => structuredClone(rows.get(key)),
      add: async (row: T) => {
        const key = keyOf(row);
        if (rows.has(key)) throw new Error('Duplicate key');
        rows.set(key, structuredClone(row));
      },
      put: async (row: T) => { rows.set(keyOf(row), structuredClone(row)); },
      delete: async (key: string) => { rows.delete(key); },
      where: (index: keyof T) => ({ equals: (key: string) => ({ toArray: async () => structuredClone([...rows.values()].filter(row => {
        const value = row[index];
        return Array.isArray(value) ? value.includes(key) : value === key;
      })) }) }),
    };
  }
  function makeDb() {
    const profiles = table<FamilyProfile>(row => row.id);
    const cabinetItems = table<CabinetItem>(row => row.id);
    const actionProposals = table<ProposalRecord & { visibleTo: string[] }>(row => row.batch.batchId);
    const chatSessions = table<{ id: string; profileId: string }>(row => row.id);
    let queue: Promise<unknown> = Promise.resolve();
    return {
      profiles, cabinetItems, actionProposals, chatSessions,
      transaction<T>(_mode: 'rw', ...tablesAndTask: [...{ rows: Map<string, unknown> }[], () => Promise<T>]) {
        const task = tablesAndTask.pop() as () => Promise<T>;
        const tables = tablesAndTask as { rows: Map<string, unknown> }[];
        const result = queue.then(async () => {
          const snapshots = tables.map(({ rows }) => new Map(rows));
          try { return await task(); }
          catch (error) {
            tables.forEach(({ rows }, index) => {
              rows.clear();
              for (const [key, value] of snapshots[index]!) rows.set(key, value);
            });
            throw error;
          }
        });
        queue = result.catch(() => undefined);
        return result;
      },
      reset() { profiles.rows.clear(); cabinetItems.rows.clear(); actionProposals.rows.clear(); chatSessions.rows.clear(); },
    };
  }
  return { local: makeDb(), demo: makeDb() };
});
vi.mock('../src/storage/db', () => ({ localDb: local, demoProposalDb: demo }));

const alice: FamilyProfile = {
  id: 'alice', displayName: '甲', ageGroup: 'ADULT', sex: 'UNKNOWN', pregnancy: 'UNKNOWN', breastfeeding: 'UNKNOWN',
  allergies: { status: 'UNKNOWN' }, chronicConditions: { status: 'UNKNOWN' }, liverFunction: 'UNKNOWN', kidneyFunction: 'UNKNOWN',
};
const bob: FamilyProfile = { ...alice, id: 'bob', displayName: '乙' };
const timestamp = '2026-11-24T00:00:00Z';
const draft = {
  productName: '示例药品', chineseGenericName: null, category: 'MEDICATION',
  ingredients: [{ labelName: '示例成分', inn: null, rxcui: null, dosePerIntake: { amount: 1, unit: 'mg' } }],
  frequency: { kind: 'DAILY', dosesPerDay: 1 }, contraindicationExcerpts: [],
} as const;
const aliceItem: CabinetItem = {
  ...structuredClone(draft), ingredients: draft.ingredients.map(row => ({ ...row })), contraindicationExcerpts: [],
  id: 'medicine', profileId: alice.id, confirmation: { cardId: 'test-card', confirmedBy: 'USER', confirmedAt: timestamp },
};
const current = { scope: 'current' } as const;
const created = { scope: 'created', actionId: 'create' } as const;
const add = { actionId: 'add', type: 'add_cabinet_item', member: current, medication: draft, usageNote: '示例备注' };
const create = { actionId: 'create', type: 'upsert_profile', mode: 'create', profile: { displayName: '新成员' } };
const schedule = { medication: '示例药品', doseNote: '已确认的示例', startDate: '2026-11-24', times: ['09:00'], days: 2, notes: null };
const remind = { actionId: 'remind', type: 'export_ics_schedule', member: current, schedule };

function proposal(actions: unknown[], overrides: Partial<ProposalRecord> = {}): ProposalRecord {
  return { batch: ActionProposalBatchSchema.parse({ batchId: 'batch', summary: '提议', actions, warnings: [] }),
    ownerId: alice.id, scope: 'formal', status: 'pending', createdAt: timestamp, ...overrides };
}

beforeEach(async () => {
  vi.restoreAllMocks();
  local.reset();
  demo.reset();
  await local.profiles.add(alice);
  await local.profiles.add(bob);
  await local.cabinetItems.add(aliceItem);
});

describe('action proposals', () => {
  it('binds a pending card to its original conversation and rejects missing or foreign conversations', async () => {
    const draft = proposal([add], { sessionId: 'conversation' });
    await expect(saveProposal(draft)).rejects.toThrow('原对话');
    await local.chatSessions.add({ id: 'conversation', profileId: bob.id });
    await expect(saveProposal(draft)).rejects.toThrow('原对话');
    expect(local.cabinetItems.rows.size).toBe(1);
    await local.chatSessions.put({ id: 'conversation', profileId: alice.id });
    const saved = await saveProposal(draft);
    expect(saved.sessionId).toBe('conversation');
    expect(local.cabinetItems.rows.size).toBe(1);
    await expect(executeProposal({ ...saved, sessionId: 'foreign' }, saved.batch)).rejects.toThrow('找不到');
    await executeProposal(saved, saved.batch);
    expect(local.cabinetItems.rows.size).toBe(2);
  });
  it('keeps guest drafts isolated, creates dependencies first and shows receipts to an affected owner', async () => {
    const record = await saveProposal(proposal([{ ...add, member: created }, create, { ...remind, member: created }], { ownerId: null }));
    const guest = proposal([create], { ownerId: null });
    guest.batch.batchId = 'another-guest-draft';
    await saveProposal(guest);
    expect(await listProposals(null, 'formal')).toHaveLength(2);
    expect(await listProposals(alice.id, 'formal')).toEqual([]);
    expect(local.profiles.rows.size).toBe(2);
    expect(local.cabinetItems.rows.size).toBe(1);

    const missingDependency = ActionProposalBatchSchema.parse({ ...record.batch,
      actions: record.batch.actions.map(action => action.actionId === 'create' ? { ...action, selected: false } : action) });
    await expect(executeProposal(record, missingDependency)).rejects.toThrow('建档');
    const edited = ActionProposalBatchSchema.parse({ ...record.batch,
      actions: [{ ...add, member: created, usageNote: '用户修改的备注' }, create, { ...remind, member: created }] });
    await expect(executeProposal(record, edited)).rejects.toThrow('日程');
    expect(local.profiles.rows.size).toBe(2);
    const result = await executeProposal(record, { ...edited, actions: edited.actions.map(a => ({ ...a, selected: a.type !== 'export_ics_schedule' })) });
    const member = result.members[0]!;
    expect(result).toMatchObject({ alreadyHandled: false, schedules: [], record: {
      status: 'executed', schedules: [], receipt: { selectedActionIds: ['add', 'create'], memberIds: [member.profile.id] },
    } });
    expect(member).toMatchObject({ profile: { displayName: '新成员', ageGroup: 'UNKNOWN' }, before: [],
      after: [{ profileId: member.profile.id, usageNote: '用户修改的备注', confirmation: { confirmedBy: 'USER' } }] });
    expect(await listProposals(member.profile.id, 'formal')).toEqual([result.record]);
    expect(await listProposals(bob.id, 'formal')).toEqual([]);
  });

  it('serializes concurrent confirmations and does not return a fresh export on retry', async () => {
    const record = await saveProposal(proposal([add, remind]));
    await expect(executeProposal(record, record.batch)).rejects.toThrow('不能生成日程');
    expect(local.cabinetItems.rows.size).toBe(1);
    const facts = { ...record.batch, actions: record.batch.actions.map(a => ({ ...a, selected: a.type !== 'export_ics_schedule' })) };
    const [first, second] = await Promise.all([executeProposal(record, facts), executeProposal(record, facts)]);
    expect(first).toMatchObject({ alreadyHandled: false, schedules: [] });
    expect(second).toEqual({ record: first.record, members: [], schedules: [], alreadyHandled: true });
    expect(local.cabinetItems.rows.size).toBe(2);
    expect(await cancelProposal(record)).toEqual(first.record);
    expect(await saveProposal(record)).toEqual(first.record);
  });

  it('makes cancellation idempotent and prevents writes if cancellation wins', async () => {
    const record = await saveProposal(proposal([add]));
    const [cancelled, skipped] = await Promise.all([cancelProposal(record), executeProposal(record, record.batch)]);
    expect(cancelled.status).toBe('cancelled');
    expect(skipped).toEqual({ record: cancelled, members: [], schedules: [], alreadyHandled: true });
    expect(local.cabinetItems.rows.size).toBe(1);
  });

  it('rejects a caller changing owners or editing the saved target', async () => {
    const change = { actionId: 'edit', type: 'update_cabinet_item', member: current, target: { itemId: aliceItem.id }, dosesPerDay: 3 };
    const record = await saveProposal(proposal([change]));
    await expect(saveProposal({ ...record, ownerId: bob.id })).rejects.toThrow('编号');
    await expect(cancelProposal({ ...record, ownerId: bob.id })).rejects.toThrow('属于该成员');
    await expect(executeProposal({ ...record, ownerId: bob.id }, record.batch)).rejects.toThrow('属于该成员');
    const redirected = proposal([{ ...change, target: { name: aliceItem.productName } }]).batch;
    await expect(executeProposal(record, redirected)).rejects.toThrow('目标');
    expect(await local.cabinetItems.get(aliceItem.id)).toEqual(aliceItem);
  });

  it('rejects stale names and explicit IDs reassigned to another member', async () => {
    const remove = { actionId: 'remove', type: 'remove_cabinet_item', member: current, target: { name: aliceItem.productName } };
    const record = await saveProposal(proposal([remove]));
    await local.cabinetItems.put({ ...aliceItem, id: 'lookalike' });
    await expect(executeProposal(record, record.batch)).rejects.toThrow('已变化');
    await local.cabinetItems.delete('lookalike');
    await local.cabinetItems.put({ ...aliceItem, profileId: bob.id });
    await expect(executeProposal(record, record.batch)).rejects.toThrow('已变化');
    expect(await local.cabinetItems.get(aliceItem.id)).toMatchObject({ profileId: bob.id });
    expect((await listProposals(alice.id, 'formal'))[0]?.status).toBe('pending');
    await cancelProposal(record);
    const explicit = proposal([{ ...remove, target: { itemId: aliceItem.id } }]);
    explicit.batch.batchId = 'foreign-id';
    const second = await saveProposal(explicit);
    await expect(executeProposal(second, second.batch)).rejects.toThrow('唯一匹配');
  });

  it('requires an unambiguous name and permits explicit removal with an unchanged owner profile', async () => {
    const other = { ...aliceItem, id: 'lookalike' };
    await local.cabinetItems.add(other);
    const remove = { actionId: 'remove', type: 'remove_cabinet_item', member: current, target: { name: aliceItem.productName } };
    const nameOnly = await saveProposal(proposal([remove]));
    await expect(executeProposal(nameOnly, nameOnly.batch)).rejects.toThrow('唯一匹配');

    const exactDraft = proposal([{ ...remove, target: { ...remove.target, itemId: aliceItem.id } }]);
    exactDraft.batch.batchId = 'exact-item';
    const exact = await saveProposal(exactDraft);
    await local.profiles.put({ ...alice, displayName: '已改名' });
    await expect(executeProposal(exact, exact.batch)).rejects.toThrow('已变化');
    await local.profiles.put(alice);
    const result = await executeProposal(exact, exact.batch);
    expect(result.members[0]?.after).toEqual([other]);
    expect(await local.cabinetItems.get(aliceItem.id)).toBeUndefined();
  });

  it('merges staged dose and frequency edits and rolls back if writing the receipt fails', async () => {
    const change = { type: 'update_cabinet_item', member: current, target: { itemId: aliceItem.id } };
    const record = await saveProposal(proposal([
      { ...change, actionId: 'dose', dose: { amount: 2, unit: 'mg' }, ingredient: '示例成分' },
      { ...change, actionId: 'frequency', dosesPerDay: 3 },
      { actionId: 'profile', type: 'upsert_profile', mode: 'update', profile: { displayName: '更新后' } },
    ]));
    vi.spyOn(local.actionProposals, 'put').mockRejectedValueOnce(new Error('receipt write failed'));
    await expect(executeProposal(record, record.batch)).rejects.toThrow('receipt write failed');
    expect(await local.cabinetItems.get(aliceItem.id)).toEqual(aliceItem);
    expect(await local.profiles.get(alice.id)).toEqual(alice);
    expect((await listProposals(alice.id, 'formal'))[0]?.status).toBe('pending');
    const result = await executeProposal(record, record.batch);
    expect(result.members).toMatchObject([{ profile: { displayName: '更新后' }, before: [aliceItem], after: [{
      ingredients: [{ dosePerIntake: { amount: 2, unit: 'mg' } }], frequency: { kind: 'DAILY', dosesPerDay: 3 },
    }] }]);
  });

  it('never overwrites a colliding new item ID owned by another member', async () => {
    const id = '00000000-0000-4000-8000-000000000000';
    const existing = { ...aliceItem, id: `item-${id}`, profileId: bob.id };
    await local.cabinetItems.add(existing);
    vi.spyOn(crypto, 'randomUUID').mockReturnValue(id);
    const record = await saveProposal(proposal([create, add]));
    await expect(executeProposal(record, record.batch)).rejects.toThrow('Duplicate key');
    expect(local.profiles.rows.size).toBe(2);
    expect(await local.cabinetItems.get(existing.id)).toEqual(existing);
    expect((await listProposals(alice.id, 'formal'))[0]?.status).toBe('pending');
  });

  it('stages demo samples only at confirmation and uses saved demo context thereafter', async () => {
    const demoSeed = { profile: { ...alice, displayName: '演示甲' }, cabinet: [aliceItem] };
    await expect(saveProposal(proposal([add], { demoSeed }))).rejects.toThrow('演示');
    const record = await saveProposal(proposal([add, remind], { scope: 'demo', demoSeed }));
    expect(demo.profiles.rows.size).toBe(0);
    expect(demo.cabinetItems.rows.size).toBe(0);
    expect(await listProposals(alice.id, 'formal')).toEqual([]);
    await expect(executeProposal(record, record.batch)).rejects.toThrow('演示');
    const result = await executeProposal(record, { ...record.batch, actions: record.batch.actions.map(a => ({ ...a, selected: a.type !== 'export_ics_schedule' })) });
    expect(result.members[0]).toMatchObject({ profile: demoSeed.profile, before: [aliceItem] });
    expect(result.schedules).toEqual([]);
    expect(demo.cabinetItems.rows.size).toBe(2);
    expect(local.cabinetItems.rows.size).toBe(1);
    expect(await local.profiles.get(alice.id)).toEqual(alice);

    const next = proposal([add], { scope: 'demo', demoSeed: { profile: alice, cabinet: [] } });
    next.batch.batchId = 'next-demo';
    const saved = await saveProposal(next);
    const second = await executeProposal(saved, saved.batch);
    expect(second.members[0]?.profile).toEqual(demoSeed.profile);
    expect(second.members[0]?.before).toHaveLength(2);
  });

  it('does not seed or persist an incomplete schedule and cannot fall back to formal data', async () => {
    const draft = proposal([{ ...remind, schedule: { medication: '示例药品' } }], { scope: 'demo' });
    await expect(saveProposal(draft)).rejects.toThrow('找不到');
    const record = await saveProposal({ ...draft, demoSeed: { profile: alice, cabinet: [aliceItem] } });
    await expect(executeProposal(record, record.batch)).rejects.toThrow();
    expect(demo.profiles.rows.size).toBe(0);
    expect(demo.cabinetItems.rows.size).toBe(0);
    expect((await listProposals(alice.id, 'demo'))[0]).toMatchObject({ status: 'pending' });
  });
});
