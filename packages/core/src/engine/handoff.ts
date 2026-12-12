import {
  HandoffCardInputSchema,
  HandoffCardSnapshotSchema,
  HandoffShareFieldsSchema,
  type CabinetItem,
  type EvidenceItem,
  type FamilyProfile,
  type HandoffCardInput,
  type HandoffCardSnapshot,
  type HandoffRiskFinding,
} from '@takepill/shared';

const ageLabels: Record<FamilyProfile['ageGroup'], string> = {
  INFANT: '婴儿', CHILD: '儿童', ADOLESCENT: '青少年', ADULT: '成人', OLDER_ADULT: '老年人', UNKNOWN: '未填写',
};
const sexLabels: Record<FamilyProfile['sex'], string> = {
  FEMALE: '女', MALE: '男', INTERSEX: '其他', UNKNOWN: '未填写',
};
const statusLabels: Record<FamilyProfile['pregnancy'], string> = {
  YES: '是', NO: '否', UNKNOWN: '未填写', NOT_APPLICABLE: '不适用',
};
const organLabels: Record<FamilyProfile['liverFunction'], string> = {
  NORMAL: '正常', IMPAIRED: '异常', UNKNOWN: '未填写',
};

function historyLabel(history: FamilyProfile['allergies']): string {
  if (history.status === 'UNKNOWN') return '未填写';
  if (history.status === 'NONE_REPORTED') return '无已知';
  return history.entries.join('、');
}

function frequencyLabel(frequency: CabinetItem['frequency']): string {
  if (frequency.kind === 'DAILY') return `每日 ${frequency.dosesPerDay} 次`;
  if (frequency.kind === 'AS_NEEDED') {
    return frequency.maxDosesPerDay === null ? '按需（每日最多次数未填写）' : `按需（每日最多 ${frequency.maxDosesPerDay} 次）`;
  }
  return '频次未填写';
}

function ingredientLine({ labelName, inn, rxcui, dosePerIntake }: CabinetItem['ingredients'][number]): string {
  const name = labelName && inn && labelName !== inn ? `${labelName}（${inn}）` : labelName ?? inn ?? `RxCUI ${rxcui}`;
  return `${name}：${dosePerIntake ? `每次 ${dosePerIntake.amount} ${dosePerIntake.unit}` : '单次剂量未填写'}`;
}

function formatEvidenceLines(evidenceIds: readonly string[], evidenceById: ReadonlyMap<string, EvidenceItem>): string[] {
  return [...new Set(evidenceIds)].flatMap((id) => {
    const entry = evidenceById.get(id);
    if (!entry) return [`[${id}] 证据正文不可用`];
    return [
      `[${id}] ${entry.title} · ${entry.source} · ${entry.sourceReference}`,
      entry.excerpt,
      ...(entry.source === 'OPENFDA_FAERS' ? [entry.limitation] : []),
      ...(entry.url ? [entry.url] : []),
    ];
  });
}

