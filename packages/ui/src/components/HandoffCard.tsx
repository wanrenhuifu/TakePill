import { useMemo, useState } from 'react';
import { PhoneCall, Plus, X } from 'lucide-react';
import { buildEmergencyHandoverCard, buildHandoffSnapshot, type GuardrailReason } from '@takepill/core/browser';
import type { CabinetItem, EmergencyActionAdapter, FamilyProfile, HandoffShareFields } from '@takepill/shared';
import { riskLabel, type UiAnalysis } from '../state/useAppStore';
import {
  formatCourseBadge,
  formatDoseAndFrequency,
  formatLocalDate,
  formatMedicationDisplayName,
  getCourseStatusOnDate,
  MEAL_TIMING_LABELS,
} from './FamilyCabinet';
import { downloadHandoffPng, printHandoff, type HandoffDocument } from './handoffExport';
import { RiskBadge } from './RiskBadge';

export interface HandoffCardProps {
  profile?: FamilyProfile;
  analysis: UiAnalysis | null;
  cabinet: readonly CabinetItem[];
  initialShareFields?: Partial<HandoffShareFields>;
  initialMode?: 'clinic' | 'emergency';
  suggestedQuestions?: readonly string[];
  emergencyReason?: GuardrailReason;
  emergencyTriggerSummary?: string;
  emergencyAdapter?: EmergencyActionAdapter;
  today?: string;
  onPrint?: (document: HandoffDocument) => void | Promise<void>;
}

const DEFAULT_SHARE_FIELDS: HandoffShareFields = {
  includeAgeGroup: true,
  includeSex: true,
  includePregnancy: true,
  includeBreastfeeding: true,
  includeAllergies: true,
  includeOrganFunction: true,
  includeChronicConditions: true,
  includeMedications: true,
  includeUnknownGaps: true,
  includeWarnings: true,
};

const AGE_LABELS: Record<FamilyProfile['ageGroup'], string> = {
  INFANT: '婴儿',
  CHILD: '儿童',
  ADOLESCENT: '青少年',
  ADULT: '成人',
  OLDER_ADULT: '老年人',
  UNKNOWN: '',
};

const SEX_LABELS: Record<FamilyProfile['sex'], string> = {
  FEMALE: '女',
  MALE: '男',
  INTERSEX: '其他',
  UNKNOWN: '',
};

const RECENT_STOPPED_DAYS = 14;

function formatChineseDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function isUnverifiedItem(item: CabinetItem): boolean {
  if (item.ingredients.length === 0) return true;
  if (
    item.source === 'IMAGE'
    && item.ingredients.every((row) => (
      row.provenance === undefined
      || row.provenance === 'PACKAGE_INSERT_PHOTO'
      || row.provenance === 'COMMERCIAL_DB'
    ))
  ) {
    return false;
  }
  return item.ingredients.some((row) => (
    row.provenance !== 'PACKAGE_INSERT_PHOTO' && row.provenance !== 'COMMERCIAL_DB'
  ));
}

function formatHowToTake(item: CabinetItem, fallbackFrequency: string): string {
  const meal = item.regimen?.mealTiming ? MEAL_TIMING_LABELS[item.regimen.mealTiming] : '';
  const times = item.regimen?.timesOfDay?.length ? item.regimen.timesOfDay.join('、') : '';
  if (item.regimen?.intakeAmountLabel || meal || times) {
    const core = [formatDoseAndFrequency(item), meal].filter(Boolean).join(' · ');
    return times ? `${core}（${times}）` : core;
  }
  return fallbackFrequency;
}

function buildPositiveAlerts(profile: FamilyProfile, shareFields: HandoffShareFields): string[] {
  const alerts: string[] = [];
  if (shareFields.includePregnancy && profile.pregnancy === 'YES') alerts.push('孕期');
  if (shareFields.includeBreastfeeding && profile.breastfeeding === 'YES') alerts.push('哺乳期');
  if (shareFields.includeOrganFunction && profile.liverFunction === 'IMPAIRED') alerts.push('肝功能异常');
  if (shareFields.includeOrganFunction && profile.kidneyFunction === 'IMPAIRED') alerts.push('肾功能异常');
  return alerts;
}

