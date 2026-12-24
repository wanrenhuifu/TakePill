import { describe, expect, it } from 'vitest';
import { AI_UNVERIFIED_LABEL, DEFAULT_TRUST_POLICY, type DatabaseDrug, type DatabaseInteraction, type DatabaseReader } from '@takepill/shared';
import {
  analyzeCabinet,
  applyAiSupplementaryFindings,
  calculateDailyDoses,
  resolveTrustPolicy,
  upgradeIngredientProvenance,
  type CabinetItem,
  type FamilyProfile,
} from '../src/index';

const now = '2026-12-24T10:00:00Z';
const adultProfile: FamilyProfile = {
  id: 'member-1',
  displayName: '成人测试',
  ageGroup: 'ADULT',
  sex: 'MALE',
  pregnancy: 'NOT_APPLICABLE',
  breastfeeding: 'NOT_APPLICABLE',
  allergies: { status: 'NONE_REPORTED' },
  liverFunction: 'NORMAL',
  kidneyFunction: 'NORMAL',
  chronicConditions: { status: 'NONE_REPORTED' },
};

const childProfile: FamilyProfile = {
  ...adultProfile,
  id: 'child-1',
  displayName: '儿童测试',
  ageGroup: 'CHILD',
};

const acetaminophen: DatabaseDrug = { id: 1, source: 'DDINTER', sourceId: 'DDInter1', name: 'acetaminophen', normalizedName: 'acetaminophen' };
const warfarin: DatabaseDrug = { id: 2, source: 'DDINTER', sourceId: 'DDInter1951', name: 'warfarin', normalizedName: 'warfarin' };
const clarithromycin: DatabaseDrug = { id: 3, source: 'DDINTER', sourceId: 'DDInter393', name: 'clarithromycin', normalizedName: 'clarithromycin' };
const major: DatabaseInteraction = {
  drugAId: 2, drugBId: 3, severity: 'MAJOR', source: 'DDINTER', relation: 'interacts_with', sourceRecord: 'A:16025', evidenceText: 'Major',
};

const db: DatabaseReader = {
  findDrugsByName: (name) => [acetaminophen, warfarin, clarithromycin].filter((d) => d.normalizedName === name.trim().toLowerCase()),
  findInteractions: (a, b) => (Math.min(a, b) === 2 && Math.max(a, b) === 3 ? [major] : []),
  close: () => {},
};

function makeItem(
  id: string,
  inn: string,
  amount: number,
  options?: {
    unit?: CabinetItem['ingredients'][number]['dosePerIntake'] extends infer D ? D extends { unit: infer U } ? U : never : never;
    dosesPerDay?: number;
    provenance?: CabinetItem['ingredients'][number]['provenance'];
    labelMaxDailyDose?: CabinetItem['ingredients'][number]['labelMaxDailyDose'];
    profileId?: string;
  },
): CabinetItem {
  return {
    id,
    profileId: options?.profileId ?? 'member-1',
    productName: id,
    chineseGenericName: null,
    category: 'MEDICATION',
    ingredients: [{
      labelName: inn,
      inn,
      rxcui: null,
      dosePerIntake: { amount, unit: options?.unit ?? 'mg' },
      ...(options?.provenance !== undefined ? { provenance: options.provenance } : {}),
      ...(options?.labelMaxDailyDose !== undefined ? { labelMaxDailyDose: options.labelMaxDailyDose } : {}),
    }],
    frequency: { kind: 'DAILY', dosesPerDay: options?.dosesPerDay ?? 2 },
    contraindicationExcerpts: [],
    confirmation: { cardId: `card-${id}`, confirmedBy: 'USER', confirmedAt: now },
  };
}

