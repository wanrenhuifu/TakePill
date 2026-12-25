import { analyzeCabinetAudit, type DatabaseReader } from '@takepill/core/browser';
import {
  ActionProposalBatchSchema, CabinetItemSchema, CalendarScheduleSchema, EntityIdSchema, FamilyProfileSchema, TimestampSchema,
  type ActionProposal, type ActionProposalBatch, type CabinetItem, type CalendarSchedule, type FamilyProfile,
} from '@takepill/shared';
import { demoProposalDb, GUEST_CHAT_OWNER, localDb, type TakePillDb } from './db';

interface OwnerSnapshot { profile: FamilyProfile; cabinet: CabinetItem[] }

export interface ProposalRecord {
  batch: ActionProposalBatch;
  ownerId: string | null;
  scope: 'formal' | 'demo';
  status: 'pending' | 'executed' | 'cancelled';
  createdAt: string;
  sessionId?: string;
  /** Optional synthetic demo context; staged by save, committed only by confirmation. */
  demoSeed?: OwnerSnapshot;
  receipt?: { executedAt: string; selectedActionIds: string[]; memberIds: string[] };
  schedules?: CalendarSchedule[];
}

export interface StoredProposal extends ProposalRecord {
  visibleTo: string[];
  basis?: OwnerSnapshot & { seedOnConfirm: boolean };
}

interface MemberChange { profile: FamilyProfile; before: CabinetItem[]; after: CabinetItem[] }
export interface ProposalExecutionResult {
  record: ProposalRecord;
  members: MemberChange[];
  schedules: CalendarSchedule[];
  alreadyHandled: boolean;
}

function database(scope: ProposalRecord['scope']): TakePillDb {
  if (scope === 'demo') return demoProposalDb;
  if (scope === 'formal') return localDb;
  throw new Error('无法识别操作提议所属的空间。');
}
const visibilityKey = (owner: string | null) => owner === null ? 'guest' : `member:${owner}`;

function publicRecord({ basis: _basis, visibleTo: _visibleTo, ...record }: StoredProposal): ProposalRecord {
  return record;
}

function sameData(left: unknown, right: unknown): boolean {
  const canonical = (value: unknown) => JSON.stringify(value, (_key, part: unknown) =>
    part && typeof part === 'object' && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => a.localeCompare(b)))
      : part);
  return canonical(left) === canonical(right);
}

function sortedCabinet(cabinet: CabinetItem[]): CabinetItem[] {
  return [...cabinet].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

const readCabinet = (db: TakePillDb, ownerId: string) => db.cabinetItems.where('profileId').equals(ownerId).toArray();

function sameRecord(stored: StoredProposal, record: ProposalRecord): boolean {
  return stored.ownerId === record.ownerId && stored.scope === record.scope && stored.createdAt === record.createdAt && stored.sessionId === record.sessionId;
}

export async function saveProposal(record: ProposalRecord): Promise<ProposalRecord> {
  const db = database(record.scope);
  const batch = ActionProposalBatchSchema.parse(record.batch);
  const createdAt = TimestampSchema.parse(record.createdAt);
  if (record.status !== 'pending' || record.receipt !== undefined || record.schedules !== undefined ||
      (record.ownerId !== null && EntityIdSchema.parse(record.ownerId) !== record.ownerId)) {
    throw new Error('只能保存新的待确认操作提议。');
  }
  let seed: OwnerSnapshot | undefined;
  if (record.demoSeed) {
    const profile = FamilyProfileSchema.parse(record.demoSeed.profile);
    const cabinet = record.demoSeed.cabinet.map(item => CabinetItemSchema.parse(item));
    if (record.scope !== 'demo' || profile.id !== record.ownerId || cabinet.some(item => item.profileId !== profile.id) ||
        new Set(cabinet.map(item => item.id)).size !== cabinet.length) throw new Error('演示药箱与提议所属成员不匹配。');
    seed = { profile, cabinet: sortedCabinet(cabinet) };
  }
  const { ownerId, scope } = record;
  return db.transaction('rw', db.actionProposals, db.profiles, db.cabinetItems, db.chatSessions, async () => {
    if (record.sessionId !== undefined && (scope !== 'formal' ||
        (await db.chatSessions.get(record.sessionId))?.profileId !== (ownerId ?? GUEST_CHAT_OWNER))) {
      throw new Error('原对话已不存在，请重新生成操作提议。');
    }
    const existing = await db.actionProposals.get(batch.batchId);
    if (existing) {
      if (!sameRecord(existing, record) || !sameBatchTargets(existing.batch, batch) ||
          (existing.status === 'pending' && !sameData(existing.batch, batch))) {
        throw new Error('操作提议编号已被使用。');
      }
      return publicRecord(existing);
    }
    const pending: StoredProposal = { batch, createdAt, ownerId, scope, status: 'pending', visibleTo: [visibilityKey(ownerId)], ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }) };
    if (ownerId !== null) {
      const profile = await db.profiles.get(ownerId);
      if (profile) pending.basis = { profile, cabinet: sortedCabinet(await readCabinet(db, ownerId)), seedOnConfirm: false };
      else if (seed) pending.basis = { ...seed, seedOnConfirm: true };
      else throw new Error('找不到提议所属的成员，请重新生成。');
    }
    await db.actionProposals.add(pending);
    return publicRecord(pending);
  });
}

