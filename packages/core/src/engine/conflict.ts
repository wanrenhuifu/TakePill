import { ConflictReportSchema, EvidencePackSchema, RiskAssessmentSchema, RiskLevelSchema } from '@pillclear/shared';
import type { CabinetItem, ConflictReport, DatabaseInteraction, DatabaseReader, EvidencePack, FamilyProfile } from '../types';
import { calculateDailyDoses, type DailyDoseCalculation } from './dose';
import { ingredientKey, normalizeName } from './normalize';
import { evaluateProfileRules } from './profile-rules';

export interface EngineResult {
  readonly report: ConflictReport;
  readonly evidence: EvidencePack;
  readonly warnings: readonly string[];
}

interface EvidenceBuilder {
  add(title: string, excerpt: string, source: 'DDINTER' | 'IDISK' | 'LOCAL_RULE' | 'DAILYMED' | 'MEDLINEPLUS', reference?: string, url?: string): string;
  pack(): EvidencePack;
}

function createEvidenceBuilder(): EvidenceBuilder {
  const items: EvidencePack['items'][number][] = [];
  return {
    add(title, excerpt, source, reference, url) {
      const id = `E${items.length + 1}` as `E${number}`;
      items.push({ id, title, excerpt, sourceReference: reference ?? `local:${source}`, source, ...(url ? { url } : {}) });
      return id;
    },
    pack() { return EvidencePackSchema.parse({ items }); },
  };
}

function highestInteraction(rows: readonly DatabaseInteraction[]): DatabaseInteraction | undefined {
  const rank: Record<DatabaseInteraction['severity'], number> = { MAJOR: 3, MODERATE: 2, MINOR: 1, UNKNOWN: 0 };
  return rows.reduce<DatabaseInteraction | undefined>((best, row) => !best || rank[row.severity] > rank[best.severity] ? row : best, undefined);
}

function assessmentForInteraction(interaction: DatabaseInteraction, evidenceId: string) {
  if (interaction.severity === 'MAJOR') return RiskAssessmentSchema.parse({ level: 'HIGH', reason: '本地 DDInter 数据标记为 Major 级相互作用', evidenceIds: [evidenceId] });
  if (interaction.severity === 'MODERATE' || interaction.severity === 'MINOR') return RiskAssessmentSchema.parse({ level: 'MODERATE', reason: `${interaction.source} 数据提示需要监测或错开服药`, evidenceIds: [evidenceId] });
  return RiskAssessmentSchema.parse({ level: 'UNKNOWN', basis: 'INSUFFICIENT_EVIDENCE', reason: '存在关系记录，但没有可用的等级字段', evidenceIds: [evidenceId] });
}

function riskRank(level: string): number {
  return { HIGH: 4, MODERATE: 3, UNKNOWN: 2, LOW_SAFE: 1 }[level] ?? 0;
}

function hasUnknownDose(
  a: CabinetItem,
  b: CabinetItem,
  doseByIngredient: ReadonlyMap<string, DailyDoseCalculation>,
): boolean {
  const keys = new Set([...a.ingredients, ...b.ingredients].map(ingredientKey));
  for (const key of keys) {
    const summary = doseByIngredient.get(key);
    if (!summary || summary.status === 'UNKNOWN') return true;
  }
  return false;
}

function sharedDoseIssue(
  a: CabinetItem,
  b: CabinetItem,
  doseByIngredient: ReadonlyMap<string, DailyDoseCalculation>,
): DailyDoseCalculation | undefined {
  const bKeys = new Set(b.ingredients.map(ingredientKey));
  for (const key of new Set(a.ingredients.map(ingredientKey))) {
    if (!bKeys.has(key)) continue;
    const summary = doseByIngredient.get(key);
    if (summary && summary.status !== 'WITHIN_LIMIT') return summary;
  }
  return undefined;
}

