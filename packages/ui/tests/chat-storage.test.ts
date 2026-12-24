import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useChatHistory } from '../src/state/useChatHistory';
import type { AnalysisResult, FamilyProfile, FsmState } from '@takepill/shared';
import { GUEST_CHAT_OWNER, type ChatMessageRecord } from '../src/storage/db';
import { clearAllLocalData, exportLocalBackup, listProfiles, removeProfile, repository, restoreLocalBackup, saveProfile } from '../src/storage/repository';

const storage = vi.hoisted(() => {
  type Row = Record<string, unknown>;
  type Predicate = (row: Row) => boolean;
  interface Collection {
    filter(predicate: Predicate): Collection;
    toArray(): Promise<Row[]>;
    sortBy(key: string): Promise<Row[]>;
    modify(change: (row: Row) => void): Promise<void>;
    delete(): Promise<void>;
  }

  function makeTable(keyPath: string) {
    const rows = new Map<unknown, Row>();
    const keyOf = (row: Row) => keyPath.split('.').reduce<unknown>((value, key) => (value as Row)[key], row);
    const entries = (matches: Predicate) => [...rows].filter(([, row]) => matches(row));
    const collection = (matches: Predicate): Collection => ({
      filter: (predicate: Predicate) => collection(row => matches(row) && predicate(row)),
      toArray: async () => entries(matches).map(([, row]) => structuredClone(row)),
      sortBy: async (key: string) => entries(matches).map(([, row]) => structuredClone(row))
        .sort((a, b) => String(a[key]).localeCompare(String(b[key]))),
      modify: async (change: (row: Row) => void) => { for (const [, row] of entries(matches)) change(row); },
      delete: async () => { for (const [key] of entries(matches)) rows.delete(key); },
    });
    const table = {
      rows,
      get: async (key: unknown) => structuredClone(rows.get(key)),
      put: async (row: Row) => { const key = keyOf(row); rows.set(key, structuredClone(row)); return key; },
      add: async (row: Row) => {
        const key = keyOf(row) ?? rows.size + 1;
        if (rows.has(key)) throw new Error('duplicate key');
        rows.set(key, structuredClone(keyPath === 'id' ? { ...row, id: key } : row));
        return key;
      },
      bulkAdd: async (items: Row[]): Promise<void> => { for (const row of items) await table.add(row); },
      toArray: async () => [...rows.values()].map(row => structuredClone(row)),
      clear: async () => { rows.clear(); },
      delete: async (key: unknown) => { rows.delete(key); },
      filter: (matches: Predicate) => collection(matches),
      toCollection: () => collection(() => true),
      where: (index: string) => ({ equals: (key: unknown) => collection(row => Array.isArray(key)
        ? index.slice(1, -1).split('+').every((field, i) => row[field] === key[i]) : row[index] === key) }),
    };
    return table;
  }
  type Table = ReturnType<typeof makeTable>;
  class DexieStub {
    tables = new Map<string, Table>();
    upgrades = new Map<number, (tx: { table: (name: string) => Table }) => Promise<void>>();
    constructor(name: string) { if (name === 'takepill-local') state.db = this; }
    version(number: number) {
      return { stores: (schemas: Record<string, string>) => {
        for (const [name, schema] of Object.entries(schemas)) {
          if (!this.tables.has(name)) {
            const table = makeTable(schema.split(',')[0]!.replace('++', ''));
            this.tables.set(name, table);
            Object.assign(this, { [name]: table });
          }
        }
        return { upgrade: (callback: (tx: { table: (name: string) => Table }) => Promise<void>) => this.upgrades.set(number, callback) };
      } };
    }
    table = (name: string) => this.tables.get(name)!;
    async transaction<T>(_mode: string, ...args: unknown[]): Promise<T> {
      const run = args.pop() as () => Promise<T>;
      const tables = args.flat() as Table[];
      const snapshots = tables.map(table => structuredClone(table.rows));
      try { return await run(); }
      catch (error) {
        tables.forEach((table, i) => {
          table.rows.clear();
          for (const [key, row] of snapshots[i]!) table.rows.set(key, row);
        });
        throw error;
      }
    }
  }
  const state: { db?: DexieStub } = {};
  return { DexieStub, state };
});
vi.mock('dexie', () => ({ default: storage.DexieStub }));