describe('成分来源三级溯源与信任策略门控', () => {
  it('MODEL_MEMORY 超量与严重相互作用仍照常触发 HIGH 红灯', () => {
    const overdose = analyzeCabinet(
      'member-1',
      [
        makeItem('a', 'acetaminophen', 1250, { provenance: 'MODEL_MEMORY' }),
        makeItem('b', 'acetaminophen', 1250, { provenance: 'MODEL_MEMORY' }),
      ],
      db,
      now,
      adultProfile,
    );
    expect(overdose.report.overallRisk).toBe('HIGH');
    expect(overdose.report.dailyDoses[0]?.status).toBe('ABOVE_LIMIT');

    const ddi = analyzeCabinet(
      'member-1',
      [
        makeItem('w', 'warfarin', 3, { dosesPerDay: 1, provenance: 'MODEL_MEMORY' }),
        makeItem('c', 'clarithromycin', 500, { dosesPerDay: 2, provenance: 'MODEL_MEMORY' }),
      ],
      db,
      now,
      adultProfile,
    );
    expect(ddi.report.overallRisk).toBe('HIGH');
  });

  it('MODEL_MEMORY 与 USER_VERBAL 在未超限时锁在 UNKNOWN 且产生 provenance 缺口与告警', () => {
    for (const prov of ['MODEL_MEMORY', 'USER_VERBAL'] as const) {
      const result = analyzeCabinet(
        'member-1',
        [makeItem('a', 'acetaminophen', 500, { provenance: prov })],
        db,
        now,
        adultProfile,
      );
      expect(result.report.overallRisk).toBe('UNKNOWN');
      expect(result.report.dailyDoses[0]?.status).toBe('UNKNOWN');
      expect(result.report.findings.some((f) => f.id.startsWith('provenance-a-'))).toBe(true);
      expect(result.warnings.some((w) => w.includes(`成分来源未核实（${prov}）`))).toBe(true);
    }
  });

  it('upgradeIngredientProvenance 升级为拍照核实后恢复 WITHIN_LIMIT 且无 provenance 告警', () => {
    const verbal = makeItem('a', 'acetaminophen', 500, { provenance: 'USER_VERBAL' });
    const verified = upgradeIngredientProvenance(verbal, {
      ingredientIndex: 0,
      provenance: 'PACKAGE_INSERT_PHOTO',
      updatedAt: now,
    });
    expect(verified.ingredients[0]?.provenance).toBe('PACKAGE_INSERT_PHOTO');
    expect(verbal.ingredients[0]?.provenance).toBe('USER_VERBAL');

    const result = analyzeCabinet('member-1', [verified], db, now, adultProfile);
    expect(result.report.dailyDoses[0]?.status).toBe('WITHIN_LIMIT');
    expect(result.report.findings.some((f) => f.id.startsWith('provenance-'))).toBe(false);
    expect(result.warnings.some((w) => w.includes('成分来源未核实'))).toBe(false);
  });

  it('评测锁：未通过评测时强制压回 allowGreenFromModelMemory=false，通过评测后才允许放宽', () => {
    const locked = resolveTrustPolicy({
      modelEvalStatus: 'UNVERIFIED',
      allowGreenFromModelMemory: true,
    });
    expect(locked.allowGreenFromModelMemory).toBe(false);

    const failedLocked = resolveTrustPolicy({
      modelEvalStatus: 'FAILED',
      allowGreenFromModelMemory: true,
    });
    expect(failedLocked.allowGreenFromModelMemory).toBe(false);

    const verifiedPolicy = resolveTrustPolicy({
      modelEvalStatus: 'VERIFIED',
      allowGreenFromModelMemory: true,
    });
    expect(verifiedPolicy.allowGreenFromModelMemory).toBe(true);

    const result = analyzeCabinet(
      'member-1',
      [makeItem('a', 'acetaminophen', 500, { provenance: 'MODEL_MEMORY' })],
      db,
      now,
      adultProfile,
      verifiedPolicy,
    );
    expect(result.report.dailyDoses[0]?.status).toBe('WITHIN_LIMIT');
    expect(result.report.findings.some((f) => f.id.startsWith('provenance-'))).toBe(false);
  });
});