export function analyzeCabinet(profileId: string, items: readonly CabinetItem[], db: DatabaseReader, calculatedAt = new Date().toISOString(), profile?: FamilyProfile): EngineResult {
  const evidence = createEvidenceBuilder();
  const findings: ConflictReport['findings'] = [];
  const warnings: string[] = [];
  const mappedByIngredient = new Map<string, ReturnType<DatabaseReader['findDrugsByName']>>();

  for (const item of items) {
    if (!item.ingredients.length) {
      const id = evidence.add('缺少成分', '药名已记录，但未确认活性成分，不能排除相互作用或重复摄入。', 'LOCAL_RULE');
      findings.push({ id: `coverage-${item.id}-no-ingredients`, kind: 'COVERAGE_GAP', itemIds: [item.id], subject: item.productName ?? item.chineseGenericName ?? '成分待核对', assessment: { level: 'UNKNOWN', basis: 'INCOMPLETE_INPUT', reason: '未确认活性成分', evidenceIds: [id] } });
    }
    for (const ingredient of item.ingredients) {
      const key = ingredientKey(ingredient);
      if (!key || mappedByIngredient.has(key)) continue;
      const names = [ingredient.inn, ingredient.labelName].filter((value): value is string => Boolean(value));
      const matches = names.flatMap((name) => db.findDrugsByName(name));
      mappedByIngredient.set(key, matches);
      if (matches.length === 0) {
        const evidenceId = evidence.add('成分未在本地库中映射', `未找到 ${ingredient.inn ?? ingredient.labelName ?? ingredient.rxcui ?? '未知成分'} 的结构化药库记录`, 'LOCAL_RULE');
        findings.push({ id: `coverage-${item.id}-${key}`, kind: 'COVERAGE_GAP', itemIds: [item.id], subject: ingredient.inn ?? ingredient.labelName ?? '未知成分', assessment: RiskAssessmentSchema.parse({ level: 'UNKNOWN', basis: 'UNMAPPED_INGREDIENT', reason: '成分未收录，不能推断为安全', evidenceIds: [evidenceId] }) });
        warnings.push(`成分未收录：${ingredient.inn ?? ingredient.labelName ?? ingredient.rxcui ?? '未知成分'}`);
      }
    }
  }

  // Dose accumulation is computed before pair assessment so a pair that shares an
  // over-limit ingredient cannot be reported as LOW_SAFE just because no DDI row exists.
  const dailyDoseSummaries = calculateDailyDoses(items);
  const doseByIngredient = new Map(dailyDoseSummaries.map((summary) => [normalizeName(summary.ingredient), summary]));

  const itemPairs = items.flatMap((a, index) => items.slice(index + 1).map((b) => [a, b] as const));
  for (const [a, b] of itemPairs) {
    const interactions: DatabaseInteraction[] = [];
    for (const ingredientA of a.ingredients) {
      for (const ingredientB of b.ingredients) {
        const rowsA = mappedByIngredient.get(ingredientKey(ingredientA)) ?? [];
        const rowsB = mappedByIngredient.get(ingredientKey(ingredientB)) ?? [];
        for (const drugA of rowsA) for (const drugB of rowsB) interactions.push(...db.findInteractions(drugA.id, drugB.id));
      }
    }
    const interaction = highestInteraction(interactions);
    const isMappedName = (item: CabinetItem, name: string, sourceId: string) => item.ingredients.some(ingredient => ingredientKey(ingredient) === name && mappedByIngredient.get(name)?.some(row => row.sourceId === sourceId));
    const statinPair = (isMappedName(a, 'atorvastatin', 'DDInter133') && isMappedName(b, 'red yeast rice', 'DSI007133')) || (isMappedName(b, 'atorvastatin', 'DDInter133') && isMappedName(a, 'red yeast rice', 'DSI007133'));
    const classInteraction = statinPair && (!interaction || interaction.severity === 'UNKNOWN') ? db.findDrugsByName('D000070').flatMap(statin => db.findDrugsByName('red yeast rice').filter(rice => rice.sourceId === 'DSI007133').flatMap(rice => db.findInteractions(statin.id, rice.id))).find(row => row.source === 'IDISK' && row.relation === 'interacts_with') : undefined;
    const sharedIssue = sharedDoseIssue(a, b, doseByIngredient);
    let assessment;
    if (classInteraction) {
      const classId = evidence.add('红曲米与他汀类：潜在相互作用', 'iDISK 收录红曲米与他汀类的关系（MSKCC）；原记录未分级，非阿托伐他汀单药研究。', 'IDISK', `DSI007133 → D000070 · ${classInteraction.sourceRecord}`, 'https://www.mskcc.org/cancer-care/integrative-medicine/herbs/red-yeast-rice');
      const drugId = evidence.add('阿托伐他汀的类别', 'DailyMed 的 Lipitor 说明书列明阿托伐他汀为 HMG-CoA 还原酶抑制剂（他汀类）。', 'DAILYMED', 'DailyMed Lipitor 说明书', 'https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=a60cc18b-0631-4cf0-b021-9f52224ece65');
      assessment = RiskAssessmentSchema.parse({ level: 'MODERATE', reason: '类级证据提示潜在相互作用，原始资料未对这一具体组合分级；请向药师核对，不能据此推断错开服用即可。', evidenceIds: [classId, drugId] });
    } else if (interaction) {
      const evidenceId = evidence.add(`${interaction.source} 相互作用`, interaction.evidenceText ?? `${interaction.source} ${interaction.severity} ${interaction.relation}`, interaction.source === 'DDINTER' ? 'DDINTER' : 'IDISK', interaction.sourceRecord);
      assessment = assessmentForInteraction(interaction, evidenceId);
    } else if (sharedIssue) {
      const evidenceId = evidence.add('同成分重复摄入', `${sharedIssue.ingredient} 在两种药品中重复出现，日累计状态为 ${sharedIssue.status}`, 'LOCAL_RULE');
      assessment = sharedIssue.status === 'ABOVE_LIMIT'
        ? RiskAssessmentSchema.parse({ level: 'HIGH', reason: '双方含同一成分且日累计超过上限，不能用“无相互作用”代表安全', evidenceIds: [evidenceId] })
        : RiskAssessmentSchema.parse({ level: 'UNKNOWN', basis: 'INSUFFICIENT_EVIDENCE', reason: '双方含同一成分，但日剂量无法完成核算', evidenceIds: [evidenceId] });
    } else if (!a.ingredients.length || !b.ingredients.length || [...a.ingredients, ...b.ingredients].some((ingredient) => (mappedByIngredient.get(ingredientKey(ingredient)) ?? []).length === 0)) {
      const evidenceId = evidence.add('组合存在成分覆盖缺口', '至少一项成分未被本地结构化药库映射', 'LOCAL_RULE');
      assessment = RiskAssessmentSchema.parse({ level: 'UNKNOWN', basis: 'UNMAPPED_INGREDIENT', reason: '无法对未收录成分作出安全结论', evidenceIds: [evidenceId] });
    } else if (hasUnknownDose(a, b, doseByIngredient)) {
      const evidenceId = evidence.add('日剂量阈值不足', '成分已映射且未见相互作用记录，但至少一项成分缺少可核对的日剂量安全阈值', 'LOCAL_RULE');
      assessment = RiskAssessmentSchema.parse({ level: 'UNKNOWN', basis: 'INSUFFICIENT_EVIDENCE', reason: '缺少日剂量安全阈值，不能把“无相互作用记录”当作安全结论', evidenceIds: [evidenceId] });
    } else {
      const evidenceId = evidence.add('本地库未发现相互作用', '双方已映射成分在本地相互作用表中没有记录', 'LOCAL_RULE');
      assessment = RiskAssessmentSchema.parse({ level: 'LOW_SAFE', basis: 'EXPLICIT_NO_CONFLICT_AND_WITHIN_LIMIT', reason: '本地结构化库未发现相互作用', evidenceIds: [evidenceId] });
    }
    const thyroidCalciumPair = (isMappedName(a, 'levothyroxine', 'DDInter1064') && isMappedName(b, 'calcium carbonate', 'DDInter271')) || (isMappedName(b, 'levothyroxine', 'DDInter1064') && isMappedName(a, 'calcium carbonate', 'DDInter271'));
    const thyroidCalcium = thyroidCalciumPair && assessment.level === 'MODERATE' && interactions.some(row => row.source === 'DDINTER' && row.severity === 'MODERATE');
    let spacing: ConflictReport['findings'][number]['spacing'];
    if (thyroidCalcium) {
      const evidenceId = evidence.add('左甲状腺素与碳酸钙的时间要求', 'MedlinePlus：左甲状腺素通常空腹于早餐前 30–60 分钟服用；与碳酸钙前后至少间隔 4 小时。具体安排以处方和药师意见为准。', 'MEDLINEPLUS', 'Levothyroxine · MedlinePlus Drug Information', 'https://medlineplus.gov/druginfo/meds/a682461.html');
      assessment = { ...assessment, evidenceIds: [...assessment.evidenceIds, evidenceId] };
      spacing = { evidenceId, minimumGapHours: 4, morningNote: '若处方安排在早晨服用左甲状腺素，说明书参考为空腹、早餐前 30–60 分钟。', otherMedicationNote: '碳酸钙与左甲状腺素前后至少间隔 4 小时；实际时段请结合处方频次与药师核对。' };
    }
    findings.push({ id: `pair-${a.id}-${b.id}`, kind: statinPair ? 'DRUG_SUPPLEMENT' : 'DRUG_DRUG', itemIds: [a.id, b.id], subject: `${a.productName ?? a.id} + ${b.productName ?? b.id}`, assessment, ...(spacing ? { spacing } : {}) });
  }

  if (profile) {
    if (profile.id !== profileId) throw new Error('成员档案与药箱成员不一致');
    findings.push(...evaluateProfileRules(profile, items, (title, excerpt, reference) => evidence.add(title, excerpt, 'LOCAL_RULE', reference)));
  }

  const dailyDoses = dailyDoseSummaries.map((summary) => {
    if (summary.status === 'UNKNOWN') {
      const evidenceId = evidence.add('日剂量无法完成核算', summary.reason ?? '缺少该成分的剂量安全上限或可换算单位', 'LOCAL_RULE');
      return { ingredient: summary.ingredient, contributions: summary.contributions, status: 'UNKNOWN' as const, total: null, limit: summary.limit, reason: summary.reason ?? '日剂量证据不足', evidenceIds: [evidenceId] };
    }
    if (!summary.total || !summary.limit) throw new Error('日剂量结果缺少 total 或 limit');
    const evidenceId = evidence.add('日剂量规则', `${summary.ingredient} 日累计 ${summary.total.amount}${summary.total.unit}，上限 ${summary.limit.amount}${summary.limit.unit}`, 'LOCAL_RULE');
    if (summary.status === 'ABOVE_LIMIT') {
      findings.push({ id: `dose-${summary.ingredient}`, kind: 'DUPLICATE_INGREDIENT', itemIds: summary.contributions.map(({ itemId }) => itemId), subject: `${summary.ingredient} 日累计超限`, assessment: RiskAssessmentSchema.parse({ level: 'HIGH', reason: '同成分日累计超过内置成人安全上限', evidenceIds: [evidenceId] }) });
    }
    return { ingredient: summary.ingredient, contributions: summary.contributions, status: summary.status, total: summary.total, limit: summary.limit, evidenceIds: [evidenceId] };
  });

  if (items.length > 0 && findings.length === 0) {
    const evidenceId = evidence.add('药箱检查结果', '没有可生成的成分或配对证据', 'LOCAL_RULE');
    findings.push({ id: 'empty-analysis', kind: 'COVERAGE_GAP', itemIds: items.map(({ id }) => id), subject: '分析信息不完整', assessment: RiskAssessmentSchema.parse({ level: 'UNKNOWN', basis: 'INCOMPLETE_INPUT', reason: '缺少可用于判定的剂量或相互作用信息', evidenceIds: [evidenceId] }) });
  }
  const overallRisk = findings.reduce((level, finding) => riskRank(finding.assessment.level) > riskRank(level) ? finding.assessment.level : level, 'LOW_SAFE');
  const finalRisk = overallRisk === 'LOW_SAFE' && (findings.length === 0 || dailyDoses.some(({ status }) => status === 'UNKNOWN')) ? 'UNKNOWN' : overallRisk;
  const report = ConflictReportSchema.parse({
    profileId, calculatedAt, overallRisk: RiskLevelSchema.parse(finalRisk), findings, dailyDoses,
  });
  return { report, evidence: evidence.pack(), warnings };
}