const first: FamilyProfile = {
  id: 'a', displayName: '成员 A', ageGroup: 'ADULT', sex: 'UNKNOWN', pregnancy: 'UNKNOWN', breastfeeding: 'UNKNOWN',
  allergies: { status: 'UNKNOWN' }, chronicConditions: { status: 'UNKNOWN' }, liverFunction: 'UNKNOWN', kidneyFunction: 'UNKNOWN',
};
const second = { ...first, id: 'b', displayName: '成员 B' };
const early = '2026-11-24T00:00:00Z';
const late = '2026-11-25T00:00:00Z';
const message = (profileId: string, sessionId: string, createdAt = early): ChatMessageRecord & { sessionId: string } =>
  ({ profileId, sessionId, role: 'user', content: '检查用药', createdAt });
const db = () => storage.state.db!;

beforeEach(() => {
  vi.restoreAllMocks();
  for (const table of db().tables.values()) table.rows.clear();
});

describe('local chat storage', () => {
  it('migrates legacy rows into one historical session per member without replacing messages or proposals', async () => {
    const { sessionId: _a, ...a } = message(first.id, 'unused', late);
    const { sessionId: _b, ...b } = message(second.id, 'unused');
    await repository.profiles.save(first);
    await repository.profiles.save(second);
    const lateId = await repository.chat.append(a);
    const bId = await repository.chat.append(b);
    const earlyId = await repository.chat.append({ ...a, createdAt: early });
    const legacyProposal = { batch: { batchId: 'legacy' }, ownerId: first.id };
    await db().table('actionProposals').add(legacyProposal);
    await db().upgrades.get(3)!(db());
    const [aSession] = await repository.sessions.list(first.id);
    const [bSession] = await repository.sessions.list(second.id);
    expect(aSession).toMatchObject({ profileId: first.id, title: '历史对话', createdAt: early, updatedAt: late });
    expect(bSession).toMatchObject({ profileId: second.id, title: '历史对话', createdAt: early, updatedAt: early });
    expect((await repository.sessions.messages(first.id, aSession!.id)).map(row => row.id)).toEqual([earlyId, lateId]);
    expect((await repository.chat.list(second.id)).map(row => row.id)).toEqual([bId]);
    expect(await db().table('actionProposals').get('legacy')).toEqual(legacyProposal);
  });

  it('isolates members and guest; only first append creates a session', async () => {
    await repository.profiles.save(first);
    const a = message(first.id, 'a-session');
    const guest = message(GUEST_CHAT_OWNER, 'guest-session');
    await expect(repository.sessions.append(a)).rejects.toThrow();
    await repository.sessions.append(guest, { create: true });
    await expect(repository.chat.append(guest)).rejects.toThrow();
    expect(await repository.chat.list(GUEST_CHAT_OWNER)).toEqual([]);
    await repository.sessions.append(a, { create: true });
    await expect(repository.sessions.append(a, { create: true })).rejects.toThrow();
    await expect(repository.sessions.append({ ...a, profileId: second.id }, { create: true })).rejects.toThrow();
    await repository.sessions.append({ ...a, createdAt: late });
    await expect(repository.sessions.rename(GUEST_CHAT_OWNER, a.sessionId, '外部修改')).rejects.toThrow();
    await repository.sessions.rename(first.id, a.sessionId, ' 用药检查 ');
    expect(await repository.sessions.messages(GUEST_CHAT_OWNER, a.sessionId)).toEqual([]);
    expect(await repository.sessions.messages(first.id, guest.sessionId)).toEqual([]);
    expect(await repository.sessions.list(first.id)).toMatchObject([{ title: '用药检查', updatedAt: late }]);
    expect(await repository.sessions.list(GUEST_CHAT_OWNER)).toMatchObject([{ id: guest.sessionId }]);
    await repository.sessions.remove(first.id, a.sessionId);
    await expect(repository.sessions.append(a)).rejects.toThrow();
    expect(await repository.sessions.list(first.id)).toEqual([]);
  });

  it('persists optional orchestration blocks without copying proposal batches', async () => {
    await repository.profiles.save(first);
    const a = message(first.id, 'a-session');
    const analysis: AnalysisResult = {
      report: { profileId: first.id, calculatedAt: late, overallRisk: 'UNKNOWN', findings: [], dailyDoses: [] },
      evidence: { items: [] },
    };
    await repository.sessions.append({ ...a, role: 'assistant', content: '已生成提案。', orchestration: [
      { type: 'trace', phase: 'POST_VALIDATION', status: 'COMPLETE', label: '已完成' },
      { type: 'assistant_text', text: '已生成提案。' },
      { type: 'deterministic_result', status: 'CITED_EXPLANATION', analysis },
      { type: 'proposal_refs', batchIds: ['batch-1'] },
    ] }, { create: true });
    const [stored] = await repository.sessions.messages(first.id, 'a-session');
    expect(stored?.orchestration).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'proposal_refs', batchIds: ['batch-1'] }),
    ]));
    expect(stored).not.toHaveProperty('batch');
    expect(stored?.orchestration?.[2]).not.toHaveProperty('warnings');
    const block = { type: 'deterministic_result', status: 'COMPLETE', analysis, warnings: ['DailyMed 查询超时', 'MCP 未连接'] } as const;
    await repository.sessions.append({ ...a, role: 'assistant', orchestration: [{ ...block, warnings: [...block.warnings] }] });
    expect((await repository.sessions.messages(first.id, a.sessionId))[1]?.orchestration).toEqual([block]);
    await expect(repository.sessions.append({ ...a, orchestration: [{ ...block, warnings: ['  '] }] })).rejects.toThrow();
  });

  it('persists read-only snapshots from the owning member, but not pending state or foreign reports', async () => {
    await repository.profiles.save(first);
    const a = message(first.id, 'a-session');
    const blocked: FsmState = {
      runId: 'blocked-run', profileId: first.id, phase: 'PRE_GUARDRAIL', status: 'BLOCKED', risk: 'HIGH',
      reason: 'PRESCRIPTION_REQUEST', guidance: '请咨询医生。', warnings: [],
    };
    await expect(repository.sessions.append({ ...a, state: { ...blocked, profileId: second.id } }, { create: true })).rejects.toThrow();
    await expect(repository.sessions.append({ ...a, state: {
      runId: 'pending-run', profileId: first.id, phase: 'EXTRACTION_AND_CONFIRMATION', status: 'RUNNING', warnings: [],
    } }, { create: true })).rejects.toThrow();
    await repository.sessions.append({ ...a, role: 'assistant', state: blocked }, { create: true });
    expect(await repository.sessions.messages(first.id, a.sessionId)).toMatchObject([{ state: blocked }]);
  });

  it('removes only matching session proposals and restores everything if deletion fails', async () => {
    await repository.profiles.save(first);
    const guest = message(GUEST_CHAT_OWNER, 'guest-session');
    await repository.sessions.append(guest, { create: true });
    const proposals = db().table('actionProposals');
    await proposals.add({ batch: { batchId: 'guest-draft' }, ownerId: null, sessionId: guest.sessionId });
    await proposals.add({ batch: { batchId: 'other-owner' }, ownerId: first.id, sessionId: guest.sessionId });
    await proposals.add({ batch: { batchId: 'unlinked' }, ownerId: null });
    vi.spyOn(db().table('chatSessions'), 'delete').mockRejectedValueOnce(new Error('delete failed'));
    await expect(repository.sessions.remove(GUEST_CHAT_OWNER, guest.sessionId)).rejects.toThrow('delete failed');
    expect(await proposals.get('guest-draft')).toBeDefined();
    expect(await repository.sessions.messages(GUEST_CHAT_OWNER, guest.sessionId)).toHaveLength(1);
    await repository.sessions.remove(GUEST_CHAT_OWNER, guest.sessionId);
    expect(await proposals.get('guest-draft')).toBeUndefined();
    expect(await proposals.get('other-owner')).toBeDefined();
    expect(await proposals.get('unlinked')).toBeDefined();
    expect(await repository.sessions.messages(GUEST_CHAT_OWNER, guest.sessionId)).toEqual([]);
  });

  it('cascades deleted-member data and receipts exposing them without removing unrelated data', async () => {
    await repository.profiles.save(first);
    await repository.profiles.save(second);
    await repository.sessions.append(message(first.id, 'a-session'), { create: true });
    await repository.sessions.append(message(second.id, 'b-session'), { create: true });
    await db().table('cabinetItems').add({ id: 'a-cabinet', profileId: first.id });
    await db().table('cabinetItems').add({ id: 'b-cabinet', profileId: second.id });
    const proposals = db().table('actionProposals');
    await proposals.add({ batch: { batchId: 'a-draft' }, ownerId: first.id });
    await proposals.add({ batch: { batchId: 'guest-receipt' }, ownerId: null, receipt: { memberIds: [first.id] } });
    await proposals.add({ batch: { batchId: 'b-receipt' }, ownerId: second.id, receipt: { memberIds: [second.id] } });
    await repository.profiles.remove(first.id);
    expect(await db().table('profiles').get(first.id)).toBeUndefined();
    expect(await repository.cabinet.list(first.id)).toEqual([]);
    expect(await repository.chat.list(first.id)).toEqual([]);
    expect(await repository.sessions.list(first.id)).toEqual([]);
    expect(await proposals.get('a-draft')).toBeUndefined();
    expect(await proposals.get('guest-receipt')).toBeUndefined();
    expect(await repository.cabinet.list(second.id)).toHaveLength(1);
    expect(await repository.sessions.messages(second.id, 'b-session')).toHaveLength(1);
    expect(await proposals.get('b-receipt')).toBeDefined();
  });

  it('exports, validates, restores, and clears local member backups without API keys', async () => {
    await saveProfile(first);
    await saveProfile(second);
    expect((await listProfiles()).map((p) => p.id).sort()).toEqual(['a', 'b']);

    await repository.cabinet.save({
      id: 'cab-1',
      profileId: first.id,
      productName: '测试药品',
      chineseGenericName: null,
      category: 'MEDICATION',
      frequency: { kind: 'UNKNOWN' },
      contraindicationExcerpts: [],
      ingredients: [{ labelName: 'acetaminophen', inn: 'acetaminophen', rxcui: null, dosePerIntake: null }],
      confirmation: { cardId: 'c1', confirmedBy: 'USER', confirmedAt: early },
    });
    await repository.config.write('byok', { apiKey: 'secret-never-exported' });

    const backup = await exportLocalBackup(late);
    expect(backup.profiles).toHaveLength(2);
    expect(backup.cabinetItems).toHaveLength(1);
    expect(JSON.stringify(backup)).not.toContain('secret-never-exported');

    await expect(restoreLocalBackup({ version: 1, exportedAt: late, profiles: [], cabinetItems: [{ id: 'bad' }] }, 'replace')).rejects.toThrow();
    expect(await listProfiles()).toHaveLength(2);

    await removeProfile(second.id);
    expect(await listProfiles()).toHaveLength(1);

    const restored = await restoreLocalBackup(backup, 'replace');
    expect(restored).toEqual({ profiles: 2, cabinetItems: 1 });
    expect(await listProfiles()).toHaveLength(2);

    await clearAllLocalData({ includeSettings: false });
    expect(await listProfiles()).toEqual([]);
    expect(await repository.config.read('byok')).toEqual({ apiKey: 'secret-never-exported' });

    await clearAllLocalData({ includeSettings: true });
    expect(await repository.config.read('byok')).toBeUndefined();
  });

  it('rolls back merge restore when a cabinet item id belongs to another member', async () => {
    await saveProfile(first);
    await saveProfile(second);
    const existingItem = {
      id: 'shared-item-id',
      profileId: first.id,
      productName: '成员一原有药品',
      chineseGenericName: null,
      category: 'MEDICATION' as const,
      frequency: { kind: 'UNKNOWN' as const },
      contraindicationExcerpts: [],
      ingredients: [{ labelName: 'acetaminophen', inn: 'acetaminophen', rxcui: null, dosePerIntake: null }],
      confirmation: { cardId: 'c1', confirmedBy: 'USER' as const, confirmedAt: early },
    };
    await repository.cabinet.save(existingItem);

    const conflictingBackup = {
      version: 1 as const,
      exportedAt: late,
      profiles: [{ ...second, displayName: '不应该写入的变更' }],
      cabinetItems: [{ ...existingItem, profileId: second.id, productName: '篡改归属药品' }],
    };

    await expect(restoreLocalBackup(conflictingBackup, 'merge')).rejects.toThrow('冲突');
    expect((await repository.cabinet.list(first.id))[0]?.productName).toBe('成员一原有药品');
    expect(await repository.cabinet.list(second.id)).toEqual([]);
    expect((await listProfiles()).find((p) => p.id === second.id)?.displayName).toBe(second.displayName);
  });

  it('performs zero IndexedDB writes when useChatHistory is disabled', async () => {
    await saveProfile(first);
    let result: { key: { owner: string; id: string }; saved: Promise<number | undefined> } | undefined;
    function Probe() {
      const history = useChatHistory(first.id, false);
      result = history.append({ role: 'user', content: '演示消息不得落盘' });
      return null;
    }
    renderToStaticMarkup(createElement(Probe));
    await result?.saved;
    expect(result?.key.id).toBe('');
    expect(await repository.sessions.list(first.id)).toEqual([]);
    expect(await db().table('chatMessages').toArray()).toEqual([]);
  });
});