describe('说明书日剂量上限（labelMaxDailyDose）核算', () => {
  it('为无内置上限成分（如布洛芬）使用拍盒核实上限判定 WITHIN_LIMIT 与 ABOVE_LIMIT', () => {
    const labelLimit = {
      dose: { amount: 1200, unit: 'mg' as const },
      provenance: 'PACKAGE_INSERT_PHOTO' as const,
      populationScope: 'ADULT' as const,
      excerpt: '成人一日不超过1.2g',
    };
    const within = calculateDailyDoses(
      [makeItem('ibu', 'ibuprofen', 400, { dosesPerDay: 2, provenance: 'PACKAGE_INSERT_PHOTO', labelMaxDailyDose: labelLimit })],
      adultProfile,
    );
    expect(within[0]).toMatchObject({ status: 'WITHIN_LIMIT', total: { amount: 800, unit: 'mg' }, limit: { amount: 1200, unit: 'mg' } });

    const over = analyzeCabinet(
      'member-1',
      [makeItem('ibu', 'ibuprofen', 400, { dosesPerDay: 4, provenance: 'PACKAGE_INSERT_PHOTO', labelMaxDailyDose: labelLimit })],
      db,
      now,
      adultProfile,
    );
    expect(over.report.dailyDoses[0]).toMatchObject({ status: 'ABOVE_LIMIT', total: { amount: 1600, unit: 'mg' } });
    expect(over.report.overallRisk).toBe('HIGH');
  });

  it('支持非质量单位（如 sachet 袋）直接对比', () => {
    const sachetLimit = {
      dose: { amount: 4, unit: 'sachet' as const },
      provenance: 'PACKAGE_INSERT_PHOTO' as const,
      populationScope: 'ADULT' as const,
      excerpt: '一日最多4袋',
    };
    const within = calculateDailyDoses(
      [makeItem('999', '999感冒灵', 1, { unit: 'sachet', dosesPerDay: 3, provenance: 'PACKAGE_INSERT_PHOTO', labelMaxDailyDose: sachetLimit })],
      adultProfile,
    );
    expect(within[0]).toMatchObject({ status: 'WITHIN_LIMIT', total: { amount: 3, unit: 'sachet' }, limit: { amount: 4, unit: 'sachet' } });

    const over = calculateDailyDoses(
      [makeItem('999', '999感冒灵', 1, { unit: 'sachet', dosesPerDay: 5, provenance: 'PACKAGE_INSERT_PHOTO', labelMaxDailyDose: sachetLimit })],
      adultProfile,
    );
    expect(over[0]).toMatchObject({ status: 'ABOVE_LIMIT', total: { amount: 5, unit: 'sachet' }, limit: { amount: 4, unit: 'sachet' } });
  });

  it('更严的说明书上限生效；更宽的说明书上限绝不放宽内置 4000mg 上限', () => {
    const stricter = makeItem('a', 'acetaminophen', 1250, {
      dosesPerDay: 2,
      provenance: 'PACKAGE_INSERT_PHOTO',
      labelMaxDailyDose: { dose: { amount: 2000, unit: 'mg' }, provenance: 'PACKAGE_INSERT_PHOTO', populationScope: 'ADULT' },
    });
    const stricterResult = analyzeCabinet('member-1', [stricter], db, now, adultProfile);
    expect(stricterResult.report.dailyDoses[0]).toMatchObject({ status: 'ABOVE_LIMIT', limit: { amount: 2000, unit: 'mg' } });
    expect(stricterResult.report.overallRisk).toBe('HIGH');

    const looser = makeItem('b', 'acetaminophen', 2250, {
      dosesPerDay: 2,
      provenance: 'PACKAGE_INSERT_PHOTO',
      labelMaxDailyDose: { dose: { amount: 5000, unit: 'mg' }, provenance: 'PACKAGE_INSERT_PHOTO', populationScope: 'ADULT' },
    });
    const looserResult = analyzeCabinet('member-1', [looser], db, now, adultProfile);
    expect(looserResult.report.dailyDoses[0]).toMatchObject({ status: 'ABOVE_LIMIT', limit: { amount: 4000, unit: 'mg' } });
    expect(looserResult.report.overallRisk).toBe('HIGH');
  });

  it('未核实来源的说明书上限不放行 WITHIN_LIMIT，儿童配成人上限不给绿灯但超限仍报 HIGH', () => {
    const unverifiedLimit = calculateDailyDoses(
      [makeItem('ibu', 'ibuprofen', 200, {
        dosesPerDay: 2,
        provenance: 'PACKAGE_INSERT_PHOTO',
        labelMaxDailyDose: { dose: { amount: 1200, unit: 'mg' }, provenance: 'MODEL_MEMORY', populationScope: 'ADULT' },
      })],
      adultProfile,
    );
    expect(unverifiedLimit[0]?.status).toBe('UNKNOWN');
    expect(unverifiedLimit[0]?.reason).toContain('来源未核实');

    const adultLimit = { dose: { amount: 1200, unit: 'mg' as const }, provenance: 'PACKAGE_INSERT_PHOTO' as const, populationScope: 'ADULT' as const };
    const childWithin = calculateDailyDoses(
      [makeItem('ibu', 'ibuprofen', 200, { profileId: 'child-1', dosesPerDay: 2, provenance: 'PACKAGE_INSERT_PHOTO', labelMaxDailyDose: adultLimit })],
      childProfile,
    );
    expect(childWithin[0]?.status).toBe('UNKNOWN');

    const childOver = analyzeCabinet(
      'child-1',
      [makeItem('ibu', 'ibuprofen', 400, { profileId: 'child-1', dosesPerDay: 4, provenance: 'PACKAGE_INSERT_PHOTO', labelMaxDailyDose: adultLimit })],
      db,
      now,
      childProfile,
    );
    expect(childOver.report.dailyDoses[0]?.status).toBe('UNKNOWN');
    expect(childOver.report.overallRisk).toBe('HIGH');
  });
});

