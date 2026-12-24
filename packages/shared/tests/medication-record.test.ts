import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ActionProposalSchema, CabinetItemSchema, ConfirmedMedicationSchema, ExtractionDraftSchema,
  LocalWorkspaceBackupSchema,
} from '../src/index';

const now = '2026-12-12T12:00:00Z';
const profile = {
  id: 'member-1', displayName: '示例成员', ageGroup: 'UNKNOWN', sex: 'UNKNOWN',
  pregnancy: 'UNKNOWN', breastfeeding: 'UNKNOWN', liverFunction: 'UNKNOWN', kidneyFunction: 'UNKNOWN',
  allergies: { status: 'UNKNOWN' }, chronicConditions: { status: 'UNKNOWN' },
};
const draft = {
  productName: '示例片', chineseGenericName: null, category: 'MEDICATION',
  frequency: { kind: 'UNKNOWN' }, ingredients: [], contraindicationExcerpts: [],
};
const confirmed = { ...draft, confirmation: { cardId: 'card-1', confirmedBy: 'USER', confirmedAt: now } };
const legacy = { ...confirmed, id: 'item-1', profileId: profile.id };
const metadata = { source: 'IMAGE', specification: '示例规格 10 mg/片', route: '口服', confidence: 0.8 };
const backup = { version: 1, exportedAt: now, profiles: [profile], cabinetItems: [legacy] };

describe('药品记录与 v1 备份兼容', () => {
  it('旧数据原样可读，不推断来源、在用状态或更新时间', () => {
    expect(ConfirmedMedicationSchema.parse(confirmed)).toStrictEqual(confirmed);
    expect(CabinetItemSchema.parse(legacy)).toStrictEqual(legacy);
    expect(LocalWorkspaceBackupSchema.parse(backup)).toStrictEqual(backup);
  });

  it('确认后可保留记录信息，只有入箱条目接受启停状态', () => {
    const record = { ...confirmed, ...metadata };
    expect(ConfirmedMedicationSchema.parse(record)).toStrictEqual(record);
    expect(ConfirmedMedicationSchema.safeParse({ ...record, status: 'STOPPED' }).success).toBe(false);
    expect(CabinetItemSchema.safeParse({ ...legacy, status: 'STOPPED' }).success).toBe(true);
  });

  it('新旧条目可混存并经 JSON 往返，时间按实际时刻而非时区字面值比较', () => {
    const cabinetItems = [
      legacy,
      { ...legacy, id: 'item-2', ...metadata, status: 'STOPPED', startedAt: '2026-12-12T15:00:00+08:00',
        stoppedAt: '2026-12-12T08:00:00Z', updatedAt: now },
      { ...legacy, id: 'item-3', source: 'MANUAL', confidence: 1, status: 'ACTIVE' },
      { ...legacy, id: 'item-4', source: 'UNKNOWN', confidence: 0, status: 'UNKNOWN' },
    ];
    const data = { ...backup, cabinetItems };
    expect(LocalWorkspaceBackupSchema.parse(JSON.parse(JSON.stringify(data)))).toStrictEqual(data);
  });

  it.each([
    { source: 'OTHER' }, { route: '  ' }, { specification: '' }, { confidence: -0.1 }, { confidence: 1.1 },
    { status: 'OTHER' }, { startedAt: 'yesterday' }, { updatedAt: '2026-12-12' },
    { stoppedAt: now }, { status: 'UNKNOWN', stoppedAt: now }, { status: 'ACTIVE', stoppedAt: now },
    { status: 'STOPPED', stoppedAt: 'invalid' },
    { status: 'STOPPED', startedAt: now, stoppedAt: '2026-12-12T15:00:00+08:00' },
  ])('药箱与备份均拒绝非法元数据 %j', (fields) => {
    const item = { ...legacy, ...fields };
    expect(CabinetItemSchema.safeParse(item).success).toBe(false);
    expect(LocalWorkspaceBackupSchema.safeParse({ ...backup, cabinetItems: [item] }).success).toBe(false);
  });

  it('严格模型草稿保持原字段且全部必填，加药提案不能夹带记录元数据', () => {
    const schema = z.toJSONSchema(ExtractionDraftSchema, { io: 'input' });
    expect(schema.additionalProperties).toBe(false);
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(Object.keys(draft).sort());
    expect(schema.required?.slice().sort()).toEqual(Object.keys(draft).sort());
    const proposal = {
      actionId: 'add', type: 'add_cabinet_item', member: { scope: 'current' }, medication: draft, usageNote: null,
    };
    expect(ActionProposalSchema.safeParse(proposal).success).toBe(true);
    expect(ActionProposalSchema.safeParse({ ...proposal, medication: { ...draft, ...metadata } }).success).toBe(false);
  });

  it('supports optional regimen metadata on CabinetItem without breaking legacy strict records', () => {
    const withRegimen = {
      ...legacy,
      regimen: {
        intakeAmountLabel: '半粒',
        mealTiming: 'AFTER_MEAL',
        timesOfDay: ['08:00', '20:00'],
        startDate: '2026-12-25',
        courseDays: 7,
      },
    };
    expect(CabinetItemSchema.parse(withRegimen)).toStrictEqual(withRegimen);
    expect(CabinetItemSchema.safeParse({ ...legacy, regimen: { timesOfDay: ['25:00'] } }).success).toBe(false);
    expect(CabinetItemSchema.safeParse({ ...legacy, regimen: { startDate: '2026/12/25' } }).success).toBe(false);
    expect(CabinetItemSchema.safeParse({ ...legacy, regimen: { courseDays: 0 } }).success).toBe(false);
  });
});