export async function listProposals(ownerId: string | null, scope: ProposalRecord['scope']): Promise<ProposalRecord[]> {
  const records = await database(scope).actionProposals.where('visibleTo').equals(visibilityKey(ownerId)).toArray();
  return records.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).map(publicRecord);
}

async function requireProposal(db: TakePillDb, record: ProposalRecord): Promise<StoredProposal> {
  const stored = await db.actionProposals.get(record.batch.batchId);
  if (!stored || !sameRecord(stored, record) || !sameBatchTargets(stored.batch, record.batch)) {
    throw new Error('找不到属于该成员的操作提议。');
  }
  return stored;
}

export async function cancelProposal(record: ProposalRecord): Promise<ProposalRecord> {
  const db = database(record.scope);
  return db.transaction('rw', db.actionProposals, async () => {
    const stored = await requireProposal(db, record);
    if (stored.status !== 'pending') return publicRecord(stored);
    const cancelled: StoredProposal = { ...publicRecord(stored), visibleTo: stored.visibleTo, status: 'cancelled' };
    await db.actionProposals.put(cancelled);
    return publicRecord(cancelled);
  });
}

function sameActionTarget(original: ActionProposal, edited: ActionProposal): boolean {
  if (original.actionId !== edited.actionId || original.type !== edited.type) return false;
  if (original.type === 'upsert_profile') return edited.type === 'upsert_profile' && original.mode === edited.mode;
  return 'member' in edited && sameData(original.member, edited.member) &&
    (!('target' in original) || ('target' in edited && sameData(original.target, edited.target))) &&
    (original.type !== 'update_cabinet_item' || (edited.type === 'update_cabinet_item' && original.ingredient === edited.ingredient));
}

function sameBatchTargets(original: ActionProposalBatch, edited: ActionProposalBatch): boolean {
  return original.batchId === edited.batchId && original.actions.length === edited.actions.length &&
    original.actions.every((action, index) => sameActionTarget(action, edited.actions[index]!));
}

function selectedActions(original: ActionProposalBatch, edited: ActionProposalBatch): ActionProposal[] {
  if (!sameBatchTargets(original, edited)) {
    throw new Error('确认操作不能更换动作、类型或目标，请重新生成提议。');
  }
  const selected = edited.actions.filter(action => action.selected);
  if (selected.length === 0) throw new Error('请至少勾选一项操作。');
  return selected;
}

const unknownProfile: Omit<FamilyProfile, 'id' | 'displayName'> = {
  ageGroup: 'UNKNOWN', sex: 'UNKNOWN', pregnancy: 'UNKNOWN', breastfeeding: 'UNKNOWN',
  allergies: { status: 'UNKNOWN' }, chronicConditions: { status: 'UNKNOWN' }, liverFunction: 'UNKNOWN', kidneyFunction: 'UNKNOWN',
};

function stageMember(profile: FamilyProfile, before: CabinetItem[], create: boolean, seed = false) {
  return { profile, before, items: new Map(before.map(item => [item.id, item])), create, seed };
}

function normalizedName(value: string | null | undefined): string | undefined {
  return value?.normalize('NFKC').trim().toLowerCase();
}

type ItemEdit = Extract<ActionProposal, { type: 'update_cabinet_item' | 'remove_cabinet_item' }>;
function resolveTarget(before: CabinetItem[], target: ItemEdit['target']): CabinetItem {
  const name = normalizedName(target.name);
  const matched = before.filter(item => (!target.itemId || item.id === target.itemId) &&
    (!name || [item.productName, item.chineseGenericName].some(candidate => normalizedName(candidate) === name)));
  if (matched.length !== 1) throw new Error('找不到唯一匹配的原药箱条目，请核对后重新生成提议。');
  return matched[0]!;
}