export function buildHandoffSnapshot(rawInput: HandoffCardInput): HandoffCardSnapshot {
  const input = HandoffCardInputSchema.parse(rawInput);
  const share = HandoffShareFieldsSchema.parse(input.shareFields ?? {});
  const generatedAt = input.generatedAt ?? new Date().toISOString();
  const { profile, cabinet, analysis } = input;
  const excludedFields: string[] = [];

  const profileFields: { label: string; value: string }[] = [{ label: '成员', value: profile.displayName }];
  if (share.includeAgeGroup) profileFields.push({ label: '年龄段', value: ageLabels[profile.ageGroup] });
  else excludedFields.push('年龄段');

  if (share.includeSex) profileFields.push({ label: '性别', value: sexLabels[profile.sex] });
  else excludedFields.push('性别');

  if (share.includePregnancy) profileFields.push({ label: '孕期', value: statusLabels[profile.pregnancy] });
  else excludedFields.push('孕期');

  if (share.includeBreastfeeding) profileFields.push({ label: '哺乳期', value: statusLabels[profile.breastfeeding] });
  else excludedFields.push('哺乳期');

  if (share.includeAllergies) profileFields.push({ label: '过敏史', value: historyLabel(profile.allergies) });
  else excludedFields.push('过敏史');

  if (share.includeOrganFunction) {
    profileFields.push({ label: '肝功能', value: organLabels[profile.liverFunction] });
    profileFields.push({ label: '肾功能', value: organLabels[profile.kidneyFunction] });
  } else {
    excludedFields.push('肝功能', '肾功能');
  }

  if (share.includeChronicConditions) profileFields.push({ label: '基础病', value: historyLabel(profile.chronicConditions) });
  else excludedFields.push('基础病');

  const medications = share.includeMedications
    ? cabinet.filter(item => item.status !== 'STOPPED').map((item) => ({
      id: item.id,
      name: item.productName ?? item.chineseGenericName ?? '未命名',
      frequency: frequencyLabel(item.frequency),
      ingredients: item.ingredients.length ? item.ingredients.map(ingredientLine) : ['成分未填写'],
    }))
    : [];
  if (!share.includeMedications) excludedFields.push('在服药物与保健品清单');

  const evidenceById = new Map((analysis?.evidence.items ?? []).map((entry) => [entry.id, entry]));
  const mapFinding = (finding: NonNullable<typeof analysis>['report']['findings'][number]): HandoffRiskFinding => ({
    id: finding.id,
    level: finding.assessment.level,
    subject: finding.subject,
    reason: finding.assessment.reason,
    evidenceLines: formatEvidenceLines(finding.assessment.evidenceIds, evidenceById),
  });

  const risks = (analysis?.report.findings ?? [])
    .filter(({ assessment }) => assessment.level === 'HIGH' || assessment.level === 'MODERATE')
    .map(mapFinding);

  const unknownGaps: HandoffRiskFinding[] = share.includeUnknownGaps
    ? [
      ...(analysis?.report.findings ?? []).filter(({ assessment }) => assessment.level === 'UNKNOWN').map(mapFinding),
      ...(analysis?.report.dailyDoses ?? [])
        .filter((dose): dose is Extract<typeof dose, { status: 'UNKNOWN' }> => dose.status === 'UNKNOWN')
        .map((dose) => ({
          id: `dose-unknown-${dose.ingredient}`,
          level: 'UNKNOWN' as const,
          subject: `${dose.ingredient} 日剂量未核实`,
          reason: dose.reason,
          evidenceLines: formatEvidenceLines(dose.evidenceIds, evidenceById),
        })),
    ]
    : [];
  if (!share.includeUnknownGaps) excludedFields.push('未知项与数据缺口');

  // Finding text, identifiers, citations and warnings can repeat any excluded health field.
  const redact = !share.includeMedications || !share.includeAgeGroup || !share.includeSex || !share.includePregnancy ||
    !share.includeBreastfeeding || !share.includeAllergies || !share.includeOrganFunction || !share.includeChronicConditions;
  const safeFindings = (rows: HandoffRiskFinding[]) => !redact ? rows : rows.map(({ level }, index) => ({
    id: 'redacted-' + level + '-' + index, level, subject: '核对项 ' + (index + 1),
    reason: '已按分享选择隐藏详情，请在本人设备上与医生或药师核对。', evidenceLines: [],
  }));
  if (redact) excludedFields.push('可能涉及隐藏资料的风险详情、证据原文和提示正文');
  const warnings = !share.includeWarnings ? [] : redact && input.warnings.length
    ? ['存在尚需核对的提示，已隐藏原文。'] : input.warnings;
  if (!share.includeWarnings && input.warnings.length > 0) excludedFields.push('检查提示');

  return HandoffCardSnapshotSchema.parse({
    title: '就医沟通一页纸',
    generatedAt,
    calculatedAt: analysis?.report.calculatedAt ?? null,
    versions: analysis?.report.versions ?? null,
    overallRisk: analysis?.report.overallRisk ?? null,
    profileFields,
    medications,
    medicationsOmitted: !share.includeMedications,
    risks: safeFindings(risks),
    unknownGaps: safeFindings(unknownGaps),
    warnings,
    excludedFields,
    disclaimers: [
      '仅供与医生或药师沟通参考，不替代诊疗、处方或急救服务；请勿据此自行开始、停用、减量或替换处方药。急症请联系当地急救服务。',
      '未发现相互作用或资料不足（UNKNOWN）均不代表临床保证安全。',
    ],
  });
}
