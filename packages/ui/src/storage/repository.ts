import { CabinetItemSchema, EntityIdSchema, FamilyProfileSchema, type CabinetItem, type FamilyProfile } from '@pillclear/shared';
import { localDb, type ChatMessageRecord, type ConfigRecord } from './db';

async function requireProfile(profileId: string): Promise<void> {
  if (!(await localDb.profiles.get(profileId))) throw new Error('找不到该成员档案。');
}

export const repository = {
  profiles: {
    list: () => localDb.profiles.toArray(),
    save: async (profile: FamilyProfile) => localDb.profiles.put(FamilyProfileSchema.parse(profile)),
    remove: (id: string) => localDb.profiles.delete(id),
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
    list: (profileId: string) => localDb.chatMessages.where('profileId').equals(profileId).sortBy('createdAt'),
    append: async (message: ChatMessageRecord) => localDb.transaction('rw', localDb.profiles, localDb.chatMessages, async () => {
      await requireProfile(message.profileId);
      return localDb.chatMessages.add(message);
    }),
  },
  config: {
    read: async <T>(key: string): Promise<T | undefined> => (await localDb.appConfig.get(key))?.value as T | undefined,
    write: (key: string, value: unknown) => localDb.appConfig.put({ key, value, updatedAt: new Date().toISOString() } satisfies ConfigRecord),
    remove: (key: string) => localDb.appConfig.delete(key),
  },
};