describe('不对称分权（applyAiSupplementaryFindings）', () => {
  it('AI 只允许维持或上调 effectiveOverallRisk，绝不改写引擎 report.overallRisk', () => {
    const baseUnknown = analyzeCabinet('member-1', [makeItem('a', 'acetaminophen', 500)], db, now, adultProfile);
    const escalated = applyAiSupplementaryFindings(
      { report: baseUnknown.report, evidence: baseUnknown.evidence },
      [{
        id: 'ai-high-1',
        level: 'HIGH',
        subject: '额外临床风险',
        reason: '模型怀疑存在高风险禁忌',
        label: AI_UNVERIFIED_LABEL,
      }],
    );
    expect(escalated.report.overallRisk).toBe('UNKNOWN');
    expect(escalated.effectiveOverallRisk).toBe('HIGH');
    expect(escalated.aiSupplementaryFindings?.[0]?.label).toBe(AI_UNVERIFIED_LABEL);

    // 引擎 HIGH + AI MODERATE -> effective 保持 HIGH
    const baseHigh = analyzeCabinet(
      'member-1',
      [makeItem('w', 'warfarin', 3, { dosesPerDay: 1 }), makeItem('c', 'clarithromycin', 500, { dosesPerDay: 2 })],
      db,
      now,
      adultProfile,
    );
    const highKept = applyAiSupplementaryFindings(
      { report: baseHigh.report, evidence: baseHigh.evidence },
      [{
        id: 'ai-mod-1',
        level: 'MODERATE',
        subject: '需监测 INR',
        reason: '建议复查凝血',
        label: AI_UNVERIFIED_LABEL,
      }],
    );
    expect(highKept.report.overallRisk).toBe('HIGH');
    expect(highKept.effectiveOverallRisk).toBe('HIGH');

    // 引擎 LOW_SAFE + AI UNKNOWN -> effective 升至 UNKNOWN（构造合法绿灯占位）
    const fakeLowSafe = {
      report: {
        profileId: 'member-1',
        calculatedAt: now,
        overallRisk: 'LOW_SAFE' as const,
        findings: [{
          id: 'low-1',
          kind: 'DRUG_DRUG' as const,
          itemIds: ['a'],
          subject: '占位组合',
          assessment: {
            level: 'LOW_SAFE' as const,
            basis: 'EXPLICIT_NO_CONFLICT_AND_WITHIN_LIMIT' as const,
            reason: '测试用显式绿灯',
            evidenceIds: ['E1' as const],
          },
        }],
        dailyDoses: [],
      },
      evidence: { items: [{ id: 'E1' as const, title: '证据', excerpt: '占位', sourceReference: 'test:low', source: 'LOCAL_RULE' as const }] },
    };
    const lowEscalated = applyAiSupplementaryFindings(fakeLowSafe, [{
      id: 'ai-unk-1',
      level: 'UNKNOWN',
      subject: '可能存在饮食影响',
      reason: '信息不足',
      label: AI_UNVERIFIED_LABEL,
    }]);
    expect(lowEscalated.report.overallRisk).toBe('LOW_SAFE');
    expect(lowEscalated.effectiveOverallRisk).toBe('UNKNOWN');

    // 引擎 MODERATE + AI UNKNOWN -> effective 保持 MODERATE
    const moderatePlaceholder = {
      ...fakeLowSafe,
      report: {
        ...fakeLowSafe.report,
        overallRisk: 'MODERATE' as const,
        findings: [{
          ...fakeLowSafe.report.findings[0]!,
          assessment: { level: 'MODERATE' as const, reason: '需监测', evidenceIds: ['E1' as const] },
        }],
      },
    };
    const moderateKept = applyAiSupplementaryFindings(moderatePlaceholder, [{
      id: 'ai-unk-2',
      level: 'UNKNOWN',
      subject: '补充提示',
      reason: '证据有限',
      label: AI_UNVERIFIED_LABEL,
    }]);
    expect(moderateKept.effectiveOverallRisk).toBe('MODERATE');
    expect(DEFAULT_TRUST_POLICY.allowGreenFromModelMemory).toBe(false);
  });
});
