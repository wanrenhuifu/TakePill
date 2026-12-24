import { create } from 'zustand';
import { FamilyProfileSchema, type AnalysisResult, type CabinetItem, type ConflictReport, type EvidencePack, type FamilyProfile, type RiskLevel } from '@takepill/shared';
import type { ChatMessageRecord } from '../storage/db';
import { repository } from '../storage/repository';

export type UiTab = 'audit' | 'quick-check' | 'chat' | 'schedule' | 'handoff' | 'settings';
export interface UiAnalysis {
  report: ConflictReport;
  evidence: EvidencePack;
  warnings: readonly string[];
  aiSupplementaryFindings?: AnalysisResult['aiSupplementaryFindings'];
  effectiveOverallRisk?: RiskLevel;
}
export interface AppState {
  profiles: FamilyProfile[];
  cabinet: CabinetItem[];
  chat: ChatMessageRecord[];
  activeProfileId: string | null;
  /** Changes when a new member context starts, including A → B → A. */
  profileEpoch: number;
  tab: UiTab;
  analysis: UiAnalysis | null;
  loading: boolean;
  notice: string | null;
  storageError: string | null;
  setTab: (tab: UiTab) => void;
  load: (preferredProfileId?: string) => Promise<void>;
  refreshCabinet: () => Promise<void>;
  selectProfile: (id: string) => Promise<void>;
  saveProfile: (profile: FamilyProfile) => Promise<void>;
  removeProfile: (id: string) => Promise<void>;
  saveCabinetItem: (item: CabinetItem) => Promise<void>;
  removeCabinetItem: (id: string) => Promise<void>;
  appendChat: (message: ChatMessageRecord) => Promise<void>;
  setAnalysis: (analysis: UiAnalysis | null) => void;
  setNotice: (notice: string | null) => void;
}

