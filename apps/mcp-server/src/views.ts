import { MANDATORY_DISCLAIMER } from '@takepill/core';
import type {
  CabinetAuditResult,
  CabinetItem,
  EvidenceItem,
  FamilyProfile,
  LocalWorkspaceBackup,
  RiskLevel,
} from '@takepill/shared';

const AGE_LABELS: Record<FamilyProfile['ageGroup'], string> = {
  INFANT: '婴儿',
  CHILD: '儿童',
  ADOLESCENT: '青少年',
  ADULT: '成人',
  OLDER_ADULT: '老年人',
  UNKNOWN: '未知',
};

const SEX_LABELS: Record<FamilyProfile['sex'], string> = {
  FEMALE: '女',
  MALE: '男',
  INTERSEX: '其他',
  UNKNOWN: '未知',
};

const STATUS_LABELS: Record<FamilyProfile['pregnancy'], string> = {
  YES: '是',
  NO: '否',
  NOT_APPLICABLE: '不适用',
  UNKNOWN: '未知',
};

const ORGAN_LABELS: Record<FamilyProfile['liverFunction'], string> = {
  NORMAL: '正常',
  IMPAIRED: '异常',
  UNKNOWN: '未知',
};

const CATEGORY_LABELS: Record<CabinetItem['category'], string> = {
  MEDICATION: '药品',
  SUPPLEMENT: '保健品/补充剂',
  UNKNOWN: '未分类',
};

const RISK_LABELS: Record<RiskLevel, string> = {
  HIGH: 'HIGH（高风险 · 红）',
  MODERATE: 'MODERATE（需注意 · 黄）',
  LOW_SAFE: 'LOW_SAFE（覆盖内未见已知问题 · 绿）',
  UNKNOWN: 'UNKNOWN（资料不足/未知 · 灰）',
};

function historyLabel(history: FamilyProfile['allergies']): string {
  if (history.status === 'UNKNOWN') return '未知';
  if (history.status === 'NONE_REPORTED') return '未报告';
  return history.entries.join('、');
}

function frequencyLabel(frequency: CabinetItem['frequency']): string {
  if (frequency.kind === 'DAILY') return `每日 ${frequency.dosesPerDay} 次`;
  if (frequency.kind === 'AS_NEEDED') {
    return frequency.maxDosesPerDay === null
      ? '按需（每日上限未知）'
      : `按需（每日最多 ${frequency.maxDosesPerDay} 次）`;
  }
  return '频次未知';
}

function sourceLabel(source: CabinetItem['source']): string {
  if (source === 'IMAGE') return '图片核对';
  if (source === 'MANUAL') return '手动录入';
  return '来源待核对';
}

function itemDisplayName(item: CabinetItem): string {
  return item.productName ?? item.chineseGenericName ?? item.id;
}

const PROVENANCE_VIEW_LABELS: Record<NonNullable<CabinetItem['ingredients'][number]['provenance']>, string> = {
  PACKAGE_INSERT_PHOTO: '拍说明书核实',
  COMMERCIAL_DB: '商业库核实',
  MODEL_MEMORY: '模型记忆·未核实',
  USER_VERBAL: '用户口述·未核实',
  UNKNOWN: '来源待核实',
};

function formatIngredients(item: CabinetItem): string {
  if (!item.ingredients.length) return '成分待核对';
  return item.ingredients
    .map((ing) => {
      const name = ing.labelName && ing.inn && ing.labelName !== ing.inn
        ? `${ing.labelName}（${ing.inn}）`
        : ing.labelName ?? ing.inn ?? `RxCUI ${ing.rxcui}`;
      const provTag = ing.provenance ? ` [${PROVENANCE_VIEW_LABELS[ing.provenance]}]` : '';
      return ing.dosePerIntake ? `${name}${provTag} ${ing.dosePerIntake.amount} ${ing.dosePerIntake.unit}/次` : `${name}${provTag}（剂量未知）`;
    })
    .join('；');
}

