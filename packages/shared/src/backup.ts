import { z } from 'zod';
import { FamilyProfileSchema, TimestampSchema } from './identity';
import { CabinetItemSchema } from './medication';

/**
 * Local data backup schema for profiles and cabinet items only.
 * Never embeds BYOK API keys or remote credentials.
 */
export const LocalWorkspaceBackupSchema = z.strictObject({
  version: z.literal(1),
  exportedAt: TimestampSchema,
  profiles: z.array(FamilyProfileSchema),
  cabinetItems: z.array(CabinetItemSchema),
}).superRefine(({ profiles, cabinetItems }, ctx) => {
  const profileIds = new Set<string>();
  for (const [index, profile] of profiles.entries()) {
    if (profile.id === '__takepill_guest__') {
      ctx.addIssue({ code: 'custom', path: ['profiles', index, 'id'], message: '备份不能包含系统保留成员编号' });
    }
    if (profileIds.has(profile.id)) {
      ctx.addIssue({ code: 'custom', path: ['profiles', index, 'id'], message: '成员编号不能重复' });
    }
    profileIds.add(profile.id);
  }
  const itemIds = new Set<string>();
  for (const [index, item] of cabinetItems.entries()) {
    if (itemIds.has(item.id)) {
      ctx.addIssue({ code: 'custom', path: ['cabinetItems', index, 'id'], message: '药品条目编号不能重复' });
    }
    if (!profileIds.has(item.profileId)) {
      ctx.addIssue({ code: 'custom', path: ['cabinetItems', index, 'profileId'], message: '药品条目缺少对应的成员档案' });
    }
    itemIds.add(item.id);
  }
});

export type LocalWorkspaceBackup = z.infer<typeof LocalWorkspaceBackupSchema>;
