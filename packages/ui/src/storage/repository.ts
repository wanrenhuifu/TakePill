import {
  CabinetItemSchema, EntityIdSchema, FamilyProfileSchema, FsmStateSchema, LocalWorkspaceBackupSchema, NonBlankTextSchema, TimestampSchema,
  type CabinetItem, type FamilyProfile, type LocalWorkspaceBackup,
} from '@takepill/shared';
import { ChatOrchestrationSchema, demoProposalDb, GUEST_CHAT_OWNER, localDb, type ChatMessageRecord, type ConfigRecord } from './db';

async function requireProfile(profileId: string): Promise<void> {
  if (!(await localDb.profiles.get(profileId))) throw new Error('找不到该成员档案。');
}

const sessionMessages = (profileId: string, sessionId: string) =>
  localDb.chatMessages.where('[profileId+sessionId]').equals([profileId, sessionId]);

function validateSnapshot<T extends ChatMessageRecord>(message: T): T {
  const state = message.state === undefined ? undefined : FsmStateSchema.parse(message.state);
  const orchestration = message.orchestration === undefined ? undefined : ChatOrchestrationSchema.parse(message.orchestration);
  if (state && (state.profileId !== message.profileId || (state.status !== 'BLOCKED' && state.status !== 'COMPLETE' && state.phase !== 'CITED_EXPLANATION'))) {
    throw new Error('只能归档当前成员的检查结果。');
  }
  if (orchestration?.some(block => block.type === 'deterministic_result' && block.analysis.report.profileId !== message.profileId)) {
    throw new Error('只能归档当前成员的检查结果。');
  }
  return { ...message, ...(state ? { state } : {}), ...(orchestration ? { orchestration } : {}) };
}

async function appendSessionMessage(message: ChatMessageRecord & { sessionId: string }, options?: { create?: boolean }) {
  const { profileId, sessionId, createdAt } = message;
  if (EntityIdSchema.parse(sessionId) !== sessionId) throw new Error('无效的对话编号。');
  TimestampSchema.parse(createdAt);
  const validated = validateSnapshot(message);
  return localDb.transaction('rw', localDb.profiles, localDb.chatSessions, localDb.chatMessages, async () => {
    if (profileId !== GUEST_CHAT_OWNER) await requireProfile(profileId);
    const session = await localDb.chatSessions.get(sessionId);
    if (session && session.profileId !== profileId) throw new Error('找不到该成员的对话。');
    if (session) {
      if (options?.create) throw new Error('对话编号已被使用。');
      if (Date.parse(createdAt) > Date.parse(session.updatedAt)) await localDb.chatSessions.put({ ...session, updatedAt: createdAt });
    } else {
      if (!options?.create) throw new Error('对话已不存在。');
      const title = Array.from(message.content.trim().replace(/\s+/g, ' ')).slice(0, 36).join('') || '新对话';
      await localDb.chatSessions.add({ id: sessionId, profileId, title, createdAt, updatedAt: createdAt });
    }
    return localDb.chatMessages.add(validated);
  });
}

export const repository = {
  profiles: {
    list: () => localDb.profiles.toArray(),
    save: async (profile: FamilyProfile) => {
      const validated = FamilyProfileSchema.parse(profile);
      if (validated.id === GUEST_CHAT_OWNER) throw new Error('此成员编号为系统保留。');
      return localDb.profiles.put(validated);
    },
    remove: async (id: string) => {
      if (id === GUEST_CHAT_OWNER) throw new Error('找不到该成员档案。');
      await localDb.transaction('rw', [localDb.profiles, localDb.cabinetItems, localDb.chatMessages, localDb.chatSessions, localDb.actionProposals], async () => {
        await localDb.cabinetItems.where('profileId').equals(id).delete();
        await localDb.chatMessages.where('profileId').equals(id).delete();
        await localDb.chatSessions.where('profileId').equals(id).delete();
        // A receipt can expose the deleted member's intake, profile or schedule even when another member owns it.
        await localDb.actionProposals.filter(proposal => proposal.ownerId === id || proposal.receipt?.memberIds.includes(id) === true).delete();
        await localDb.profiles.delete(id);
      });
    },
  },
  cabinet: {
    list: (profileId: string) => localDb.cabinetItems.where('profileId').equals(profileId).toArray(),
    save: async (item: CabinetItem) => {
      const validated = CabinetItemSchema.parse(item);
      return localDb.transaction('rw', localDb.profiles, localDb.cabinetItems, async () => {
        await requireProfile(validated.profileId);
        const existing = await localDb.cabinetItems.get(validated.id);
        if (existing && existing.profileId !== validated.profileId) throw new Error('这条药品记录属于其他成员。');
        return localDb.cabinetItems.put(validated);
      });
    },
    remove: async (id: string, profileId?: string) => {
      if (!profileId) throw new Error('删除药品记录时必须指定所属成员。');
      const itemId = EntityIdSchema.parse(id);
      await localDb.transaction('rw', localDb.cabinetItems, async () => {
        const item = await localDb.cabinetItems.get(itemId);
        if (!item) return;
        if (item.profileId !== profileId) throw new Error('这条药品记录属于其他成员。');
        await localDb.cabinetItems.delete(itemId);
      });
    },
  },
  chat: {
    list: (profileId: string) => localDb.chatMessages.where('profileId').equals(profileId)
      .filter(message => message.profileId !== GUEST_CHAT_OWNER).sortBy('createdAt'),
    append: async (message: ChatMessageRecord) => {
      if (message.profileId === GUEST_CHAT_OWNER) throw new Error('找不到该成员档案。');
      if (message.sessionId !== undefined) return appendSessionMessage({ ...message, sessionId: message.sessionId });
      return localDb.transaction('rw', localDb.profiles, localDb.chatMessages, async () => {
        await requireProfile(message.profileId);
        return localDb.chatMessages.add(validateSnapshot(message));
      });
    },
  },
  sessions: {
    list: async (profileId: string) => (await localDb.chatSessions.where('profileId').equals(profileId).toArray())
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.id.localeCompare(b.id)),
    messages: (profileId: string, sessionId: string) => localDb.transaction('r', localDb.chatSessions, localDb.chatMessages, async () => {
      if ((await localDb.chatSessions.get(sessionId))?.profileId !== profileId) return [];
      return (await sessionMessages(profileId, sessionId).toArray())
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.id ?? 0) - (b.id ?? 0));
    }),
    append: appendSessionMessage,
    rename: async (profileId: string, sessionId: string, title: string) => {
      const validated = NonBlankTextSchema.parse(title);
      await localDb.transaction('rw', localDb.chatSessions, async () => {
        const session = await localDb.chatSessions.get(sessionId);
        if (!session || session.profileId !== profileId) throw new Error('找不到该成员的对话。');
        await localDb.chatSessions.put({ ...session, title: validated });
      });
    },
    remove: async (profileId: string, sessionId: string) => {
      await localDb.transaction('rw', localDb.chatSessions, localDb.chatMessages, localDb.actionProposals, async () => {
        const session = await localDb.chatSessions.get(sessionId);
        if (!session) return;
        if (session.profileId !== profileId) throw new Error('找不到该成员的对话。');
        const ownerId = profileId === GUEST_CHAT_OWNER ? null : profileId;
        await sessionMessages(profileId, sessionId).delete();
        await localDb.actionProposals.where('sessionId').equals(sessionId).filter(proposal => proposal.ownerId === ownerId).delete();
        await localDb.chatSessions.delete(sessionId);
      });
    },
  },
  config: {
    read: async <T>(key: string): Promise<T | undefined> => (await localDb.appConfig.get(key))?.value as T | undefined,
    write: (key: string, value: unknown) => localDb.appConfig.put({ key, value, updatedAt: new Date().toISOString() } satisfies ConfigRecord),
    remove: (key: string) => localDb.appConfig.delete(key),
  },
};

