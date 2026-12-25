import { RiskAssessmentSchema } from '@takepill/shared';
import type { CabinetItem, ConflictReport, FamilyProfile } from '../types';
import { ingredientKey, normalizeName } from './normalize';

type FindingKind = 'PREGNANCY' | 'BREASTFEEDING' | 'DRUG_CONDITION';
type StatusField = 'pregnancy' | 'breastfeeding' | 'liverFunction' | 'kidneyFunction';
type ProfileStatus = FamilyProfile['pregnancy'] | FamilyProfile['liverFunction'];

interface DrugDefinition {
  readonly display: string;
  readonly aliases: readonly string[];
}

const DRUGS = {
  isotretinoin: { display: '异维A酸（isotretinoin）', aliases: ['isotretinoin', '13-cis-retinoic acid', '异维a酸', '异维A酸'] },
  warfarin: { display: '华法林（warfarin）', aliases: ['warfarin', 'warfarin sodium', '华法林'] },
  methotrexate: { display: '甲氨蝶呤（methotrexate）', aliases: ['methotrexate', 'methotrexate sodium', '甲氨蝶呤'] },
  codeine: { display: '可待因（codeine）', aliases: ['codeine', 'codeine phosphate', 'codeine sulfate', '可待因'] },
  valproicAcid: { display: '丙戊酸（valproic acid）', aliases: ['valproic acid', 'valproate', 'valproate sodium', 'sodium valproate', 'divalproex sodium', '丙戊酸', '丙戊酸钠'] },
  metformin: { display: '二甲双胍（metformin）', aliases: ['metformin', 'metformin hydrochloride', '二甲双胍'] },
} as const satisfies Record<string, DrugDefinition>;

type DrugKey = keyof typeof DRUGS;

interface ProfileRule {
  readonly id: string;
  readonly kind: FindingKind;
  readonly drug: DrugKey;
  readonly field: StatusField;
  readonly positiveStatus: ProfileStatus;
  readonly level: 'HIGH' | 'MODERATE';
  readonly label: string;
  readonly reason: string;
  readonly evidenceTitle: string;
  readonly evidenceExcerpt: string;
  readonly reference: string;
  readonly unknownLabel: string;
  readonly unknownReason: string;
  readonly unknownEvidenceTitle: string;
  readonly unknownEvidenceExcerpt: string;
  readonly unknownReference: string;
}