export const useAppStore = create<AppState>((set, get) => {
  const memberTasks = new Map<string, Promise<void>>();
  let profileTasks = Promise.resolve();
  let loadRequest = 0;
  let refreshRequest = 0;

  const isCurrent = (id: string, epoch: number) => {
    const state = get();
    return state.activeProfileId === id && state.profileEpoch === epoch;
  };

  // Keep writes and their readbacks ordered for the same member, without blocking other members.
  function forMember(id: string, task: () => Promise<void>): Promise<void> {
    const previous = memberTasks.get(id);
    const next = previous ? previous.then(task, task) : task();
    memberTasks.set(id, next);
    const release = () => { if (memberTasks.get(id) === next) memberTasks.delete(id); };
    void next.then(release, release);
    return next;
  }

  function withProfiles(task: () => Promise<void>): Promise<void> {
    const next = profileTasks.then(task);
    profileTasks = next.then(() => undefined, () => undefined);
    return next;
  }

  function activate(id: string | null): Promise<void> {
    const epoch = get().profileEpoch + 1;
    set({ activeProfileId: id, profileEpoch: epoch, cabinet: [], chat: [], analysis: null, notice: null, storageError: null, loading: id !== null });
    if (id === null) return Promise.resolve();
    return forMember(id, async () => {
      if (!isCurrent(id, epoch)) return;
      try {
        const [cabinet, chat] = await Promise.all([repository.cabinet.list(id), repository.chat.list(id)]);
        if (isCurrent(id, epoch)) set({ cabinet, chat, loading: false });
      } catch {
        if (isCurrent(id, epoch)) set({ storageError: '无法读取该成员的本地记录，请重试。', loading: false });
      }
    });
  }

  async function updateMember(field: 'cabinet' | 'chat', write: (id: string) => Promise<unknown>, owner?: string): Promise<void> {
    const { activeProfileId: id, profileEpoch: epoch } = get();
    if (!id || (owner !== undefined && owner !== id)) throw new Error('这条记录不属于当前成员，请重新核对。');
    return forMember(id, async () => {
      let committed = false;
      try {
        await write(id);
        committed = true;
        if (!isCurrent(id, epoch)) return;
        if (field === 'cabinet') {
          set({ analysis: null });
          const cabinet = await repository.cabinet.list(id);
          if (isCurrent(id, epoch)) set({ cabinet, storageError: null });
        } else {
          const chat = await repository.chat.list(id);
          if (isCurrent(id, epoch)) set({ chat, storageError: null });
        }
      } catch (error) {
        if (isCurrent(id, epoch)) {
          if (committed) {
            set(field === 'cabinet'
              ? { cabinet: [], storageError: '药箱已保存，但无法重新读取，请重试读取。' }
              : { chat: [], storageError: '对话已保存，但无法重新读取，请重试读取。' });
          } else {
            set({ storageError: field === 'cabinet' ? '无法更新本地药箱，请重试。' : '无法更新本地对话记录，请重试。' });
          }
        }
        if (!committed) throw error;
      }
    });
  }

  return {
    profiles: [], cabinet: [], chat: [], activeProfileId: null, profileEpoch: 0,
    tab: 'audit', analysis: null, loading: false, notice: null, storageError: null,
    setTab: (tab) => set({ tab }),
    load: async (preferredProfileId) => {
      const request = ++loadRequest;
      const startEpoch = get().profileEpoch;
      set({ loading: true, storageError: null });
      let memberLoad: Promise<void> | undefined;
      try {
        await withProfiles(async () => {
          if (request !== loadRequest) return;
          const profiles = await repository.profiles.list();
          if (request !== loadRequest) return;
          set({ profiles });
          if (get().profileEpoch !== startEpoch) return;
          const active = profiles.find(({ id }) => id === preferredProfileId) ?? profiles.find(({ id }) => id === get().activeProfileId);
          memberLoad = activate(active?.id ?? profiles[0]?.id ?? null);
        });
        await memberLoad;
      } catch {
        if (request === loadRequest && get().profileEpoch === startEpoch) {
          set({ loading: false, storageError: '无法读取本地成员档案，请重试。' });
        }
      }
    },
    refreshCabinet: async () => {
      const request = ++refreshRequest;
      const startEpoch = get().profileEpoch;
      set({ loading: true, analysis: null, storageError: null });
      let memberLoad: Promise<void> | undefined;
      try {
        await withProfiles(async () => {
          if (request !== refreshRequest) return;
          const profiles = await repository.profiles.list();
          if (request !== refreshRequest) return;
          set({ profiles });
          // The member may have switched while reading profiles. Never restore the old selection.
          const { activeProfileId: id, profileEpoch: epoch } = get();
          if (id === null) {
            set({ loading: false });
            return;
          }
          if (!profiles.some((profile) => profile.id === id)) {
            memberLoad = activate(profiles[0]?.id ?? null);
            return;
          }
          set({ loading: true, analysis: null });
          const current = () => request === refreshRequest && isCurrent(id, epoch);
          memberLoad = forMember(id, async () => {
            if (!current()) return;
            try {
              const cabinet = await repository.cabinet.list(id);
              if (current()) set({ cabinet, analysis: null, loading: false, storageError: null });
            } catch {
              if (current()) set({ cabinet: [], analysis: null, loading: false, storageError: '无法重新读取本地药箱，请重试读取。' });
            }
          });
        });
        await memberLoad;
      } catch {
        if (request === refreshRequest && get().profileEpoch === startEpoch) {
          set({ loading: false, storageError: '无法重新读取本地成员档案，请重试读取。' });
        }
      }
    },
    selectProfile: async (id) => {
      if (!get().profiles.some((profile) => profile.id === id)) return;
      if (get().activeProfileId !== id || get().storageError) await activate(id);
    },
    saveProfile: async (profile) => {
      const validated = FamilyProfileSchema.parse(profile);
      let memberLoad: Promise<void> | undefined;
      await withProfiles(async () => {
        await repository.profiles.save(validated);
        const { profiles, activeProfileId } = get();
        const updated = profiles.some(({ id }) => id === validated.id)
          ? profiles.map((existing) => existing.id === validated.id ? validated : existing)
          : [...profiles, validated];
        set({ profiles: updated });
        if (activeProfileId === null || activeProfileId === validated.id) memberLoad = activate(validated.id);
      });
      await memberLoad;
    },
    removeProfile: async (id) => {
      let memberLoad: Promise<void> | undefined;
      await forMember(id, () => withProfiles(async () => {
        await repository.profiles.remove(id);
        const { profiles, activeProfileId } = get();
        const remaining = profiles.filter((profile) => profile.id !== id);
        set({ profiles: remaining });
        if (activeProfileId === id) memberLoad = activate(remaining[0]?.id ?? null);
      }));
      await memberLoad;
    },
    saveCabinetItem: (item) => updateMember('cabinet', () => repository.cabinet.save(item), item.profileId),
    removeCabinetItem: (id) => updateMember('cabinet', (profileId) => repository.cabinet.remove(id, profileId)),
    appendChat: (message) => updateMember('chat', () => repository.chat.append(message), message.profileId),
    setAnalysis: (analysis) => {
      if (!analysis || (analysis.report.profileId === get().activeProfileId && !get().loading)) set({ analysis });
    },
    setNotice: (notice) => set({ notice }),
  };
});

export const riskLabel: Record<RiskLevel, string> = { HIGH: '高风险', MODERATE: '需注意', LOW_SAFE: '库内无冲突', UNKNOWN: '资料不足' };
