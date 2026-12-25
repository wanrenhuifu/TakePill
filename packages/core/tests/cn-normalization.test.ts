import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import initSqlJs from 'sql.js';
import { describe, expect, it } from 'vitest';
import {
  analyzeCabinet,
  calculateDailyDoses,
  CN_DRUG_ALIASES,
  createConfirmationCard,
  findOfflineDrugMentions,
  ingredientKey,
  lookupCompoundFormulaHint,
  MedicationSafetyMachine,
  openDatabase,
  OTC_OVERDOSE_CEILINGS,
  stripSaltAndDosageForm,
} from '../src/index';
import type { CabinetItem, ConfirmedMedication, FamilyProfile, StorageAdapter } from '@takepill/shared';

const LOCAL_DB_PATH = resolve(process.cwd(), 'assets/takepill.local.db');
const PUBLIC_DB_PATH = resolve(process.cwd(), 'assets/takepill.db');
const HAS_LOCAL_DB = existsSync(LOCAL_DB_PATH);
const DB_PATH = HAS_LOCAL_DB ? LOCAL_DB_PATH : PUBLIC_DB_PATH;

const adultProfile: FamilyProfile = {
  id: 'adult-1',
  displayName: '测试成人',
  ageGroup: 'ADULT',
  sex: 'MALE',
  pregnancy: 'NOT_APPLICABLE',
  breastfeeding: 'NOT_APPLICABLE',
  allergies: { status: 'NONE_REPORTED' },
  chronicConditions: { status: 'NONE_REPORTED' },
  liverFunction: 'NORMAL',
  kidneyFunction: 'NORMAL',
};

function makeLocalStorageAdapter(): StorageAdapter {
  const bytes = new Uint8Array(readFileSync(DB_PATH));
  return {
    async loadDrugDatabase() { return bytes; },
    async readConfig() { return undefined; },
    async writeConfig() {},
    async deleteConfig() {},
  };
}

function makeConfirmed(
  cardId: string,
  name: string,
  inn: string,
  amount: number,
  dosesPerDay: number,
): ConfirmedMedication {
  return {
    productName: name,
    chineseGenericName: name,
    category: 'MEDICATION',
    frequency: { kind: 'DAILY', dosesPerDay },
    contraindicationExcerpts: [],
    source: 'MANUAL',
    ingredients: [{
      labelName: name,
      inn,
      rxcui: null,
      dosePerIntake: { amount, unit: 'mg' },
      provenance: 'PACKAGE_INSERT_PHOTO',
    }],
    confirmation: { cardId, confirmedBy: 'USER', confirmedAt: '2026-12-26T00:00:00.000Z' },
  };
}

