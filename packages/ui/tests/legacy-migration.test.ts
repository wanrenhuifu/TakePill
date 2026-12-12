import Dexie from 'dexie';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GUEST_CHAT_OWNER } from '../src/storage/db';
import { copyLegacyDatabase, LEGACY_DEMO_DB_NAME, LEGACY_LOCAL_DB_NAME, migrateLegacyStorage, readDemoSessionId, type MigrationDatabase, type MigrationTable } from '../src/storage/legacy-migration';

type Row = Record<string, unknown>;

class FakeTable implements MigrationTable {
  public rows: Row[] = [];
  public constructor(private readonly failOnWrite = false) {}
  public async count(): Promise<number> { return this.rows.length; }
  public async toArray(): Promise<Row[]> { return this.rows.map(row => structuredClone(row)); }
  public async bulkPut(items: Row[]): Promise<unknown> {
    if (this.failOnWrite) throw new Error('write failed');
    this.rows.push(...items.map(item => structuredClone(item)));
    return undefined;
  }
  public async clear(): Promise<void> { this.rows = []; }
}

class FakeDatabase implements MigrationDatabase {
  public readonly tables = new Map<string, FakeTable>();
  public deleted = false;
  public constructor(private readonly failOnTable?: string) {}
  public table(name: string): FakeTable {
    let table = this.tables.get(name);
    if (!table) {
      table = new FakeTable(name === this.failOnTable);
      this.tables.set(name, table);
    }
    return table;
  }
  public async delete(): Promise<void> { this.deleted = true; }
}

describe('legacy PillClear database migration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('does not probe family data until the restored demo is exited', async () => {
    const getItem = vi.fn().mockReturnValue('demo-member');
    vi.stubGlobal('sessionStorage', { getItem });
    const exists = vi.spyOn(Dexie, 'exists').mockResolvedValue(false);

    await migrateLegacyStorage(readDemoSessionId() ? 'demo' : 'all');
    expect(getItem).toHaveBeenCalledWith('takepill-action-demo');
    expect(exists.mock.calls).toEqual([[LEGACY_DEMO_DB_NAME]]);

    getItem.mockReturnValue(null);
    exists.mockClear();
    await migrateLegacyStorage(readDemoSessionId() ? 'demo' : 'all');
    expect(exists.mock.calls).toEqual([[LEGACY_LOCAL_DB_NAME], [LEGACY_DEMO_DB_NAME]]);
  });

  it('copies every store, remaps the old guest owner and deletes the legacy database', async () => {
    const legacy = new FakeDatabase();
    const target = new FakeDatabase();
    legacy.table('profiles').rows.push({ id: 'member-1', displayName: '妈妈' });
    legacy.table('cabinetItems').rows.push({ id: 'item-1', profileId: 'member-1' });
    legacy.table('chatSessions').rows.push({ id: 'session-1', profileId: '__pillclear_guest__' });
    legacy.table('chatMessages').rows.push({
      id: 1,
      profileId: '__pillclear_guest__',
      content: '旧对话',
      state: { profileId: '__pillclear_guest__' },
      orchestration: [{ type: 'deterministic_result', analysis: { report: { profileId: '__pillclear_guest__' } } }],
    });
    legacy.table('appConfig').rows.push({ key: 'model', value: { name: 'demo' } });
    legacy.table('actionProposals').rows.push({ 'batch.batchId': 'batch-1', visibleTo: ['member-1'] });

    await expect(copyLegacyDatabase(legacy, target)).resolves.toBe(true);

    expect(target.table('profiles').rows).toEqual([{ id: 'member-1', displayName: '妈妈' }]);
    expect(target.table('cabinetItems').rows).toEqual([{ id: 'item-1', profileId: 'member-1' }]);
    expect(target.table('appConfig').rows).toEqual([{ key: 'model', value: { name: 'demo' } }]);
    expect(target.table('actionProposals').rows).toEqual([{ 'batch.batchId': 'batch-1', visibleTo: ['member-1'] }]);

    const [message] = target.table('chatMessages').rows;
    expect(message!.profileId).toBe(GUEST_CHAT_OWNER);
    expect((message!.state as Row).profileId).toBe(GUEST_CHAT_OWNER);
    expect(message!.orchestration).toEqual([
      { type: 'deterministic_result', analysis: { report: { profileId: GUEST_CHAT_OWNER } } },
    ]);
    expect(target.table('chatSessions').rows[0]!.profileId).toBe(GUEST_CHAT_OWNER);
    expect(legacy.deleted).toBe(true);
  });

  it('leaves both databases untouched when the current database already has any data', async () => {
    const legacy = new FakeDatabase();
    const target = new FakeDatabase();
    legacy.table('profiles').rows.push({ id: 'old-member' });
    target.table('appConfig').rows.push({ key: 'downloadedAt', value: '2026-11-24' });

    await expect(copyLegacyDatabase(legacy, target)).resolves.toBe(false);

    expect(target.table('appConfig').rows).toEqual([{ key: 'downloadedAt', value: '2026-11-24' }]);
    expect(target.table('profiles').rows).toEqual([]);
    expect(legacy.deleted).toBe(false);
  });

  it('rolls back partial writes and keeps the legacy database when a copy fails', async () => {
    const legacy = new FakeDatabase();
    const target = new FakeDatabase('chatMessages');
    legacy.table('profiles').rows.push({ id: 'member-1' });
    legacy.table('chatMessages').rows.push({ id: 1, profileId: 'member-1' });

    await expect(copyLegacyDatabase(legacy, target)).rejects.toThrow('write failed');

    expect(target.table('profiles').rows).toEqual([]);
    expect(target.table('chatMessages').rows).toEqual([]);
    expect(legacy.deleted).toBe(false);
  });
});