// Every rule below is a fixed, auditable mapping from the member profile to a
// labeled warning. The model never chooses these levels; it only explains them.
const RULES: readonly ProfileRule[] = [
  {
    id: 'pregnancy-isotretinoin',
    kind: 'PREGNANCY',
    drug: 'isotretinoin',
    field: 'pregnancy',
    positiveStatus: 'YES',
    level: 'HIGH',
    label: '妊娠期禁用',
    reason: '异维A酸有明确致畸性，妊娠期禁用；如已怀孕，请立即联系开药医生，不要自行停药或继续服用。',
    evidenceTitle: '妊娠期禁用：异维A酸',
    evidenceExcerpt: '异维A酸可导致严重出生缺陷。妊娠期、计划妊娠或未采取有效避孕者禁用；用药前须确认妊娠试验阴性并按风险管理要求避孕。',
    reference: 'LOCAL_RULE:PREGNANCY_ISOTRETINOIN',
    unknownLabel: '妊娠状态未确认',
    unknownReason: '成员档案未填写妊娠状态；异维A酸在妊娠期禁用，确认前不能假定未怀孕。',
    unknownEvidenceTitle: '妊娠状态未知：不能按安全处理',
    unknownEvidenceExcerpt: '妊娠状态未填写，本地规则无法排除异维A酸的妊娠期禁用风险；不得把“未知”当作“未怀孕”。',
    unknownReference: 'LOCAL_RULE:PREGNANCY_ISOTRETINOIN_UNKNOWN_STATUS',
  },
  {
    id: 'pregnancy-warfarin',
    kind: 'PREGNANCY',
    drug: 'warfarin',
    field: 'pregnancy',
    positiveStatus: 'YES',
    level: 'HIGH',
    label: '妊娠期高危',
    reason: '华法林在妊娠期可导致华法林胚胎病和胎儿出血，通常禁用；需由产科与抗凝医生共同评估替代方案。',
    evidenceTitle: '妊娠期高危：华法林',
    evidenceExcerpt: '华法林可透过胎盘，妊娠早期有致畸风险，妊娠晚期可导致胎儿出血；妊娠期用药必须由专科医生评估。',
    reference: 'LOCAL_RULE:PREGNANCY_WARFARIN',
    unknownLabel: '妊娠状态未确认',
    unknownReason: '成员档案未填写妊娠状态；华法林在妊娠期有明确风险，确认前不能假定安全。',
    unknownEvidenceTitle: '妊娠状态未知：不能按安全处理',
    unknownEvidenceExcerpt: '妊娠状态未填写，本地规则无法排除华法林的妊娠期风险；不得把“未知”当作未怀孕或安全。',
    unknownReference: 'LOCAL_RULE:PREGNANCY_WARFARIN_UNKNOWN_STATUS',
  },
  {
    id: 'pregnancy-methotrexate',
    kind: 'PREGNANCY',
    drug: 'methotrexate',
    field: 'pregnancy',
    positiveStatus: 'YES',
    level: 'HIGH',
    label: '妊娠期禁用',
    reason: '甲氨蝶呤有明确致畸和流产风险，妊娠期禁用；请立即联系开药医生。',
    evidenceTitle: '妊娠期禁用：甲氨蝶呤',
    evidenceExcerpt: '甲氨蝶呤在妊娠期可导致流产和胎儿畸形，妊娠期禁用；育龄期用药需按风险管理要求避孕并监测。',
    reference: 'LOCAL_RULE:PREGNANCY_METHOTREXATE',
    unknownLabel: '妊娠状态未确认',
    unknownReason: '成员档案未填写妊娠状态；甲氨蝶呤在妊娠期禁用，确认前不能假定未怀孕。',
    unknownEvidenceTitle: '妊娠状态未知：不能按安全处理',
    unknownEvidenceExcerpt: '妊娠状态未填写，本地规则无法排除甲氨蝶呤的妊娠期禁用风险；不得把“未知”当作“未怀孕”。',
    unknownReference: 'LOCAL_RULE:PREGNANCY_METHOTREXATE_UNKNOWN_STATUS',
  },
  {
    id: 'breastfeeding-codeine',
    kind: 'BREASTFEEDING',
    drug: 'codeine',
    field: 'breastfeeding',
    positiveStatus: 'YES',
    level: 'HIGH',
    label: '哺乳期不推荐',
    reason: '可待因可经乳汁进入婴儿体内，超快代谢者可能引起婴儿呼吸抑制，哺乳期不推荐使用。',
    evidenceTitle: '哺乳期不推荐：可待因',
    evidenceExcerpt: '可待因及其活性代谢物可进入乳汁；部分母亲代谢较快，婴儿可能出现嗜睡、喂养困难和呼吸抑制，哺乳期应避免。',
    reference: 'LOCAL_RULE:BREASTFEEDING_CODEINE',
    unknownLabel: '哺乳状态未确认',
    unknownReason: '成员档案未填写是否哺乳；可待因在哺乳期有婴儿呼吸抑制风险，确认前不能假定安全。',
    unknownEvidenceTitle: '哺乳状态未知：不能按安全处理',
    unknownEvidenceExcerpt: '哺乳状态未填写，本地规则无法排除可待因经乳汁导致婴儿呼吸抑制的风险；不得把“未知”当作不哺乳。',
    unknownReference: 'LOCAL_RULE:BREASTFEEDING_CODEINE_UNKNOWN_STATUS',
  },
  {
    id: 'liver-methotrexate',
    kind: 'DRUG_CONDITION',
    drug: 'methotrexate',
    field: 'liverFunction',
    positiveStatus: 'IMPAIRED',
    level: 'HIGH',
    label: '肝功能受损高风险',
    reason: '肝功能受损时甲氨蝶呤清除减慢、肝毒性风险升高，通常禁用或需专科严格评估后调整。',
    evidenceTitle: '肝功能受损：甲氨蝶呤',
    evidenceExcerpt: '甲氨蝶呤有明确肝毒性，肝功能受损者清除减慢、毒性风险升高；是否继续使用需由专科医生结合肝功能结果评估。',
    reference: 'LOCAL_RULE:LIVER_METHOTREXATE',
    unknownLabel: '肝功能状态未确认',
    unknownReason: '成员档案未填写肝功能状态；甲氨蝶呤有明确肝毒性，确认前不能假定肝功能正常。',
    unknownEvidenceTitle: '肝功能未知：不能按安全处理',
    unknownEvidenceExcerpt: '肝功能状态未填写，本地规则无法排除甲氨蝶呤在肝功能受损时的毒性风险；不得把“未知”当作正常。',
    unknownReference: 'LOCAL_RULE:LIVER_METHOTREXATE_UNKNOWN_STATUS',
  },
  {
    id: 'liver-valproic-acid',
    kind: 'DRUG_CONDITION',
    drug: 'valproicAcid',
    field: 'liverFunction',
    positiveStatus: 'IMPAIRED',
    level: 'HIGH',
    label: '肝功能受损高风险',
    reason: '肝功能受损时丙戊酸的肝毒性风险显著升高，属于禁忌或需专科评估。',
    evidenceTitle: '肝功能受损：丙戊酸',
    evidenceExcerpt: '丙戊酸可导致严重肝毒性，肝功能受损者风险更高；用药需监测肝功能并由专科医生评估。',
    reference: 'LOCAL_RULE:LIVER_VALPROIC_ACID',
    unknownLabel: '肝功能状态未确认',
    unknownReason: '成员档案未填写肝功能状态；丙戊酸有明确肝毒性，确认前不能假定肝功能正常。',
    unknownEvidenceTitle: '肝功能未知：不能按安全处理',
    unknownEvidenceExcerpt: '肝功能状态未填写，本地规则无法排除丙戊酸在肝功能受损时的毒性风险；不得把“未知”当作正常。',
    unknownReference: 'LOCAL_RULE:LIVER_VALPROIC_ACID_UNKNOWN_STATUS',
  },
  {
    id: 'kidney-metformin',
    kind: 'DRUG_CONDITION',
    drug: 'metformin',
    field: 'kidneyFunction',
    positiveStatus: 'IMPAIRED',
    level: 'MODERATE',
    label: '肾功能受损需核对 eGFR',
    reason: '肾功能受损时二甲双胍需按 eGFR 调整：eGFR 低于 30 mL/min/1.73m² 禁用，30–45 之间通常不建议起始。请核对最近一次肾功能结果。',
    evidenceTitle: '肾功能受损：二甲双胍需核对 eGFR',
    evidenceExcerpt: '二甲双胍主要经肾脏排泄；eGFR 低于 30 mL/min/1.73m² 禁用，30–45 之间通常不建议起始，需按肾功能调整并监测。',
    reference: 'LOCAL_RULE:KIDNEY_METFORMIN_EGFR',
    unknownLabel: '肾功能状态未确认',
    unknownReason: '成员档案未填写肾功能状态；二甲双胍需按 eGFR 决定是否可用，确认前不能假定肾功能正常。',
    unknownEvidenceTitle: '肾功能未知：不能按安全处理',
    unknownEvidenceExcerpt: '肾功能状态未填写，本地规则无法排除二甲双胍在肾功能受损时的乳酸酸中毒风险；不得把“未知”当作正常。',
    unknownReference: 'LOCAL_RULE:KIDNEY_METFORMIN_EGFR_UNKNOWN_STATUS',
  },
];