describe('Chinese drug normalization & salt stripping', () => {
  it('strips Chinese and English salts and dosage forms while protecting inorganic salts', () => {
    expect(stripSaltAndDosageForm('阿托伐他汀钙片')).toBe('阿托伐他汀');
    expect(stripSaltAndDosageForm('苯磺酸氨氯地平分散片')).toBe('氨氯地平');
    expect(stripSaltAndDosageForm('盐酸二甲双胍肠溶缓释片')).toBe('二甲双胍');
    expect(stripSaltAndDosageForm('atorvastatin calcium tablets')).toBe('atorvastatin');
    expect(stripSaltAndDosageForm('metformin hydrochloride er')).toBe('metformin');

    // Inorganic salts where the salt IS the active ingredient must NOT be stripped
    expect(stripSaltAndDosageForm('氯化钾')).toBe('氯化钾');
    expect(stripSaltAndDosageForm('碳酸钙')).toBe('碳酸钙');
    expect(stripSaltAndDosageForm('potassium chloride')).toBe('potassium chloride');
    expect(stripSaltAndDosageForm('calcium carbonate')).toBe('calcium carbonate');
  });

  it('normalizes ingredientKey consistently across Chinese, salt-bearing, and English forms', () => {
    expect(ingredientKey({ labelName: '阿托伐他汀钙片', inn: null, rxcui: null, dosePerIntake: null })).toBe('atorvastatin');
    expect(ingredientKey({ labelName: '苯磺酸氨氯地平', inn: null, rxcui: null, dosePerIntake: null })).toBe('amlodipine');
    expect(ingredientKey({ labelName: '阿司匹林', inn: null, rxcui: null, dosePerIntake: null })).toBe('acetylsalicylic acid');
    expect(ingredientKey({ labelName: null, inn: 'aspirin', rxcui: null, dosePerIntake: null })).toBe('acetylsalicylic acid');
    expect(ingredientKey({ labelName: '对乙酰氨基酚', inn: null, rxcui: null, dosePerIntake: null })).toBe('acetaminophen');
  });

  it('verifies curated CN_DRUG_ALIASES hit active DB (100% when local iDISK DB present) and resolves NMPA/TTD aliases', async () => {
    const db = await openDatabase(makeLocalStorageAdapter(), () => initSqlJs());
    try {
      const misses: string[] = [];
      for (const [alias, target] of Object.entries(CN_DRUG_ALIASES)) {
        if (!HAS_LOCAL_DB && db.findDrugsByName(target).length === 0) continue;
        const rows = db.findDrugsByName(alias);
        if (!rows.some((r) => r.normalizedName === target)) {
          misses.push(`${alias} -> ${target}`);
        }
      }
      expect(misses).toEqual([]);

      // NMPA formulations and TTD brand synonyms from the rebuilt SQLite drug_aliases table
      expect(db.findDrugsByName('布洛芬缓释胶囊').some((r) => r.normalizedName === 'ibuprofen')).toBe(true);
      expect(db.findDrugsByName('阿托伐他汀钙片').some((r) => r.normalizedName === 'atorvastatin')).toBe(true);
      expect(db.findDrugsByName('苯磺酸氨氯地平片').some((r) => r.normalizedName === 'amlodipine')).toBe(true);
      expect(db.findDrugsByName('盐酸二甲双胍肠溶片').some((r) => r.normalizedName === 'metformin')).toBe(true);
      expect(db.findDrugsByName('plavix').some((r) => r.normalizedName === 'clopidogrel')).toBe(true);
      expect(db.findDrugsByName('___nonexistent_xyz___')).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('OTC asymmetric overdose ceilings', () => {
  it('contains 12 OTC ceilings and triggers HIGH only when exceeded, keeping under-ceiling UNKNOWN without label', async () => {
    expect(Object.keys(OTC_OVERDOSE_CEILINGS).length).toBeGreaterThanOrEqual(12);
    const db = await openDatabase(makeLocalStorageAdapter(), () => initSqlJs());
    try {
      const safeItem: CabinetItem = {
        ...makeConfirmed('c1', '布洛芬', 'ibuprofen', 200, 2),
        id: 'ibu-under',
        profileId: adultProfile.id,
      };
      const under = calculateDailyDoses([safeItem], adultProfile);
      expect(under[0]?.status).toBe('UNKNOWN');
      expect(under[0]?.exceedsAdultMax).toBe(false);

      const overItem: CabinetItem = {
        ...makeConfirmed('c2', '布洛芬', 'ibuprofen', 600, 3),
        id: 'ibu-over',
        profileId: adultProfile.id,
      };
      const over = analyzeCabinet(adultProfile.id, [overItem], db, '2026-12-26T00:00:00.000Z', adultProfile);
      expect(over.report.dailyDoses[0]?.status).toBe('ABOVE_LIMIT');
      expect(over.report.overallRisk).toBe('HIGH');

      const unknownProfile: FamilyProfile = { ...adultProfile, ageGroup: 'UNKNOWN' };
      const overUnknown = analyzeCabinet(unknownProfile.id, [overItem], db, '2026-12-26T00:00:00.000Z', unknownProfile);
      expect(overUnknown.report.dailyDoses[0]?.status).toBe('UNKNOWN');
      expect(overUnknown.report.overallRisk).toBe('HIGH');
    } finally {
      db.close();
    }
  });
});

describe('Compound cold formulas, offline mentions, and multi-box confirmBatch', () => {
  it('detects famous Chinese compound cold drugs and attaches unverified ingredient hints', () => {
    const hint = lookupCompoundFormulaHint('999感冒灵颗粒');
    expect(hint).not.toBeNull();
    expect(hint?.typicalIngredients.some((p) => p.inn === 'acetaminophen')).toBe(true);

    const mentions = findOfflineDrugMentions('布洛芬和999感冒灵能一起吃吗');
    expect(mentions.map((m) => m.label)).toEqual(['布洛芬', '999感冒灵']);
    expect(mentions[0]?.inn).toBe('ibuprofen');
    expect(mentions[1]?.compound?.typicalIngredients.some((p) => p.inn === 'acetaminophen')).toBe(true);

    // Must not mis-match 泰诺林 as compound 泰诺感冒片
    const tylenolLin = findOfflineDrugMentions('泰诺林和布洛芬');
    expect(tylenolLin[0]?.label).toBe('泰诺林');
    expect(tylenolLin[0]?.inn).toBe('acetaminophen');
    expect(tylenolLin[0]?.compound).toBeUndefined();
  });

  it('cross-checks multiple newly confirmed boxes together via confirmBatch with allowLimitedReview', async () => {
    const db = await openDatabase(makeLocalStorageAdapter(), () => initSqlJs());
    try {
      const card = createConfirmationCard('batch-card-1', 'MANUAL', {
        productName: '华法林',
        chineseGenericName: '华法林',
        category: 'MEDICATION',
        frequency: { kind: 'UNKNOWN' },
        ingredients: [{ labelName: '华法林', inn: 'warfarin', rxcui: null, dosePerIntake: null }],
        contraindicationExcerpts: [],
      });
      const machine = new MedicationSafetyMachine({
        runId: 'run-batch-1',
        profileId: adultProfile.id,
        profile: adultProfile,
        db,
        cabinet: [],
      });
      machine.preGuardrail('华法林和克拉霉素能一起吃吗');
      machine.awaitConfirmation(card);
      const warfarin: ConfirmedMedication = {
        productName: '华法林',
        chineseGenericName: '华法林',
        category: 'MEDICATION',
        frequency: { kind: 'UNKNOWN' },
        contraindicationExcerpts: [],
        ingredients: [{ labelName: '华法林', inn: 'warfarin', rxcui: null, dosePerIntake: null }],
        confirmation: { cardId: card.id, confirmedBy: 'USER', confirmedAt: '2026-12-26T00:00:00.000Z' },
      };
      const clarithromycin: ConfirmedMedication = {
        productName: '克拉霉素',
        chineseGenericName: '克拉霉素',
        category: 'MEDICATION',
        frequency: { kind: 'UNKNOWN' },
        contraindicationExcerpts: [],
        ingredients: [{ labelName: '克拉霉素', inn: 'clarithromycin', rxcui: null, dosePerIntake: null }],
        confirmation: { cardId: card.id, confirmedBy: 'USER', confirmedAt: '2026-12-26T00:00:00.000Z' },
      };
      machine.confirmBatch([warfarin, clarithromycin], { allowLimitedReview: true });
      const analyzed = machine.analyze();
      expect(analyzed.phase).toBe('CITED_EXPLANATION');
      if (analyzed.phase === 'CITED_EXPLANATION') {
        expect(analyzed.analysis.report.overallRisk).toBe('HIGH');
      }
    } finally {
      db.close();
    }
  });
});