function formatItemLine(item: CabinetItem): string {
  const statusText = item.status === 'STOPPED'
    ? `已停用${item.stoppedAt ? `（${item.stoppedAt}）` : ''}`
    : item.status === 'ACTIVE'
      ? '在用'
      : '状态待核对（计入体检）';
  const meta = [CATEGORY_LABELS[item.category], statusText, sourceLabel(item.source), item.specification, item.route]
    .filter(Boolean)
    .join(' · ');
  const note = item.usageNote ? `；备注：${item.usageNote}` : '';
  return `- **${itemDisplayName(item)}**（ID: \`${item.id}\`） — ${meta}\n  - 成分：${formatIngredients(item)}｜频次：${frequencyLabel(item.frequency)}${note}`;
}

export function renderEmptyCabinetSummaryMarkdown(): string {
  return [
    '# 家庭成员与药箱总览',
    '',
    '> 自动生成视图：权威数据以 `家庭药箱/workspace.json` 为准，请勿直接手改本文件（不含 API Key 或模型配置）。',
    '',
    '当前还没有已建档的家庭成员或药箱记录。',
    '',
    '你可以直接对恢复子说：',
    '- 「帮我建一个爸爸的档案，65岁男性，肝肾正常，青霉素过敏」',
    '- 「把桌面上导出的 TakePill Web 备份 JSON 导入进家庭药箱」',
    '- 把药盒照片放进 `家庭药箱/随手记/` 后说：「帮我整理随手记里的药盒照片」',
    '- 「先跑一个感冒药叠加演示看看效果」',
    '',
    `> ${MANDATORY_DISCLAIMER}`,
    '',
  ].join('\n');
}

export function renderCabinetSummaryMarkdown(
  workspace: LocalWorkspaceBackup,
  options?: { readonly updatedAt?: string },
): string {
  const updatedAt = options?.updatedAt ?? workspace.exportedAt;
  const lines: string[] = [
    '# 家庭成员与药箱总览',
    '',
    `> 自动生成视图：权威数据以 \`家庭药箱/workspace.json\` 为准，请勿直接手改本文件。更新时间：${updatedAt} · 成员 ${workspace.profiles.length} 人 · 药品条目 ${workspace.cabinetItems.length} 条（不含 API Key 或模型配置）。`,
    '',
  ];

  if (!workspace.profiles.length) {
    lines.push('当前还没有已建档的家庭成员，可以直接对恢复子说想先为哪位家人建档。', '');
    lines.push(`> ${MANDATORY_DISCLAIMER}`, '');
    return lines.join('\n');
  }

  const sortedProfiles = [...workspace.profiles].sort((a, b) => a.id.localeCompare(b.id));
  for (const profile of sortedProfiles) {
    lines.push(`## ${profile.displayName}（\`${profile.id}\`）`, '');
    lines.push(
      `- **年龄段**：${AGE_LABELS[profile.ageGroup]}｜**性别**：${SEX_LABELS[profile.sex]}｜**孕期**：${STATUS_LABELS[profile.pregnancy]}｜**哺乳期**：${STATUS_LABELS[profile.breastfeeding]}`,
    );
    lines.push(
      `- **肝功能**：${ORGAN_LABELS[profile.liverFunction]}｜**肾功能**：${ORGAN_LABELS[profile.kidneyFunction]}｜**过敏史**：${historyLabel(profile.allergies)}｜**慢性基础病**：${historyLabel(profile.chronicConditions)}`,
    );
    lines.push('');

    const memberItems = workspace.cabinetItems
      .filter((item) => item.profileId === profile.id)
      .sort((a, b) => a.id.localeCompare(b.id));
    const activeItems = memberItems.filter((item) => item.status !== 'STOPPED');
    const stoppedItems = memberItems.filter((item) => item.status === 'STOPPED');

    lines.push(`### 在用 / 计入体检（${activeItems.length} 条）`);
    if (!activeItems.length) {
      lines.push('- 暂无在用药品条目。');
    } else {
      for (const item of activeItems) lines.push(formatItemLine(item));
    }
    lines.push('');

    if (stoppedItems.length) {
      lines.push(`### 已停用（${stoppedItems.length} 条，不计入体检）`);
      for (const item of stoppedItems) lines.push(formatItemLine(item));
      lines.push('');
    }
  }

  lines.push(`> ${MANDATORY_DISCLAIMER}`, '');
  return lines.join('\n');
}