export function listProfiles(): Promise<FamilyProfile[]> {
  return repository.profiles.list();
}

export async function saveProfile(profile: FamilyProfile): Promise<void> {
  await repository.profiles.save(profile);
}

export function removeProfile(profileId: string): Promise<void> {
  return repository.profiles.remove(profileId);
}

export async function exportLocalBackup(exportedAt = new Date().toISOString()): Promise<LocalWorkspaceBackup> {
  return localDb.transaction('r', localDb.profiles, localDb.cabinetItems, async () => {
    const [profiles, cabinetItems] = await Promise.all([localDb.profiles.toArray(), localDb.cabinetItems.toArray()]);
    return LocalWorkspaceBackupSchema.parse({ version: 1, exportedAt, profiles, cabinetItems });
  });
}

export async function restoreLocalBackup(
  raw: unknown,
  mode: 'merge' | 'replace' = 'replace',
): Promise<{ readonly profiles: number; readonly cabinetItems: number }> {
  const backup = LocalWorkspaceBackupSchema.parse(raw);
  await localDb.transaction('rw', [localDb.profiles, localDb.cabinetItems, localDb.chatMessages, localDb.chatSessions, localDb.actionProposals], async () => {
    if (mode === 'replace') {
      await Promise.all([
        localDb.cabinetItems.clear(),
        localDb.chatMessages.clear(),
        localDb.chatSessions.clear(),
        localDb.actionProposals.clear(),
        localDb.profiles.clear(),
      ]);
    }
    for (const profile of backup.profiles) await localDb.profiles.put(profile);
    if (mode === 'merge') {
      for (const item of backup.cabinetItems) {
        const existing = await localDb.cabinetItems.get(item.id);
        if (existing && existing.profileId !== item.profileId) {
          throw new Error(`备份中的药品记录 ${item.id} 与现有其他成员记录冲突，已回滚本次合并导入。`);
        }
      }
    }
    for (const item of backup.cabinetItems) await localDb.cabinetItems.put(item);
  });
  return { profiles: backup.profiles.length, cabinetItems: backup.cabinetItems.length };
}

export async function clearAllLocalData(options: { readonly includeSettings?: boolean } = {}): Promise<void> {
  await localDb.transaction('rw', [localDb.profiles, localDb.cabinetItems, localDb.chatMessages, localDb.chatSessions, localDb.actionProposals, localDb.appConfig], async () => {
    await Promise.all([
      localDb.cabinetItems.clear(),
      localDb.chatMessages.clear(),
      localDb.chatSessions.clear(),
      localDb.actionProposals.clear(),
      localDb.profiles.clear(),
      ...(options.includeSettings ? [localDb.appConfig.clear()] : []),
    ]);
  });
  await demoProposalDb.transaction('rw', [demoProposalDb.profiles, demoProposalDb.cabinetItems, demoProposalDb.actionProposals], async () => {
    await Promise.all([
      demoProposalDb.cabinetItems.clear(),
      demoProposalDb.actionProposals.clear(),
      demoProposalDb.profiles.clear(),
    ]);
  });
}