const aliasesByDrug = new Map<DrugKey, ReadonlySet<string>>(
  (Object.keys(DRUGS) as DrugKey[]).map((key) => [key, new Set(DRUGS[key].aliases.map(normalizeName))]),
);

function matchesDrug(keys: readonly string[], drug: DrugKey): boolean {
  const aliases = aliasesByDrug.get(drug);
  return Boolean(aliases) && keys.some((key) => aliases!.has(key));
}

function itemLabel(item: CabinetItem): string {
  return item.productName ?? item.chineseGenericName ?? item.id;
}

export type AddProfileRuleEvidence = (title: string, excerpt: string, reference: string) => string;

// Food is not a structured cabinet category. Report this once per analysis, not as a guessed pair.
export const FOOD_COVERAGE_WARNING = '药物与食物相互作用：UNKNOWN（本地规则未覆盖，无法判断）。';

function historyNameKey(name: string): string {
  return ingredientKey({ labelName: name, inn: null, rxcui: null, dosePerIntake: null });
}

/**
 * Deterministic profile rules. They run only when a FamilyProfile is supplied,
 * and an unanswered medical question is never treated as a negative answer.
 */
export function evaluateProfileRules(
  profile: FamilyProfile,
  items: readonly CabinetItem[],
  addEvidence: AddProfileRuleEvidence,
): ConflictReport['findings'] {
  const findings: ConflictReport['findings'] = [];
  const allergens = new Set(profile.allergies.status === 'REPORTED'
    ? profile.allergies.entries.map(historyNameKey).filter(Boolean) : []);
  for (const item of items) {
    const keys = [...new Set(item.ingredients.flatMap((ingredient) => [
      ingredientKey(ingredient),
      ingredient.inn ? historyNameKey(ingredient.inn) : '',
      ingredient.labelName ? historyNameKey(ingredient.labelName) : '',
    ]).filter((key): key is string => Boolean(key)))];
    if (!keys.length) continue;
    if (allergens.size) {
      // Match whole confirmed names only, never a product, drug class, substring or bare RxCUI.
      const matches = new Map<string, string>();
      for (const { inn, labelName } of item.ingredients) {
        for (const name of [labelName, inn]) {
          if (!name) continue;
          const key = historyNameKey(name);
          if (allergens.has(key) && !matches.has(key)) matches.set(key, normalizeName(name));
        }
      }
      if (matches.size) {
        const names = [...matches.values()].join('、');
        const evidenceId = addEvidence('已报告过敏史与成分重合',
          `成员自报过敏史与已确认的活性成分名称归一化后完全匹配：${names}。仅核对名称，不判定过敏反应的严重程度。`,
          'LOCAL_RULE:ALLERGY_INGREDIENT_MATCH');
        findings.push({
          id: `profile-rule-allergy-${item.id}`,
          kind: 'ALLERGY',
          itemIds: [item.id],
          subject: `${itemLabel(item)} · 过敏史匹配：${names}`,
          assessment: RiskAssessmentSchema.parse({ level: 'HIGH', reason: '已报告的过敏原与该条目成分重合，请尽快与医生或药师核对。', evidenceIds: [evidenceId] }),
        });
      }
    }
    for (const rule of RULES) {
      if (!matchesDrug(keys, rule.drug)) continue;
      const status: ProfileStatus = profile[rule.field];
      if (status === rule.positiveStatus) {
        const evidenceId = addEvidence(rule.evidenceTitle, rule.evidenceExcerpt, rule.reference);
        findings.push({
          id: `profile-rule-${rule.id}-${item.id}`,
          kind: rule.kind,
          itemIds: [item.id],
          subject: `${itemLabel(item)} · ${rule.label}`,
          assessment: RiskAssessmentSchema.parse({ level: rule.level, reason: rule.reason, evidenceIds: [evidenceId] }),
        });
      } else if (status === 'UNKNOWN') {
        const evidenceId = addEvidence(rule.unknownEvidenceTitle, rule.unknownEvidenceExcerpt, rule.unknownReference);
        findings.push({
          id: `profile-rule-${rule.id}-unknown-${item.id}`,
          kind: rule.kind,
          itemIds: [item.id],
          subject: `${itemLabel(item)} · ${rule.unknownLabel}`,
          assessment: RiskAssessmentSchema.parse({ level: 'UNKNOWN', basis: 'INCOMPLETE_INPUT', reason: rule.unknownReason, evidenceIds: [evidenceId] }),
        });
      }
    }
  }
  if (items.length && profile.chronicConditions.status === 'REPORTED') {
    const evidenceId = addEvidence('基础病检查覆盖不足',
      '档案中已报告基础病。本地规则未将自由填写的病史与药品建立对应关系，不能据此推断具体禁忌或排除风险。',
      'LOCAL_RULE:REPORTED_CONDITIONS_NOT_COVERED');
    findings.push({
      id: 'profile-rule-reported-conditions',
      kind: 'DRUG_CONDITION',
      itemIds: items.map(({ id }) => id),
      subject: '已报告基础病与用药的关系未核实',
      assessment: RiskAssessmentSchema.parse({ level: 'UNKNOWN', basis: 'INSUFFICIENT_EVIDENCE', reason: '本地规则未覆盖所填基础病与用药的关系，请向医生或药师核对。', evidenceIds: [evidenceId] }),
    });
  }
  return findings;
}