function formatEvidenceItem(item: EvidenceItem): string {
  const parts = [`- **[${item.id}] ${item.title}** · \`${item.source}\` · \`${item.sourceReference}\``, `  - ${item.excerpt}`];
  if (item.source === 'OPENFDA_FAERS') parts.push(`  - 限制说明：${item.limitation}`);
  if (item.url) parts.push(`  - 来源：${item.url}`);
  return parts.join('\n');
}

export function renderAuditReportMarkdown(audit: CabinetAuditResult, profile?: FamilyProfile): string {
  const { report, evidence, riskMatrix, warnings, versions } = audit;
  const memberTitle = profile ? `${profile.displayName}（\`${report.profileId}\`）` : `\`${report.profileId}\``;
  const lines: string[] = [
    `# 全药箱安全体检报告 — ${profile?.displayName ?? report.profileId}`,
    '',
    `- **成员**：${memberTitle}`,
    `- **计算时间**：${report.calculatedAt}`,
    `- **规则版本**：\`${versions.ruleVersion}\``,
    `- **药库版本**：\`${versions.databaseVersion}\``,
    `- **总体风险**：**${RISK_LABELS[report.overallRisk]}**`,
    `- **核对在用条目数**：${audit.itemIds.length}（${audit.itemIds.map((id) => `\`${id}\``).join('、') || '无'}）`,
    '',
  ];

  lines.push('## 同成分日剂量累计');
  if (!report.dailyDoses.length) {
    lines.push('- 无可统计的同成分日剂量条目。');
  } else {
    for (const dose of report.dailyDoses) {
      const refs = dose.evidenceIds.map((id) => `[${id}]`).join(' ');
      if (dose.status === 'UNKNOWN') {
        lines.push(`- **${dose.ingredient}**：UNKNOWN — ${dose.reason}${refs ? ` ${refs}` : ''}`);
      } else {
        const tag = dose.status === 'ABOVE_LIMIT' ? '超过上限（ABOVE_LIMIT）' : '未超参考上限（WITHIN_LIMIT）';
        lines.push(`- **${dose.ingredient}**：${tag} — ${dose.total.amount} ${dose.total.unit} / 参考上限 ${dose.limit.amount} ${dose.limit.unit}${refs ? ` ${refs}` : ''}`);
      }
    }
  }
  lines.push('');

  lines.push(`## 检查发现（${report.findings.length} 条）`);
  if (!report.findings.length) {
    lines.push('- 未生成发现条目（不代表已排除全部风险）。');
  } else {
    for (const finding of report.findings) {
      const refs = finding.assessment.evidenceIds.map((id) => `[${id}]`).join(' ');
      lines.push(`- **[${finding.assessment.level}] ${finding.subject}**（\`${finding.kind}\`）：${finding.assessment.reason}${refs ? ` ${refs}` : ''}`);
    }
  }
  lines.push('');

  lines.push(`## 配对风险矩阵（${riskMatrix.length} 组）`);
  if (!riskMatrix.length) {
    lines.push('- 少于 2 条在用药品，无配对矩阵。');
  } else {
    for (const cell of riskMatrix) {
      const refs = cell.assessment.evidenceIds.map((id) => `[${id}]`).join(' ');
      lines.push(`- \`${cell.itemIds[0]}\` + \`${cell.itemIds[1]}\`：**${cell.assessment.level}** — ${cell.assessment.reason}${refs ? ` ${refs}` : ''}`);
    }
  }
  lines.push('');

  if (warnings.length) {
    lines.push('## 警告与覆盖缺口');
    for (const warning of warnings) lines.push(`- ${warning}`);
    lines.push('');
  }

  lines.push(`## 证据详情（${evidence.items.length} 条）`);
  if (!evidence.items.length) {
    lines.push('- 本次检查未附带证据条目。');
  } else {
    for (const item of evidence.items) lines.push(formatEvidenceItem(item));
  }
  lines.push('');

  lines.push(`> **免责声明：未知不是安全。** ${MANDATORY_DISCLAIMER}`, '');
  return lines.join('\n');
}
