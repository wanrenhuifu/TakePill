import Dexie from 'dexie';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CabinetItem, FamilyProfile } from '@takepill/shared';
import type { ChatMessageRecord } from '../src/storage/db';
import { useAppStore } from '../src/state/useAppStore';
import { repository } from '../src/storage/repository';

const db = vi.hoisted(() => ({
  profiles: { get: vi.fn(), put: vi.fn() },
  cabinetItems: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
  transaction: vi.fn((_mode, ...tablesAndTask) => tablesAndTask.at(-1)()),
}));
vi.mock('../src/storage/db', async (importOriginal) => ({ ...await importOriginal<typeof import('../src/storage/db')>(), localDb: db }));

const first: FamilyProfile = {
  id: 'a', displayName: '成员 A', ageGroup: 'ADULT', sex: 'UNKNOWN', pregnancy: 'UNKNOWN', breastfeeding: 'UNKNOWN',
  allergies: { status: 'UNKNOWN' }, chronicConditions: { status: 'UNKNOWN' }, liverFunction: 'UNKNOWN', kidneyFunction: 'UNKNOWN',
};
const second: FamilyProfile = { ...first, id: 'b', displayName: '成员 B' };
const item: CabinetItem = {
  id: 'item1', profileId: 'a', productName: '示例药品', chineseGenericName: null, category: 'UNKNOWN',
  frequency: { kind: 'UNKNOWN' }, contraindicationExcerpts: [], ingredients: [],
  confirmation: { cardId: 'card1', confirmedBy: 'USER', confirmedAt: '2026-11-24T00:00:00Z' },
};
const message: ChatMessageRecord = { profileId: 'a', role: 'user', content: '示例对话', createdAt: '2026-11-24T00:00:00Z' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => { resolve = complete; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  db.profiles.get.mockResolvedValue(first);
  db.cabinetItems.get.mockResolvedValue(undefined);
  useAppStore.setState({ ...useAppStore.getInitialState(), profiles: [first, second] });
});

// Stub only Dexie's I/O: assertions here exercise the real repository checks.
describe('local repository validation', () => {
  it('validates profile and medicine contracts before writing', async () => {
    await expect(repository.profiles.save({ ...first, displayName: '  ' })).rejects.toThrow();
    await expect(repository.cabinet.save({ ...item, productName: null })).rejects.toThrow();
    expect(db.profiles.put).not.toHaveBeenCalled();
    expect(db.cabinetItems.put).not.toHaveBeenCalled();
    await repository.profiles.save({ ...first, displayName: '  成员 A  ' });
    expect(db.profiles.put).toHaveBeenCalledWith(first);
  });

  it('does not create a cabinet item without a profile or overwrite another member’s item', async () => {
    db.profiles.get.mockResolvedValueOnce(undefined);
    await expect(repository.cabinet.save(item)).rejects.toThrow();
    db.cabinetItems.get.mockResolvedValueOnce({ ...item, profileId: 'b' });
    await expect(repository.cabinet.save(item)).rejects.toThrow();
    expect(db.cabinetItems.put).not.toHaveBeenCalled();
  });

  it('requires the matching owner to delete a cabinet item', async () => {
    db.cabinetItems.get.mockResolvedValue(item);
    await expect(repository.cabinet.remove(item.id)).rejects.toThrow();
    await expect(repository.cabinet.remove(item.id, 'b')).rejects.toThrow();
    expect(db.cabinetItems.delete).not.toHaveBeenCalled();
    await repository.cabinet.remove(item.id, 'a');
    expect(db.cabinetItems.delete).toHaveBeenCalledWith(item.id);
  });
});

describe('member-scoped state', () => {
  it('clears the previous view immediately and ignores a late member load', async () => {
    const slowCabinet = deferred<CabinetItem[]>();
    const slowChat = deferred<ChatMessageRecord[]>();
    const bItem = { ...item, profileId: 'b' };
    const bMessage = { ...message, profileId: 'b' };
    vi.spyOn(repository.cabinet, 'list').mockImplementation((id) => Dexie.Promise.resolve(id === 'a' ? slowCabinet.promise : [bItem]));
    vi.spyOn(repository.chat, 'list').mockImplementation((id) => Dexie.Promise.resolve(id === 'a' ? slowChat.promise : [bMessage]));
    const loadingA = useAppStore.getState().selectProfile('a');
    useAppStore.setState({ notice: '旧提示' });
    const loadingB = useAppStore.getState().selectProfile('b');
    expect(useAppStore.getState()).toMatchObject({ activeProfileId: 'b', cabinet: [], chat: [], analysis: null, notice: null, loading: true });
    await loadingB;
    slowCabinet.resolve([item]);
    slowChat.resolve([message]);
    await loadingA;
    expect(useAppStore.getState()).toMatchObject({ activeProfileId: 'b', cabinet: [bItem], chat: [bMessage], loading: false });
  });

  it('does not publish a stale chat write failure after switching away and back', async () => {
    let rejectWrite!: (error: Error) => void;
    const writing = new Promise<number>((_resolve, reject) => { rejectWrite = reject; });
    vi.spyOn(repository.cabinet, 'list').mockResolvedValue([]);
    vi.spyOn(repository.chat, 'list').mockResolvedValue([]);
    const append = vi.spyOn(repository.chat, 'append').mockReturnValue(writing);
    await useAppStore.getState().selectProfile('a');
    const epochA = useAppStore.getState().profileEpoch;
    const failed = expect(useAppStore.getState().appendChat(message)).rejects.toThrow('write failed');
    await useAppStore.getState().selectProfile('b');
    await expect(useAppStore.getState().appendChat(message)).rejects.toThrow();
    await expect(useAppStore.getState().saveCabinetItem(item)).rejects.toThrow();
    const returnToA = useAppStore.getState().selectProfile('a');
    expect(useAppStore.getState().profileEpoch).toBeGreaterThan(epochA);
    rejectWrite(new Error('write failed'));
    await failed;
    await returnToA;
    expect(append).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState()).toMatchObject({ chat: [], storageError: null, loading: false });
  });

  it('invalidates in-flight analysis when the current profile is edited', async () => {
    vi.spyOn(repository.cabinet, 'list').mockResolvedValue([item]);
    vi.spyOn(repository.chat, 'list').mockResolvedValue([message]);
    await useAppStore.getState().selectProfile('a');
    const epoch = useAppStore.getState().profileEpoch;
    await useAppStore.getState().saveProfile({ ...first, allergies: { status: 'REPORTED', entries: ['示例成分'] } });
    expect(useAppStore.getState().profileEpoch).toBeGreaterThan(epoch);
    expect(useAppStore.getState()).toMatchObject({ activeProfileId: 'a', cabinet: [item], chat: [message], analysis: null, loading: false });
  });

  it('reports member read errors and allows retry', async () => {
    vi.spyOn(repository.cabinet, 'list').mockRejectedValueOnce(new Error('read failed')).mockResolvedValue([item]);
    vi.spyOn(repository.chat, 'list').mockResolvedValue([message]);
    await useAppStore.getState().selectProfile('a');
    expect(useAppStore.getState()).toMatchObject({ cabinet: [], chat: [], loading: false, storageError: expect.any(String) });
    await useAppStore.getState().selectProfile('a');
    expect(useAppStore.getState()).toMatchObject({ cabinet: [item], chat: [message], loading: false, storageError: null });
  });
});