function applyItemEdit(item: CabinetItem, edit: Extract<ItemEdit, { type: 'update_cabinet_item' }>): CabinetItem {
  let ingredients = item.ingredients;
  if (edit.dose !== undefined) {
    const name = normalizedName(edit.ingredient);
    const matches = ingredients.map((ingredient, index) => ({ ingredient, index })).filter(({ ingredient }) =>
      !name || [ingredient.labelName, ingredient.inn, ingredient.rxcui].some(value => normalizedName(value) === name));
    if (matches.length !== 1) throw new Error('修改成分剂量时必须指定唯一匹配的成分。');
    ingredients = ingredients.map((ingredient, index) => index === matches[0]!.index ? { ...ingredient, dosePerIntake: edit.dose! } : ingredient);
  }
  const frequency = edit.dosesPerDay === undefined ? item.frequency : edit.dosesPerDay === null
    ? { kind: 'UNKNOWN' } : { kind: 'DAILY', dosesPerDay: edit.dosesPerDay };
  const expiryDate = edit.expiryDate === undefined ? item.expiryDate : edit.expiryDate;
  return CabinetItemSchema.parse({ ...item, ingredients, frequency, ...(expiryDate !== undefined ? { expiryDate } : {}) });
}

function checkSchedule(profile: FamilyProfile, cabinet: CabinetItem[], schedule: CalendarSchedule, reader?: DatabaseReader | null) {
  if (!reader || profile.ageGroup === 'UNKNOWN' || profile.allergies.status === 'UNKNOWN' || profile.chronicConditions.status === 'UNKNOWN' ||
      [profile.liverFunction, profile.kidneyFunction, profile.pregnancy, profile.breastfeeding].includes('UNKNOWN')) {
    throw new Error('药库或成员资料不完整，不能生成日程。取消勾选日历后可单独记录用药。');
  }
  const matches = cabinet.filter(item => item.status === 'ACTIVE' && [item.productName, item.chineseGenericName].includes(schedule.medication));
  const target = matches.length === 1 ? matches[0] : undefined;
  if (!target || target.frequency.kind !== 'DAILY' || target.frequency.dosesPerDay !== schedule.times.length ||
      target.usageNote !== schedule.doseNote || schedule.notes !== null) throw new Error('日程与已核对的在用药、频次或用量备注不一致，请重新核对。');
  const { report } = analyzeCabinetAudit({ profileId: profile.id, profile, cabinet }, reader);
  if (report.overallRisk !== 'LOW_SAFE' || !report.dailyDoses.length || report.dailyDoses.some(d => d.status !== 'WITHIN_LIMIT')) {
    throw new Error('尚未获得足够证据支持日程，请向医生或药师核对。取消勾选日历后仍可单独记录。');
  }
}

export async function recheckSchedules(record: ProposalRecord, reader: DatabaseReader | null): Promise<CalendarSchedule[]> {
  if (record.scope !== 'formal' || !record.ownerId) throw new Error('无法核对日程所属成员。');
  const db = database(record.scope);
  const ownerId = record.ownerId;
  return db.transaction('r', db.actionProposals, db.profiles, db.cabinetItems, async () => {
    const stored = await requireProposal(db, record);
    const member = await db.profiles.get(ownerId);
    if (!member || stored.status !== 'executed' || !stored.schedules?.length || stored.receipt?.memberIds.length !== 1 || stored.receipt.memberIds[0] !== ownerId) throw new Error('请重新核对日程并确认。');
    const cabinet = await readCabinet(db, ownerId);
    return stored.schedules.map(raw => {
      const schedule = CalendarScheduleSchema.parse(raw);
      checkSchedule(member, cabinet, schedule, reader);
      return schedule;
    });
  });
}

