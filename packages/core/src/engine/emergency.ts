import {
  EmergencyHandoverCardSchema,
  UncertaintyFallbackGuidanceSchema,
  type AnalysisResult,
  type CabinetItem,
  type EmergencyHandoverCard,
  type FamilyProfile,
  type UncertaintyFallbackGuidance,
} from '@takepill/shared';
import type { GuardrailReason } from '../guardrails/pre';

const REASON_LABELS: Record<GuardrailReason, string> = {
  ACUTE_SYMPTOMS: '急性重症信号',
  SUSPECTED_OVERDOSE: '疑似过量或误服',
  PRESCRIPTION_REQUEST: '涉及开具处方请求',
  UNSUPERVISED_PRESCRIPTION_CHANGE: '涉及自行停换处方药',
};

function formatHistorySummary(history: FamilyProfile['allergies']): string {
  if (history.status === 'UNKNOWN') return '未填写（需向本人或家属核实）';
  if (history.status === 'NONE_REPORTED') return '无已知记录';
  return history.entries.join('、');
}

function formatFrequencySummary(frequency: CabinetItem['frequency']): string {
  if (frequency.kind === 'DAILY') return `每日 ${frequency.dosesPerDay} 次`;
  if (frequency.kind === 'AS_NEEDED') {
    return frequency.maxDosesPerDay === null ? '按需（上限未知）' : `按需（每日最多 ${frequency.maxDosesPerDay} 次）`;
  }
  return '频次未填写';
}

function formatMedicationLine(item: CabinetItem): string {
  const name = item.productName ?? item.chineseGenericName ?? item.id;
  const ingredients = item.ingredients.length
    ? item.ingredients
      .map((ing) => {
        const label = ing.labelName && ing.inn && ing.labelName !== ing.inn
          ? `${ing.labelName}（${ing.inn}）`
          : ing.labelName ?? ing.inn ?? `RxCUI ${ing.rxcui}`;
        const dose = ing.dosePerIntake ? `${ing.dosePerIntake.amount}${ing.dosePerIntake.unit}/次` : '单次剂量未知';
        return `${label} ${dose}`;
      })
      .join('，')
    : '成分待核对';
  return `${name}（${ingredients}；${formatFrequencySummary(item.frequency)}）`;
}

export interface BuildEmergencyHandoverCardInput {
  readonly profile: FamilyProfile;
  readonly cabinet: readonly CabinetItem[];
  readonly reason: GuardrailReason;
  readonly triggerSummary: string;
  readonly generatedAt?: string;
}

export function buildEmergencyHandoverCard(input: BuildEmergencyHandoverCardInput): EmergencyHandoverCard {
  const generatedAt = input.generatedAt ?? new Date().toISOString();
  const activeMedications = input.cabinet
    .filter((item) => item.status !== 'STOPPED')
    .map(formatMedicationLine);
  const allergiesSummary = formatHistorySummary(input.profile.allergies);
  const chronicConditionsSummary = formatHistorySummary(input.profile.chronicConditions);
  const emergencyContacts = input.profile.emergencyContacts ?? [];

  const lines: string[] = [
    `【紧急用药交接卡】`,
    `时间：${generatedAt}`,
    `成员：${input.profile.displayName}`,
    `触发类型：${REASON_LABELS[input.reason]}`,
    `情况摘要：${input.triggerSummary}`,
    `在用药物：${activeMedications.length ? activeMedications.join('；') : '暂无已记录在用药物'}`,
    `过敏史：${allergiesSummary}`,
    `基础病：${chronicConditionsSummary}`,
  ];

  if (emergencyContacts.length > 0) {
    const contactText = emergencyContacts
      .map((contact) => {
        const parts = [
          contact.name,
          contact.relation ? `(${contact.relation})` : '',
          contact.phone ? `电话:${contact.phone}` : '',
          contact.wechatNote ? `微信:${contact.wechatNote}` : '',
        ].filter(Boolean);
        return parts.join(' ');
      })
      .join('；');
    lines.push(`紧急联系人：${contactText}`);
  }

  lines.push('提示：请立即拨打 120 或前往急诊，切勿等待 AI 回答。');

  return EmergencyHandoverCardSchema.parse({
    generatedAt,
    profileDisplayName: input.profile.displayName,
    reason: input.reason,
    triggerSummary: input.triggerSummary,
    activeMedications,
    allergiesSummary,
    chronicConditionsSummary,
    emergencyContacts,
    plainTextForWeChat: lines.join('\n'),
  });
}

export function buildUncertaintyFallbackGuidance(analysis: AnalysisResult): UncertaintyFallbackGuidance {
  const unknownFindings = analysis.report.findings.filter((finding) => finding.assessment.level === 'UNKNOWN');
  const unknownDoses = analysis.report.dailyDoses.filter((dose) => dose.status === 'UNKNOWN');

  const reasonsSet = new Set<string>();
  const subjects: string[] = [];

  for (const finding of unknownFindings) {
    reasonsSet.add(`${finding.subject}：${finding.assessment.reason}`);
    if (!subjects.includes(finding.subject)) subjects.push(finding.subject);
  }
  for (const dose of unknownDoses) {
    reasonsSet.add(`${dose.ingredient}：${dose.reason}`);
    if (!subjects.includes(dose.ingredient)) subjects.push(dose.ingredient);
  }

  if (reasonsSet.size === 0) {
    reasonsSet.add('当前分析存在尚未核实的信息或数据覆盖缺口，不能确认整体安全。');
  }

  const focusSubject = subjects[0] ?? '本次准备核对的药品/组合';
  const doseSubject = unknownDoses[0]?.ingredient ?? focusSubject;
  const hasUnverifiedProvenance = unknownFindings.some((finding) => finding.id.startsWith('provenance-'));

  const q1 = hasUnverifiedProvenance
    ? `我口头/凭记忆提到的「${focusSubject}」实际有效成分和含量是否与药盒说明书一致？`
    : `「${focusSubject}」和目前在用的其他药品/保健品是否存在尚未被普通查询覆盖的相互作用或重复成分？`;
  const q2 = `结合我的年龄段、肝肾情况和既往史，「${doseSubject}」目前单次及每日最大安全用量是多少？`;
  const q3 = `在完成核实前，我现在是先暂停叠加使用，还是可以按原计划继续？如果出现哪些症状需要立刻去急诊？`;

  return UncertaintyFallbackGuidanceSchema.parse({
    safestFallbackAction: '在未向药师或医生核实前，先暂停叠加服用该候选药/复方药；若已经服用且出现不适，请立即就医。',
    reasons: [...reasonsSet],
    pharmacistQuestions: [q1, q2, q3],
  });
}