function formatClinicalIngredientLines(item: CabinetItem): string[] {
  if (!item.ingredients.length) return ['成分待核对'];
  return item.ingredients.map((row) => {
    const name = row.labelName && row.inn && row.labelName !== row.inn
      ? `${row.labelName}（${row.inn}）`
      : row.labelName ?? row.inn ?? `RxCUI ${row.rxcui}`;
    const dose = row.dosePerIntake ? `每次 ${row.dosePerIntake.amount} ${row.dosePerIntake.unit}` : '单次剂量未填写';
    return `${name}：${dose}`;
  });
}

/** The parent can mount this content in its shared modal; this component owns no dialog. */
export function HandoffCard({
  profile,
  analysis,
  cabinet,
  initialShareFields,
  initialMode = 'clinic',
  suggestedQuestions,
  emergencyReason,
  emergencyTriggerSummary,
  emergencyAdapter,
  today,
  onPrint,
}: HandoffCardProps) {
  const todayStr = today ?? formatLocalDate(new Date());
  const [mode, setMode] = useState<'clinic' | 'emergency'>(initialMode);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [copyNotice, setCopyNotice] = useState('');
  const [visitGoal, setVisitGoal] = useState('');
  const [questionDraft, setQuestionDraft] = useState('');
  const [questions, setQuestions] = useState<string[]>(() => (
    [...new Set((suggestedQuestions ?? []).map((q) => q.trim()).filter(Boolean))].slice(0, 5)
  ));
  const [hiddenItemIds, setHiddenItemIds] = useState<ReadonlySet<string>>(() => new Set());
  const [shareFields, setShareFields] = useState<HandoffShareFields>(() => ({
    ...DEFAULT_SHARE_FIELDS,
    ...initialShareFields,
  }));

  const fallbackProfileId = analysis?.report.profileId ?? cabinet[0]?.profileId ?? 'unselected-member';
  const effectiveProfile: FamilyProfile = profile ?? {
    id: fallbackProfileId,
    displayName: '未选择',
    ageGroup: 'UNKNOWN',
    sex: 'UNKNOWN',
    pregnancy: 'UNKNOWN',
    breastfeeding: 'UNKNOWN',
    allergies: { status: 'UNKNOWN' },
    liverFunction: 'UNKNOWN',
    kidneyFunction: 'UNKNOWN',
    chronicConditions: { status: 'UNKNOWN' },
  };
  const current = analysis && analysis.report.profileId !== effectiveProfile.id ? null : analysis;
  const scopedCabinet = useMemo(
    () => cabinet.filter((item) => item.profileId === effectiveProfile.id),
    [cabinet, effectiveProfile.id],
  );
  const activeCabinet = useMemo(
    () => scopedCabinet.filter((item) => item.status !== 'STOPPED'),
    [scopedCabinet],
  );
  const visibleCabinet = useMemo(
    () => scopedCabinet.filter((item) => !hiddenItemIds.has(item.id)),
    [scopedCabinet, hiddenItemIds],
  );
  const itemById = useMemo(
    () => new Map(scopedCabinet.map((item) => [item.id, item])),
    [scopedCabinet],
  );

  // If the user hid specific medications, avoid leaking them through findings/snapshot.
  const effectiveAnalysisForSnapshot = hiddenItemIds.size > 0 ? null : current;

  const snapshot = buildHandoffSnapshot({
    profile: effectiveProfile,
    cabinet: visibleCabinet,
    analysis: effectiveAnalysisForSnapshot
      ? { report: effectiveAnalysisForSnapshot.report, evidence: effectiveAnalysisForSnapshot.evidence }
      : null,
    warnings: effectiveAnalysisForSnapshot ? [...effectiveAnalysisForSnapshot.warnings] : [],
    shareFields,
  });

  const recentlyStoppedItems = useMemo(() => {
    if (!shareFields.includeMedications) return [];
    const cutoffMs = Date.now() - RECENT_STOPPED_DAYS * 86_400_000;
    return visibleCabinet.filter((item) => {
      if (item.status !== 'STOPPED' || !item.stoppedAt) return false;
      const stoppedMs = Date.parse(item.stoppedAt);
      return Number.isFinite(stoppedMs) && stoppedMs >= cutoffMs;
    });
  }, [shareFields.includeMedications, visibleCabinet]);

  const hiddenCount = useMemo(
    () => activeCabinet.filter((item) => hiddenItemIds.has(item.id)).length,
    [activeCabinet, hiddenItemIds],
  );

  const visibleActiveCabinet = useMemo(
    () => visibleCabinet.filter((item) => item.status !== 'STOPPED'),
    [visibleCabinet],
  );

  const unverifiedBoxCount = useMemo(() => {
    const activeIdSet = new Set(visibleActiveCabinet.map((item) => item.id));
    const ids = new Set<string>();
    if (effectiveAnalysisForSnapshot) {
      for (const finding of effectiveAnalysisForSnapshot.report.findings) {
        if (finding.assessment.level !== 'UNKNOWN') continue;
        for (const id of finding.itemIds) {
          if (activeIdSet.has(id)) ids.add(id);
        }
      }
    }
    for (const item of visibleActiveCabinet) {
      if (isUnverifiedItem(item)) ids.add(item.id);
    }
    return ids.size;
  }, [visibleActiveCabinet, effectiveAnalysisForSnapshot]);

  const positiveAlerts = buildPositiveAlerts(effectiveProfile, shareFields);
  const ageLabel = shareFields.includeAgeGroup ? AGE_LABELS[effectiveProfile.ageGroup] : '';
  const sexLabel = shareFields.includeSex ? SEX_LABELS[effectiveProfile.sex] : '';

  const allergyPill = useMemo(() => {
    if (!shareFields.includeAllergies) return null;
    if (effectiveProfile.allergies.status === 'REPORTED') {
      return { tone: 'danger' as const, text: `过敏：${effectiveProfile.allergies.entries.join('、')}` };
    }
    if (effectiveProfile.allergies.status === 'NONE_REPORTED') {
      return { tone: 'neutral' as const, text: '无已知药物过敏' };
    }
    return { tone: 'muted' as const, text: '过敏史未确认' };
  }, [effectiveProfile.allergies, shareFields.includeAllergies]);

  const chronicText = shareFields.includeChronicConditions && effectiveProfile.chronicConditions.status === 'REPORTED'
    ? `基础病：${effectiveProfile.chronicConditions.entries.join('、')}`
    : null;

  const cleanExcludedFields = useMemo(() => {
    const items: string[] = [];
    if (!shareFields.includeAllergies) items.push('过敏史');
    if (!shareFields.includeChronicConditions) items.push('基础病');
    if (!shareFields.includePregnancy && !shareFields.includeBreastfeeding && !shareFields.includeOrganFunction) {
      items.push('特殊生理与脏器状态');
    } else {
      if (!shareFields.includePregnancy) items.push('孕期');
      if (!shareFields.includeBreastfeeding) items.push('哺乳期');
      if (!shareFields.includeOrganFunction) items.push('肝肾功能');
    }
    if (!shareFields.includeAgeGroup && !shareFields.includeSex) items.push('年龄与性别');
    else {
      if (!shareFields.includeAgeGroup) items.push('年龄段');
      if (!shareFields.includeSex) items.push('性别');
    }
    if (!shareFields.includeMedications) items.push('在服药箱清单');
    else if (hiddenCount > 0) items.push(`已隐藏 ${hiddenCount} 盒自选药品`);
    return items;
  }, [shareFields, hiddenCount]);

  const emptyMedications = snapshot.medicationsOmitted
    ? '已在导出前手动隐藏在服清单。'
    : '当前成员药箱还没有可展示的在服药物。';

  const generatedAtLabel = new Date(snapshot.generatedAt).toLocaleString('zh-CN', { hour12: false });
  const versionText = snapshot.versions
    ? `规则 ${snapshot.versions.ruleVersion} · 药库 ${snapshot.versions.databaseVersion}`
    : '';

  const patientSummaryLines = [
    [effectiveProfile.displayName, ageLabel, sexLabel].filter(Boolean).join(' · '),
    ...(allergyPill ? [allergyPill.text] : []),
    ...(chronicText ? [chronicText] : []),
    ...(positiveAlerts.length ? [`特殊预警：${positiveAlerts.join('、')}`] : []),
    ...(cleanExcludedFields.length ? [`已排除分享字段：${cleanExcludedFields.join('、')}`] : []),
  ];

  const cleanVisitGoal = visitGoal.trim();
  const clinicHandoff: HandoffDocument = {
    title: '就医沟通一页纸',
    sections: [
      { heading: '患者核心信息', lines: patientSummaryLines },
      ...(cleanVisitGoal || questions.length > 0
        ? [{
          heading: '本次就诊目的与拟确认问题',
          lines: [
            ...(cleanVisitGoal ? [`就诊目的：${cleanVisitGoal}`] : []),
            ...questions.map((question, index) => `${index + 1}. ${question}`),
          ],
        }]
        : []),
      {
        heading: '当前在服药物与实际吃法',
        lines: snapshot.medications.length
          ? [
            ...snapshot.medications.flatMap((row) => {
              const rawItem = itemById.get(row.id);
              const howToTake = rawItem ? formatHowToTake(rawItem, row.frequency) : row.frequency;
              const course = rawItem ? formatCourseBadge(getCourseStatusOnDate(rawItem, todayStr)) : '';
              const unverified = rawItem && isUnverifiedItem(rawItem) ? ' [未核对实盒]' : '';
              const nonOral = rawItem?.route && rawItem.route !== '口服' ? ` [${rawItem.route}]` : '';
              return [
                `${row.name}${nonOral}${unverified} · ${howToTake}${course ? ` · ${course}` : ''}`,
                ...(rawItem ? formatClinicalIngredientLines(rawItem) : row.ingredients),
                ...(rawItem?.usageNote ? [`备注：${rawItem.usageNote}`] : []),
              ];
            }),
            ...(recentlyStoppedItems.length
              ? [`近期停用（14天内）：${recentlyStoppedItems.map((it) => `${formatMedicationDisplayName(it)}（停用于 ${it.stoppedAt ? formatChineseDate(it.stoppedAt) : '近期'}）`).join('；')}`]
              : []),
          ]
          : [emptyMedications],
      },
      ...(snapshot.risks.length > 0
        ? [{
          heading: '需重点核对的用药风险',
          lines: snapshot.risks.flatMap((risk) => [`${riskLabel[risk.level]} · ${risk.subject}：${risk.reason}`, ...risk.evidenceLines]),
        }]
        : []),
      ...(snapshot.unknownGaps.length > 0
        ? [{
          heading: '未知项与数据缺口',
          lines: snapshot.unknownGaps.flatMap((gap) => [`${riskLabel[gap.level]} · ${gap.subject}：${gap.reason}`, ...gap.evidenceLines]),
        }]
        : []),
    ],
    footer: `导出时间：${generatedAtLabel}。仅供与医生或药师沟通参考，不替代面诊或处方。`,
  };

  const emergencyCard = buildEmergencyHandoverCard({
    profile: effectiveProfile,
    cabinet: scopedCabinet,
    reason: emergencyReason ?? 'ACUTE_SYMPTOMS',
    triggerSummary: emergencyTriggerSummary ?? '随身急诊速览（供急诊医生 5 秒核对关键用药与过敏史）',
    generatedAt: snapshot.generatedAt,
  });

  const emergencyAlerts = buildPositiveAlerts(effectiveProfile, DEFAULT_SHARE_FIELDS);

  const emergencyHandoff: HandoffDocument = {
    title: '急诊用药速览卡',
    sections: [
      { heading: '过敏史', lines: [emergencyCard.allergiesSummary] },
      {
        heading: '基础病与关键生理状态',
        lines: [
          emergencyCard.chronicConditionsSummary,
          ...(emergencyAlerts.length ? [`特别提示：${emergencyAlerts.join('、')}`] : []),
        ],
      },
      {
        heading: '在用药物与剂量',
        lines: emergencyCard.activeMedications.length
          ? emergencyCard.activeMedications
          : ['暂无已记录在用药物'],
      },
      {
        heading: '成员与紧急联系人',
        lines: [
          `成员：${emergencyCard.profileDisplayName}`,
          ...(emergencyCard.emergencyContacts.length
            ? emergencyCard.emergencyContacts.map((contact) => {
              const parts = [
                contact.name,
                contact.relation ? `（${contact.relation}）` : '',
                contact.phone ? `电话：${contact.phone}` : '',
                contact.wechatNote ? `微信：${contact.wechatNote}` : '',
              ].filter(Boolean);
              return parts.join(' ');
            })
            : ['暂未登记紧急联系人，建议前往「成员档案管理」补充。']),
        ],
      },
    ],
    footer: `导出时间：${generatedAtLabel}。急症请立即拨打 120 或前往急诊；本卡仅辅助沟通，不能替代医生面诊。`,
  };

  const activeHandoff = mode === 'emergency' ? emergencyHandoff : clinicHandoff;

  function toggleHiddenItem(id: string) {
    setHiddenItemIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function addQuestion() {
    const trimmed = questionDraft.trim();
    if (!trimmed || questions.length >= 5) return;
    if (!questions.includes(trimmed)) setQuestions((prev) => [...prev, trimmed]);
    setQuestionDraft('');
  }

  const specialStateChecked = shareFields.includePregnancy || shareFields.includeBreastfeeding || shareFields.includeOrganFunction;
  const ageSexChecked = shareFields.includeAgeGroup || shareFields.includeSex;

  async function print() {
    setExportError('');
    try {
      await (onPrint ? onPrint(activeHandoff) : printHandoff(activeHandoff));
    } catch {
      setExportError('无法打开打印视图。请重试或下载 PNG。');
    }
  }

  async function download() {
    setExportError('');
    setExporting(true);
    try {
      await downloadHandoffPng(activeHandoff);
    } catch {
      setExportError('无法生成 PNG。内容过长或浏览器不支持时，请改用打印或另存为 PDF。');
    } finally {
      setExporting(false);
    }
  }

  async function copyEmergencyText() {
    setCopyNotice('');
    try {
      if (emergencyAdapter) {
        await emergencyAdapter.copyHandoverText(emergencyCard.plainTextForWeChat);
        setCopyNotice('已复制急诊速览文本，可直接粘贴发给医生或家属。');
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(emergencyCard.plainTextForWeChat);
        setCopyNotice('已复制急诊速览文本，可直接粘贴发给医生或家属。');
        return;
      }
      setCopyNotice('当前环境不支持自动复制，请使用打印或下载 PNG。');
    } catch {
      setCopyNotice('复制失败，请使用打印或下载 PNG。');
    }
  }

  function handleDial120() {
    if (emergencyAdapter) {
      void emergencyAdapter.openDialer('120');
    }
  }

  return (
    <section className="handoff-card">
      <div className="handoff-toolbar">
        <div className="handoff-tabs" role="tablist" aria-label="就医一页纸模式">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'clinic'}
            className="handoff-tab"
            onClick={() => { setMode('clinic'); setExportError(''); setCopyNotice(''); }}
          >
            门诊复诊单
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'emergency'}
            className="handoff-tab"
            onClick={() => { setMode('emergency'); setExportError(''); setCopyNotice(''); }}
          >
            急诊速览卡
          </button>
        </div>
        <div className="handoff-actions">
          <button type="button" className="button button-secondary" onClick={() => void print()}>打印</button>
          <button type="button" className="button button-secondary" disabled={exporting} onClick={() => void download()}>
            {exporting ? '正在生成 PNG…' : '下载 PNG'}
          </button>
        </div>
      </div>

      {mode === 'clinic' ? (
        <>
          <details className="pc-details handoff-share-details">
            <summary>导出前筛选分享字段（按需隐藏隐私或补充本次诉求）</summary>
            <div className="handoff-prep-body">
              <div className="handoff-prep-group">
                <label className="handoff-prep-label">
                  <span>本次就诊目的 / 主要不适（选填）</span>
                  <input
                    value={visitGoal}
                    onChange={(event) => setVisitGoal(event.currentTarget.value)}
                    placeholder="例如：复诊调药、感冒叠加用药咨询"
                    maxLength={120}
                  />
                </label>
                <div className="handoff-prep-label">
                  <span>想问医生的问题（最多 5 条，选填）</span>
                  <div className="handoff-question-editor">
                    <input
                      value={questionDraft}
                      onChange={(event) => setQuestionDraft(event.currentTarget.value)}
                      placeholder="例如：这两个药要不要错开吃？"
                      maxLength={120}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          addQuestion();
                        }
                      }}
                    />
                    <button type="button" className="button button-secondary" disabled={!questionDraft.trim() || questions.length >= 5} onClick={addQuestion}>
                      <Plus size={14} aria-hidden="true" />
                      添加
                    </button>
                  </div>
                  {questions.length > 0 && (
                    <ul className="handoff-question-chips">
                      {questions.map((question, index) => (
                        <li key={`${question}-${index}`} className="handoff-question-chip">
                          <span>{question}</span>
                          <button type="button" aria-label={`移除问题：${question}`} onClick={() => setQuestions((prev) => prev.filter((_, i) => i !== index))}>
                            <X size={13} aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className="handoff-prep-group">
                <span className="handoff-prep-title">隐私隐藏开关</span>
                <div className="handoff-share-fields">
                  <label className="checkbox-row">
                    <input type="checkbox" checked={shareFields.includeAllergies} onChange={() => setShareFields((p) => ({ ...p, includeAllergies: !p.includeAllergies }))} />
                    <span>过敏史</span>
                  </label>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={shareFields.includeChronicConditions} onChange={() => setShareFields((p) => ({ ...p, includeChronicConditions: !p.includeChronicConditions }))} />
                    <span>基础病</span>
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={specialStateChecked}
                      onChange={() => setShareFields((p) => ({
                        ...p,
                        includePregnancy: !specialStateChecked,
                        includeBreastfeeding: !specialStateChecked,
                        includeOrganFunction: !specialStateChecked,
                      }))}
                    />
                    <span>特殊状态（孕期/哺乳期/肝肾异常）</span>
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={ageSexChecked}
                      onChange={() => setShareFields((p) => ({
                        ...p,
                        includeAgeGroup: !ageSexChecked,
                        includeSex: !ageSexChecked,
                      }))}
                    />
                    <span>年龄与性别</span>
                  </label>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={shareFields.includeMedications} onChange={() => setShareFields((p) => ({ ...p, includeMedications: !p.includeMedications }))} />
                    <span>在服药箱清单</span>
                  </label>
                </div>
              </div>

              {shareFields.includeMedications && activeCabinet.length > 0 && (
                <div className="handoff-prep-group">
                  <span className="handoff-prep-title">按单盒药选择是否出示</span>
                  <div className="handoff-med-hide-list">
                    {activeCabinet.map((item) => (
                      <label key={item.id} className="checkbox-row">
                        <input type="checkbox" checked={!hiddenItemIds.has(item.id)} onChange={() => toggleHiddenItem(item.id)} />
                        <span>{formatMedicationDisplayName(item)}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </details>

          {exportError && <p className="warning-card" role="alert">{exportError}</p>}

          <div className="handoff-sheet">
            <div className="handoff-patient-strip" aria-label="患者核心信息">
              <span className="handoff-pill handoff-pill-name">{effectiveProfile.displayName}</span>
              {ageLabel && <span className="handoff-pill">{ageLabel}</span>}
              {sexLabel && <span className="handoff-pill">{sexLabel}</span>}
              {allergyPill && (
                <span className={`handoff-pill ${allergyPill.tone === 'danger' ? 'handoff-pill-danger' : allergyPill.tone === 'muted' ? 'handoff-pill-muted' : ''}`}>
                  {allergyPill.text}
                </span>
              )}
              {chronicText && <span className="handoff-pill">{chronicText}</span>}
              {positiveAlerts.map((label) => (
                <span key={label} className="handoff-pill handoff-pill-warn">{label}</span>
              ))}
            </div>
            {cleanExcludedFields.length > 0 && (
              <p className="handoff-excluded-note">已排除分享字段：{cleanExcludedFields.join('、')}</p>
            )}

            {(cleanVisitGoal || questions.length > 0) && (
              <div className="handoff-section">
                <h3>本次就诊目的与拟向医生确认的问题</h3>
                {cleanVisitGoal && <p className="handoff-visit-goal"><strong>就诊目的：</strong>{cleanVisitGoal}</p>}
                {questions.length > 0 && (
                  <ol className="handoff-question-list">
                    {questions.map((question, index) => <li key={index}>{question}</li>)}
                  </ol>
                )}
              </div>
            )}

            <div className="handoff-section">
              <h3>当前在服药物与实际吃法</h3>
              {snapshot.medications.length === 0 ? (
                <p className="handoff-empty">{emptyMedications}</p>
              ) : (
                <div className="handoff-table-wrap">
                  <table className="handoff-table" aria-label="当前在服药物与实际吃法">
                    <thead>
                      <tr>
                        <th scope="col">药名</th>
                        <th scope="col">成分与单次剂量</th>
                        <th scope="col">实际吃法</th>
                        <th scope="col">疗程与备注</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snapshot.medications.map((row) => {
                        const rawItem = itemById.get(row.id);
                        const howToTake = rawItem ? formatHowToTake(rawItem, row.frequency) : row.frequency;
                        const course = rawItem ? formatCourseBadge(getCourseStatusOnDate(rawItem, todayStr)) : '—';
                        const ingredientLines = rawItem ? formatClinicalIngredientLines(rawItem) : row.ingredients;
                        const isSupplement = rawItem?.category === 'SUPPLEMENT';
                        const nonOral = rawItem?.route && rawItem.route !== '口服' ? rawItem.route : null;
                        const unverified = rawItem ? isUnverifiedItem(rawItem) : false;
                        return (
                          <tr key={row.id}>
                            <td data-label="药名">
                              <strong>{row.name}</strong>
                              {(isSupplement || nonOral || unverified) && (
                                <div className="handoff-med-badges">
                                  {isSupplement && <span className="course-tag">保健品</span>}
                                  {nonOral && <span className="meal-tag">{nonOral}</span>}
                                  {unverified && <span className="unverified-tag">未核对实盒</span>}
                                </div>
                              )}
                            </td>
                            <td data-label="成分与单次剂量">{ingredientLines.map((line, index) => <div key={index}>{line}</div>)}</td>
                            <td data-label="实际吃法">{howToTake}</td>
                            <td data-label="疗程与备注">
                              <div>{course}</div>
                              {rawItem?.usageNote && <small className="muted">{rawItem.usageNote}</small>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {recentlyStoppedItems.length > 0 && (
                <p className="handoff-recent-stopped">
                  <strong>近期停用（14 天内）：</strong>
                  {recentlyStoppedItems.map((item) => (
                    `${formatMedicationDisplayName(item)}（停用于 ${item.stoppedAt ? formatChineseDate(item.stoppedAt) : '近期'}）`
                  )).join('；')}
                </p>
              )}
            </div>

            {snapshot.risks.length > 0 && (
              <div className="handoff-section">
                <div className="handoff-risk-head">
                  <h3>需重点核对的用药风险</h3>
                  {snapshot.overallRisk && <RiskBadge level={snapshot.overallRisk} />}
                </div>
                <ul className="handoff-risks">
                  {snapshot.risks.map((risk) => (
                    <li key={risk.id}>
                      <RiskBadge level={risk.level} />
                      <div>
                        <strong>{risk.subject}</strong>
                        <p>{risk.reason}</p>
                        {risk.evidenceLines.map((line, index) => <p key={index}>{line}</p>)}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {snapshot.unknownGaps.length > 0 && (
              <details className="pc-details handoff-gaps-details">
                <summary>
                  {unverifiedBoxCount > 0
                    ? `未知项与数据缺口（${unverifiedBoxCount} 盒药未核对实盒或资料待补，请以实盒说明书为准）`
                    : '未知项与数据缺口（含药库未覆盖的组合，请以实盒说明书为准）'}
                </summary>
                <ul className="handoff-risks">
                  {snapshot.unknownGaps.map((gap) => (
                    <li key={gap.id}>
                      <RiskBadge level={gap.level} />
                      <div>
                        <strong>{gap.subject}</strong>
                        <p>{gap.reason}</p>
                        {gap.evidenceLines.map((line, index) => <p key={index}>{line}</p>)}
                      </div>
                    </li>
                  ))}
                </ul>
                {snapshot.warnings.length > 0 && (
                  <div className="warning-card">
                    <strong>检查提示</strong>
                    {snapshot.warnings.map((warning, index) => <p key={index}>{warning}</p>)}
                  </div>
                )}
                {versionText && <p className="muted handoff-version-note">核对版本：{versionText}</p>}
              </details>
            )}

            <p className="disclaimer">{clinicHandoff.footer}</p>
          </div>
        </>
      ) : (
        <div className="handoff-emergency-panel" role="tabpanel" aria-label="急诊速览卡">
          <div className="handoff-emergency-actions">
            {emergencyAdapter ? (
              <button type="button" className="button button-emergency" onClick={handleDial120}>
                <PhoneCall size={16} aria-hidden="true" />
                拨打 120（仅唤起拨号盘）
              </button>
            ) : (
              <a className="button button-emergency" href="tel:120">
                <PhoneCall size={16} aria-hidden="true" />
                拨打 120（仅唤起拨号盘）
              </a>
            )}
            <button type="button" className="button button-secondary" onClick={() => void copyEmergencyText()}>复制急诊速览文本</button>
          </div>
          {copyNotice && <p className="muted" role="status">{copyNotice}</p>}
          {exportError && <p className="warning-card" role="alert">{exportError}</p>}

          <div className="handoff-emergency-grid">
            <article className="handoff-emergency-block handoff-emergency-alert">
              <h3>过敏史</h3>
              <p><strong>{emergencyCard.allergiesSummary}</strong></p>
            </article>

            <article className="handoff-emergency-block">
              <h3>基础病与关键生理状态</h3>
              <p><strong>{emergencyCard.chronicConditionsSummary}</strong></p>
              {emergencyAlerts.length > 0 && (
                <div className="handoff-med-badges">
                  {emergencyAlerts.map((label) => <span key={label} className="handoff-pill handoff-pill-warn">{label}</span>)}
                </div>
              )}
            </article>

            <article className="handoff-emergency-block handoff-emergency-meds">
              <h3>在用药物与剂量</h3>
              {emergencyCard.activeMedications.length > 0 ? (
                <ul>
                  {emergencyCard.activeMedications.map((line, index) => <li key={index}>{line}</li>)}
                </ul>
              ) : (
                <p className="muted">暂无已记录在用药物</p>
              )}
            </article>

            <article className="handoff-emergency-block handoff-emergency-meds">
              <h3>成员与紧急联系人</h3>
              <p><strong>{emergencyCard.profileDisplayName}</strong></p>
              {emergencyCard.emergencyContacts.length > 0 ? (
                <ul className="handoff-emergency-contacts">
                  {emergencyCard.emergencyContacts.map((contact, index) => (
                    <li key={`${contact.name}-${index}`}>
                      <span>{contact.name}{contact.relation ? `（${contact.relation}）` : ''}</span>
                      {contact.phone && <a href={`tel:${contact.phone}`}>{contact.phone}</a>}
                      {contact.wechatNote && <small className="muted">微信：{contact.wechatNote}</small>}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">暂未登记紧急联系人，建议前往「成员档案管理」补充。</p>
              )}
            </article>
          </div>

          <p className="disclaimer">{emergencyHandoff.footer}</p>
        </div>
      )}
    </section>
  );
}