export async function executeProposal(record: ProposalRecord, editedBatch: ActionProposalBatch, reader?: DatabaseReader | null): Promise<ProposalExecutionResult> {
  const db = database(record.scope);
  return db.transaction('rw', db.actionProposals, db.profiles, db.cabinetItems, async () => {
    const stored = await requireProposal(db, record);
    if (stored.status !== 'pending') return { record: publicRecord(stored), members: [], schedules: [], alreadyHandled: true };
    const batch = ActionProposalBatchSchema.parse(editedBatch);
    const actions = selectedActions(stored.batch, batch);
    const executedAt = new Date().toISOString();
    const schedules: CalendarSchedule[] = [];
    const created = new Map<string, ReturnType<typeof stageMember>>();
    for (const action of actions) {
      if (action.type !== 'upsert_profile' || action.mode !== 'create') continue;
      const profile = FamilyProfileSchema.parse({ ...unknownProfile, ...action.profile, id: `member-${crypto.randomUUID()}` });
      created.set(action.actionId, stageMember(profile, [], true));
    }

    const needsOwner = actions.some(action => action.type === 'upsert_profile' ? action.mode === 'update' : action.member.scope === 'current');
    let owner: ReturnType<typeof stageMember> | undefined;
    if (needsOwner) {
      const { basis, ownerId } = stored;
      if (!basis || ownerId === null) throw new Error('这项操作需要选定一位现有成员。');
      const profile = await db.profiles.get(ownerId);
      const cabinet = sortedCabinet(await readCabinet(db, ownerId));
      const stale = basis.seedOnConfirm ? profile !== undefined || cabinet.length > 0
        : !sameData(profile, basis.profile) || !sameData(cabinet, basis.cabinet);
      if (stale) throw new Error('成员档案或药箱已变化，请重新生成提议后确认。');
      owner = stageMember(basis.profile, basis.cabinet, basis.seedOnConfirm, basis.seedOnConfirm);
    }

    // Stage all selected payloads before writing; target lookup uses the frozen cabinet,
    // while successive edits use the staged item so they cannot overwrite earlier edits.
    for (const action of actions) {
      if (action.type === 'upsert_profile' && action.mode === 'create') continue;
      const member = action.type === 'upsert_profile' || action.member.scope === 'current'
        ? owner : created.get(action.member.actionId);
      if (!member) throw new Error('请先勾选这项操作依赖的建档动作。');
      switch (action.type) {
        case 'upsert_profile':
          member.profile = FamilyProfileSchema.parse({ ...member.profile, ...action.profile });
          break;
        case 'add_cabinet_item': {
          const item = CabinetItemSchema.parse({ ...action.medication,
            source: action.source ?? 'UNKNOWN', specification: action.specification, route: action.route, confidence: action.confidence,
            ...(action.expiryDate !== undefined ? { expiryDate: action.expiryDate } : {}),
            updatedAt: executedAt, id: `item-${crypto.randomUUID()}`, profileId: member.profile.id,
            ...(action.usageNote === null ? {} : { usageNote: action.usageNote }),
            confirmation: { cardId: `proposal-${batch.batchId}-${action.actionId}`, confirmedBy: 'USER', confirmedAt: executedAt } });
          if (member.items.has(item.id) || member.before.some(row => row.id === item.id)) throw new Error('药箱条目编号已被使用。');
          member.items.set(item.id, item);
          break;
        }
        case 'update_cabinet_item':
        case 'remove_cabinet_item': {
          const { id } = resolveTarget(member.before, action.target);
          const item = member.items.get(id);
          if (!item) throw new Error('该药箱条目已在本批次中移除。');
          if (action.type === 'remove_cabinet_item') member.items.delete(id);
          else member.items.set(id, applyItemEdit(item, action));
          break;
        }
        case 'export_ics_schedule':
          schedules.push(CalendarScheduleSchema.parse(action.schedule));
          break;
      }
    }

    if (schedules.length) {
      if (record.scope !== 'formal' || !owner || created.size) throw new Error('不能为演示或未独立核对的成员导出日程。请取消勾选日历后单独记录。');
      for (const schedule of schedules) checkSchedule(owner.profile, [...owner.items.values()], schedule, reader);
    }
    const staged = [...created.values(), ...(owner ? [owner] : [])];
    for (const member of staged) {
      if (member.create) await db.profiles.add(member.profile);
      else if (!sameData(member.profile, stored.basis?.profile)) await db.profiles.put(member.profile);
    }
    for (const member of staged) {
      const before = new Map(member.before.map(item => [item.id, item]));
      if (member.seed) {
        // Existing ownership takes precedence even over unused seed rows.
        for (const item of member.before) {
          if (await db.cabinetItems.get(item.id)) throw new Error('演示药箱条目编号已被使用。');
        }
      }
      for (const item of member.items.values()) {
        if (member.seed || !before.has(item.id)) await db.cabinetItems.add(item);
        else if (!sameData(item, before.get(item.id))) await db.cabinetItems.put(item);
      }
      if (!member.seed) {
        for (const id of before.keys()) if (!member.items.has(id)) await db.cabinetItems.delete(id);
      }
    }

    const members = staged.map(({ profile, before, items }) => ({ profile, before, after: sortedCabinet([...items.values()]) }));
    const memberIds = members.map(member => member.profile.id);
    const finished: StoredProposal = {
      ...publicRecord(stored), batch, status: 'executed', schedules,
      visibleTo: [...new Set([...stored.visibleTo, ...memberIds.map(visibilityKey)])],
      receipt: { executedAt, selectedActionIds: actions.map(action => action.actionId), memberIds },
    };
    await db.actionProposals.put(finished);
    return { record: publicRecord(finished), members, schedules, alreadyHandled: false };
  });
}
