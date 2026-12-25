import { useMemo, useState } from 'react';
import { CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, Clock, ImagePlus, MessageSquarePlus, Pause, Play, Plus, ShieldAlert, ShieldQuestion, Trash2 } from 'lucide-react';
import { buildUncertaintyFallbackGuidance, deriveSpacingRecommendations } from '@takepill/core/browser';
import type { AnalysisResult, CabinetAuditResult, CabinetItem, MealTiming, RiskLevel } from '@takepill/shared';
import { riskLabel, type UiAnalysis } from '../state/useAppStore';
import { AiSupplementaryPanel } from './AiSupplementaryPanel';
import { ReportEvidence } from './CabinetAudit';
import { RiskBadge } from './RiskBadge';
import { SpacingSchedule } from './SpacingSchedule';
import { UncertaintyGuidanceCard } from './UncertaintyGuidanceCard';

export const MEAL_TIMING_LABELS: Record<MealTiming, string> = {
  BEFORE_MEAL: '饭前',
  AFTER_MEAL: '饭后',
  WITH_MEAL: '随餐',
  EMPTY_STOMACH: '空腹',
  BEDTIME: '睡前',
  ANYTIME: '不限餐食',
};

export type CourseStatus =
  | { active: false; phase: 'STOPPED' }
  | { active: false; phase: 'UPCOMING'; startsInDays: number; startDate?: string; totalDays?: number }
  | { active: false; phase: 'COMPLETED'; totalDays: number }
  | { active: true; phase: 'ACTIVE_COURSE'; dayIndex?: number; totalDays: number; remainingDays?: number; endDate?: string }
  | { active: true; phase: 'LONG_TERM'; dayIndex?: number };

export type TimeBucket = 'morning' | 'noon' | 'evening' | 'bedtime';

const TIME_BUCKET_META: readonly { key: TimeBucket; label: string }[] = [
  { key: 'morning', label: '早上' },
  { key: 'noon', label: '中午' },
  { key: 'evening', label: '晚上' },
  { key: 'bedtime', label: '睡前' },
];

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseDateOnlyUtc(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

export function addDays(dateStr: string, offset: number): string {
  const date = new Date(parseDateOnlyUtc(dateStr) + offset * 86_400_000);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function daysBetween(startDate: string, targetDate: string): number {
  return Math.round((parseDateOnlyUtc(targetDate) - parseDateOnlyUtc(startDate)) / 86_400_000);
}

export function getCourseStatusOnDate(item: CabinetItem, dateStr: string): CourseStatus {
  if (item.status === 'STOPPED') {
    return { active: false, phase: 'STOPPED' };
  }
  const startDate = item.regimen?.startDate;
  const courseDays = item.regimen?.courseDays;
  if (startDate) {
    const diff = daysBetween(startDate, dateStr);
    if (diff < 0) {
      return {
        active: false,
        phase: 'UPCOMING',
        startsInDays: -diff,
        startDate,
        ...(courseDays ? { totalDays: courseDays } : {}),
      };
    }
    if (courseDays) {
      if (diff >= courseDays) {
        return { active: false, phase: 'COMPLETED', totalDays: courseDays };
      }
      return {
        active: true,
        phase: 'ACTIVE_COURSE',
        dayIndex: diff + 1,
        totalDays: courseDays,
        remainingDays: courseDays - diff - 1,
        endDate: addDays(startDate, courseDays - 1),
      };
    }
    return { active: true, phase: 'LONG_TERM', dayIndex: diff + 1 };
  }
  if (courseDays) {
    return { active: true, phase: 'ACTIVE_COURSE', totalDays: courseDays };
  }
  return { active: true, phase: 'LONG_TERM' };
}

export type ExpiryStatus =
  | { state: 'EXPIRED'; daysOver: number; label: string }
  | { state: 'SOON'; daysLeft: number; label: string }
  | { state: 'OK'; daysLeft: number; label: string };

export function getExpiryStatus(expiryDate: string | null | undefined, todayStr: string): ExpiryStatus | null {
  if (!expiryDate || !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) return null;
  const diff = daysBetween(todayStr, expiryDate);
  if (diff < 0) return { state: 'EXPIRED', daysOver: -diff, label: `已过期 ${-diff} 天` };
  if (diff <= 30) return { state: 'SOON', daysLeft: diff, label: diff === 0 ? '今天到期' : `剩 ${diff} 天到期` };
  return { state: 'OK', daysLeft: diff, label: `有效期至 ${expiryDate}` };
}

export function formatCourseBadge(status: CourseStatus): string {
  if (status.phase === 'STOPPED') return '已停用';
  if (status.phase === 'UPCOMING') {
    return status.startDate
      ? `${formatChineseMonthDay(status.startDate)} 开始${status.totalDays ? `（共 ${status.totalDays} 天）` : ''}`
      : `${status.startsInDays} 天后开始`;
  }
  if (status.phase === 'COMPLETED') return `疗程已结束（共 ${status.totalDays} 天）`;
  if (status.phase === 'ACTIVE_COURSE') {
    if (status.dayIndex !== undefined && status.remainingDays !== undefined) {
      if (status.remainingDays === 0) {
        return `疗程最后一天（共 ${status.totalDays} 天）`;
      }
      return `疗程第 ${status.dayIndex} 天 · 共 ${status.totalDays} 天${status.endDate ? ` · 吃到 ${formatChineseMonthDay(status.endDate)}` : ''}`;
    }
    return `共 ${status.totalDays} 天疗程`;
  }
  return '长期在用';
}

export function formatMedicationDisplayName(item: CabinetItem): string {
  if (item.productName) return item.productName;
  if (item.chineseGenericName) return item.chineseGenericName;
  const first = item.ingredients[0];
  if (first) {
    return first.labelName ?? first.inn ?? (first.rxcui ? `RxCUI ${first.rxcui}` : '未命名药品');
  }
  return '未命名药品';
}

export function formatChineseIngredientSummary(item: CabinetItem): string {
  if (!item.ingredients.length) return '成分待补充';
  return item.ingredients
    .map((row) => {
      const name = row.labelName ?? row.inn ?? (row.rxcui ? `成分编号 ${row.rxcui}` : '未确认成分');
      const dose = row.dosePerIntake ? ` ${row.dosePerIntake.amount}${row.dosePerIntake.unit}` : '';
      return `${name}${dose}`;
    })
    .join('、');
}

export function formatFrequencyShort(frequency: CabinetItem['frequency']): string {
  if (frequency.kind === 'DAILY') return `每天 ${frequency.dosesPerDay} 次`;
  if (frequency.kind === 'AS_NEEDED') {
    return frequency.maxDosesPerDay ? `按需（最多 ${frequency.maxDosesPerDay} 次/天）` : '按需服用';
  }
  return '频次待补充';
}

export function formatDoseAndFrequency(item: CabinetItem): string {
  const intake = item.regimen?.intakeAmountLabel ? `每次${item.regimen.intakeAmountLabel}` : '';
  const freq = formatFrequencyShort(item.frequency);
  return [intake, freq].filter(Boolean).join(' · ');
}

export function bucketTimeOfDay(time: string): TimeBucket {
  const hour = Number(time.split(':')[0] ?? 0);
  if (hour >= 5 && hour < 11) return 'morning';
  if (hour >= 11 && hour < 15) return 'noon';
  if (hour >= 15 && hour < 21) return 'evening';
  return 'bedtime';
}

function hasUnverifiedProvenance(item: CabinetItem): boolean {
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

function riskRank(level: RiskLevel): number {
  return level === 'HIGH' ? 3 : level === 'MODERATE' ? 2 : level === 'UNKNOWN' ? 1 : 0;
}

function formatDatePillCaption(dateStr: string, todayStr: string): string {
  const diff = daysBetween(todayStr, dateStr);
  if (diff === 0) return '今天';
  if (diff === -1) return '昨天';
  if (diff === 1) return '明天';
  const date = new Date(parseDateOnlyUtc(dateStr));
  return WEEKDAY_LABELS[date.getUTCDay()] ?? '';
}

function formatMonthDay(dateStr: string): string {
  const [, m, d] = dateStr.split('-');
  return `${Number(m)}/${Number(d)}`;
}

function formatChineseMonthDay(dateStr: string): string {
  const [, m, d] = dateStr.split('-');
  return `${Number(m)}月${Number(d)}日`;
}

export interface FamilyCabinetProps {
  cabinet: readonly CabinetItem[];
  analysis: UiAnalysis | CabinetAuditResult | null;
  canUseImage: boolean;
  busy?: boolean;
  hasProfile: boolean;
  initialTab?: 'schedule' | 'all';
  today?: string;
  onAddManual: () => void;
  onUploadImage: (file: Blob) => void;
  onAskAiToAdd: () => void;
  onEdit: (item: CabinetItem) => void;
  onToggleStatus: (item: CabinetItem) => void;
  onRemove: (item: CabinetItem) => void;
  onDiscuss: (text: string) => void;
}

export function FamilyCabinet({
  cabinet,
  analysis,
  canUseImage,
  busy = false,
  hasProfile,
  initialTab = 'schedule',
  today,
  onAddManual,
  onUploadImage,
  onAskAiToAdd,
  onEdit,
  onToggleStatus,
  onRemove,
  onDiscuss,
}: FamilyCabinetProps) {
  const todayStr = today ?? formatLocalDate(new Date());
  const [tab, setTab] = useState<'schedule' | 'all'>(initialTab);
  const [selectedDate, setSelectedDate] = useState(todayStr);
  const [windowStart, setWindowStart] = useState(() => addDays(todayStr, -1));
  const [showPharmacistTips, setShowPharmacistTips] = useState(false);

  const dateRange = useMemo(
    () => Array.from({ length: 7 }, (_, index) => addDays(windowStart, index)),
    [windowStart],
  );

  function shiftWeek(deltaDays: number) {
    setWindowStart((current) => addDays(current, deltaDays));
    setSelectedDate((current) => addDays(current, deltaDays));
  }

  const analysisResult: AnalysisResult | null = analysis
    ? {
      report: analysis.report,
      evidence: analysis.evidence,
      ...('aiSupplementaryFindings' in analysis && analysis.aiSupplementaryFindings !== undefined
        ? { aiSupplementaryFindings: analysis.aiSupplementaryFindings }
        : {}),
      ...('effectiveOverallRisk' in analysis && analysis.effectiveOverallRisk !== undefined
        ? { effectiveOverallRisk: analysis.effectiveOverallRisk }
        : {}),
    }
    : null;

  const effectiveRisk: RiskLevel | null = analysis
    ? ('effectiveOverallRisk' in analysis && analysis.effectiveOverallRisk
      ? analysis.effectiveOverallRisk
      : analysis.report.overallRisk)
    : null;

  const severeFindings = useMemo(() => {
    if (!analysis) return [];
    return [...analysis.report.findings]
      .filter((f) => f.assessment.level === 'HIGH' || f.assessment.level === 'MODERATE')
      .sort((a, b) => riskRank(b.assessment.level) - riskRank(a.assessment.level));
  }, [analysis]);

  const itemRiskMap = useMemo(() => {
    const map = new Map<string, RiskLevel>();
    for (const finding of severeFindings) {
      for (const id of finding.itemIds) {
        const current = map.get(id);
        if (!current || riskRank(finding.assessment.level) > riskRank(current)) {
          map.set(id, finding.assessment.level);
        }
      }
    }
    return map;
  }, [severeFindings]);

  const activeItems = useMemo(() => cabinet.filter((item) => item.status !== 'STOPPED'), [cabinet]);
  const stoppedItems = useMemo(() => cabinet.filter((item) => item.status === 'STOPPED'), [cabinet]);

  const unknownCount = useMemo(() => {
    if (!analysis) return 0;
    return analysis.report.findings.filter((f) => f.assessment.level === 'UNKNOWN').length
      + analysis.report.dailyDoses.filter((d) => d.status === 'UNKNOWN').length;
  }, [analysis]);

  const unknownBoxCount = useMemo(() => {
    const activeIdSet = new Set(activeItems.map((item) => item.id));
    const unknownItemIds = new Set<string>();
    if (analysis) {
      for (const finding of analysis.report.findings) {
        if (finding.assessment.level !== 'UNKNOWN') continue;
        for (const id of finding.itemIds) {
          if (activeIdSet.has(id)) unknownItemIds.add(id);
        }
      }
    }
    for (const item of activeItems) {
      if (hasUnverifiedProvenance(item)) unknownItemIds.add(item.id);
    }
    return unknownItemIds.size;
  }, [analysis, activeItems]);

  const unknownGuidance = useMemo(
    () => (
      analysisResult && (effectiveRisk === 'UNKNOWN' || unknownBoxCount > 0 || unknownCount > 0)
        ? buildUncertaintyFallbackGuidance(analysisResult)
        : null
    ),
    [analysisResult, effectiveRisk, unknownBoxCount, unknownCount],
  );

  const scheduledBuckets = useMemo(() => {
    const buckets: Record<TimeBucket, Array<{ time: string; item: CabinetItem; status: CourseStatus }>> = {
      morning: [],
      noon: [],
      evening: [],
      bedtime: [],
    };
    const unscheduled: Array<{ item: CabinetItem; status: CourseStatus }> = [];

    for (const item of cabinet) {
      const status = getCourseStatusOnDate(item, selectedDate);
      if (!status.active) continue;
      const times = item.regimen?.timesOfDay;
      if (!times || times.length === 0) {
        unscheduled.push({ item, status });
        continue;
      }
      for (const time of times) {
        buckets[bucketTimeOfDay(time)].push({ time, item, status });
      }
    }

    for (const bucket of TIME_BUCKET_META) {
      buckets[bucket.key].sort((a, b) => a.time.localeCompare(b.time));
    }

    return { buckets, unscheduled };
  }, [cabinet, selectedDate]);

  const spacingCount = analysis ? deriveSpacingRecommendations(analysis.report).length : 0;
  const hasAnyScheduledOnDate = TIME_BUCKET_META.some((b) => scheduledBuckets.buckets[b.key].length > 0)
    || scheduledBuckets.unscheduled.length > 0;
  const versions = analysis ? ('versions' in analysis ? analysis.versions : analysis.report.versions) : undefined;
  const calculatedAt = analysis ? new Date(analysis.report.calculatedAt).toLocaleString('zh-CN', { hour12: false }) : null;
  const expirySummary = useMemo(() => {
    const expired: string[] = [];
    const soon: string[] = [];
    for (const item of activeItems) {
      const st = getExpiryStatus(item.expiryDate, todayStr);
      if (st?.state === 'EXPIRED') expired.push(formatMedicationDisplayName(item));
      else if (st?.state === 'SOON') soon.push(`${formatMedicationDisplayName(item)}（${st.label}）`);
    }
    return { expired, soon };
  }, [activeItems, todayStr]);

  if (cabinet.length === 0) {
    return (
      <section className="empty-state cabinet-empty">
        <span className="number-mark">家庭药箱</span>
        <h2>还没记录在吃的药</h2>
        <p>记下家人正在吃的药、每天几点吃、饭前还是饭后，系统会自动按日期排好日程并在本地排查冲突。</p>
        <div className="empty-actions">
          {canUseImage && (
            <label className="button button-primary file-button">
              <ImagePlus size={16} aria-hidden="true" />
              拍药盒加药
              <input type="file" accept="image/*" disabled={busy || !hasProfile} onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) onUploadImage(file);
              }} />
            </label>
          )}
          <button type="button" className={`button ${canUseImage ? 'button-secondary' : 'button-primary'}`} disabled={!hasProfile} onClick={onAddManual}>
            <Plus size={16} aria-hidden="true" />
            手动记一盒
          </button>
          <button type="button" className="button button-secondary" disabled={!hasProfile} onClick={onAskAiToAdd}>
            <MessageSquarePlus size={16} aria-hidden="true" />
            让 AI 帮我记
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="family-cabinet" aria-label="家庭药箱">
      {analysis && (
        severeFindings.length > 0 ? (
          <section className="cabinet-health-banner" data-level={severeFindings[0]!.assessment.level} aria-label="用药风险提醒">
            <div className="cabinet-health-head">
              <ShieldAlert size={18} aria-hidden="true" />
              <strong>{severeFindings.some((f) => f.assessment.level === 'HIGH') ? '发现需要优先核对的冲突' : '发现需要留意的用药提醒'}</strong>
            </div>
            <ul className="cabinet-alert-list">
              {severeFindings.map((finding) => (
                <li key={finding.id} className="cabinet-alert-row">
                  <RiskBadge level={finding.assessment.level} />
                  <div className="cabinet-alert-copy">
                    <strong>{finding.subject}</strong>
                    <span>{finding.assessment.reason}</span>
                  </div>
                  <button
                    type="button"
                    className="button button-secondary"
                    onClick={() => onDiscuss(`请帮我用通俗的话解释「${finding.subject}」（${riskLabel[finding.assessment.level]}：${finding.assessment.reason}），以及需要向医生或药师确认什么。`)}
                  >
                    问问 AI
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : effectiveRisk === 'UNKNOWN' ? (
          <section className="cabinet-health-banner" data-level="UNKNOWN" aria-label="核对状态提示">
            <div className="cabinet-health-inline">
              <span className="cabinet-health-summary">
                <ShieldQuestion size={17} aria-hidden="true" />
                <span>
                  {unknownBoxCount > 0
                    ? `当前药箱有 ${unknownBoxCount} 盒药未拍说明书或信息不全，暂时没法确认完全安全。`
                    : '当前在服药存在药库未覆盖的组合，暂时没法确认完全安全。'}
                </span>
              </span>
              {unknownGuidance && (
                <button
                  type="button"
                  className="link-button"
                  aria-expanded={showPharmacistTips}
                  onClick={() => setShowPharmacistTips((v) => !v)}
                >
                  {showPharmacistTips ? '收起建议' : '查看问药师建议'}
                </button>
              )}
            </div>
            {showPharmacistTips && unknownGuidance && (
              <div className="cabinet-tips-body">
                <p><strong>建议动作：</strong>{unknownGuidance.safestFallbackAction}</p>
                <ol>
                  {unknownGuidance.pharmacistQuestions.map((q, idx) => <li key={idx}>{q}</li>)}
                </ol>
              </div>
            )}
          </section>
        ) : (
          <section className="cabinet-health-banner" data-level="LOW_SAFE" aria-label="核对状态提示">
            <div className="cabinet-health-inline">
              <span className="cabinet-health-summary">
                <CheckCircle2 size={17} aria-hidden="true" />
                <span>当前在服药未检出已知冲突，仍请以医生或药师意见为准。</span>
              </span>
            </div>
          </section>
        )
      )}

      {(expirySummary.expired.length > 0 || expirySummary.soon.length > 0) && (
        <section
          className="cabinet-expiry-banner"
          data-level={expirySummary.expired.length > 0 ? 'EXPIRED' : 'SOON'}
          aria-label="药箱有效期提醒"
        >
          <ShieldAlert size={16} aria-hidden="true" />
          <div className="cabinet-expiry-copy">
            {expirySummary.expired.length > 0 && (
              <span><strong>已过期（请勿服用）：</strong>{expirySummary.expired.join('、')}</span>
            )}
            {expirySummary.soon.length > 0 && (
              <span><strong>30 天内临期：</strong>{expirySummary.soon.join('、')}</span>
            )}
          </div>
        </section>
      )}

      <div className="cabinet-view-tabs" role="tablist" aria-label="药箱视图切换">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'schedule'}
          className="cabinet-view-tab"
          onClick={() => setTab('schedule')}
        >
          <Clock size={15} aria-hidden="true" />
          今日用药日程
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'all'}
          className="cabinet-view-tab"
          onClick={() => setTab('all')}
        >
          全部药箱（{cabinet.length}）
        </button>
      </div>

      {tab === 'schedule' ? (
        <div className="cabinet-schedule-panel" role="tabpanel" aria-label="今日用药日程">
          <div className="date-strip-row">
            <div className="date-strip-nav">
              <button type="button" className="date-nav-btn" aria-label="上一周" onClick={() => shiftWeek(-7)}>
                <ChevronLeft size={16} aria-hidden="true" />
              </button>
              <div className="date-strip" role="group" aria-label="选择查看日期">
                {dateRange.map((dateStr) => (
                  <button
                    key={dateStr}
                    type="button"
                    className="date-pill"
                    aria-pressed={selectedDate === dateStr}
                    onClick={() => setSelectedDate(dateStr)}
                  >
                    <span>{formatDatePillCaption(dateStr, todayStr)}</span>
                    <strong>{formatMonthDay(dateStr)}</strong>
                  </button>
                ))}
              </div>
              <button type="button" className="date-nav-btn" aria-label="下一周" onClick={() => shiftWeek(7)}>
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            </div>
            <div className="date-jump-controls">
              <label className="date-jump-label">
                <CalendarDays size={15} aria-hidden="true" />
                <span className="sr-only">跳转到指定日期</span>
                <input
                  type="date"
                  className="date-jump-input"
                  aria-label="跳转到指定日期"
                  value={selectedDate}
                  onChange={(event) => {
                    const nextDate = event.currentTarget.value;
                    if (nextDate) {
                      setSelectedDate(nextDate);
                      setWindowStart(addDays(nextDate, -1));
                    }
                  }}
                />
              </label>
              {selectedDate !== todayStr && (
                <button
                  type="button"
                  className="button button-ghost date-today-btn"
                  onClick={() => {
                    setSelectedDate(todayStr);
                    setWindowStart(addDays(todayStr, -1));
                  }}
                >
                  回今天
                </button>
              )}
            </div>
          </div>

          {!hasAnyScheduledOnDate ? (
            <p className="muted cabinet-date-empty">
              {selectedDate === todayStr ? '今天没有安排在服药物。' : `${formatMonthDay(selectedDate)} 没有安排在服药物。`}
            </p>
          ) : (
            <div className="schedule-groups">
              {TIME_BUCKET_META.map((bucket) => {
                const rows = scheduledBuckets.buckets[bucket.key];
                if (rows.length === 0) return null;
                return (
                  <section className="schedule-group" key={bucket.key}>
                    <h3 className="schedule-group-head">{bucket.label}</h3>
                    <ul className="schedule-card-list">
                      {rows.map(({ time, item, status }) => {
                        const displayName = formatMedicationDisplayName(item);
                        const itemRisk = itemRiskMap.get(item.id);
                        return (
                          <li className="schedule-card" key={`${item.id}-${time}`}>
                            <div className="schedule-time-col">
                              <strong className="schedule-time">{time}</strong>
                              {item.regimen?.mealTiming && (
                                <span className="meal-tag">{MEAL_TIMING_LABELS[item.regimen.mealTiming]}</span>
                              )}
                            </div>
                            <div className="schedule-main">
                              <div className="schedule-title-row">
                                <strong>{displayName}</strong>
                                {item.regimen?.intakeAmountLabel && (
                                  <span className="intake-tag">每次{item.regimen.intakeAmountLabel}</span>
                                )}
                                <span className="course-tag">{formatCourseBadge(status)}</span>
                                {itemRisk && <RiskBadge level={itemRisk} />}
                              </div>
                              <p className="schedule-meta">
                                <span>{formatChineseIngredientSummary(item)}</span>
                                {hasUnverifiedProvenance(item) && (
                                  <span className="unverified-tag">未拍说明书</span>
                                )}
                              </p>
                            </div>
                            <div className="schedule-card-actions">
                              <button type="button" className="button button-secondary" onClick={() => onEdit(item)}>编辑</button>
                              <button type="button" className="button button-ghost" onClick={() => onToggleStatus(item)}>
                                <Pause size={14} aria-hidden="true" />
                                停用
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })}

              {scheduledBuckets.unscheduled.length > 0 && (
                <section className="schedule-group">
                  <h3 className="schedule-group-head">按需 / 未设具体时间</h3>
                  <ul className="schedule-card-list">
                    {scheduledBuckets.unscheduled.map(({ item, status }) => {
                      const displayName = formatMedicationDisplayName(item);
                      const itemRisk = itemRiskMap.get(item.id);
                      return (
                        <li className="schedule-card schedule-card-unscheduled" key={item.id}>
                          <div className="schedule-time-col">
                            <span className="schedule-time-muted">{item.frequency.kind === 'AS_NEEDED' ? '按需' : '待排'}</span>
                            {item.regimen?.mealTiming && (
                              <span className="meal-tag">{MEAL_TIMING_LABELS[item.regimen.mealTiming]}</span>
                            )}
                          </div>
                          <div className="schedule-main">
                            <div className="schedule-title-row">
                              <strong>{displayName}</strong>
                              <span className="course-tag">{formatCourseBadge(status)}</span>
                              {itemRisk && <RiskBadge level={itemRisk} />}
                            </div>
                            <p className="schedule-meta">
                              <span>{formatDoseAndFrequency(item)}</span>
                              <span>{formatChineseIngredientSummary(item)}</span>
                              {hasUnverifiedProvenance(item) && (
                                <span className="unverified-tag">未拍说明书</span>
                              )}
                            </p>
                          </div>
                          <div className="schedule-card-actions">
                            <button type="button" className="button button-secondary" onClick={() => onEdit(item)}>设时间/疗程</button>
                            <button type="button" className="button button-ghost" onClick={() => onToggleStatus(item)}>
                              <Pause size={14} aria-hidden="true" />
                              停用
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
            </div>
          )}

          {analysis && spacingCount > 0 && (
            <section className="cabinet-spacing-card">
              <h3>服药错峰提醒</h3>
              <SpacingSchedule analysis={analysis} />
            </section>
          )}
        </div>
      ) : (
        <div className="cabinet-all-panel" role="tabpanel" aria-label="全部药箱">
          {activeItems.length > 0 ? (
            <ul className="cabinet-list">
              {activeItems.map((item) => {
                const status = getCourseStatusOnDate(item, todayStr);
                const itemRisk = itemRiskMap.get(item.id);
                const timesText = item.regimen?.timesOfDay?.length ? item.regimen.timesOfDay.join('、') : null;
                return (
                  <li className="cabinet-item-card" key={item.id}>
                    <div className="schedule-main">
                      <div className="schedule-title-row">
                        <strong>{formatMedicationDisplayName(item)}</strong>
                        {item.regimen?.mealTiming && (
                          <span className="meal-tag">{MEAL_TIMING_LABELS[item.regimen.mealTiming]}</span>
                        )}
                        <span className="course-tag">{formatCourseBadge(status)}</span>
                        {(() => {
                          const exp = getExpiryStatus(item.expiryDate, todayStr);
                          return exp ? <span className={`expiry-tag expiry-tag-${exp.state.toLowerCase()}`}>{exp.label}</span> : null;
                        })()}
                        {itemRisk && <RiskBadge level={itemRisk} />}
                      </div>
                      <p className="schedule-meta">
                        <span>{formatDoseAndFrequency(item)}</span>
                        {timesText && <span>时间：{timesText}</span>}
                        <span>成分：{formatChineseIngredientSummary(item)}</span>
                        {hasUnverifiedProvenance(item) && <span className="unverified-tag">未拍说明书</span>}
                      </p>
                    </div>
                    <div className="schedule-card-actions">
                      <button type="button" className="button button-secondary" onClick={() => onEdit(item)}>编辑</button>
                      <button type="button" className="button button-ghost" onClick={() => onToggleStatus(item)}>
                        <Pause size={14} aria-hidden="true" />
                        停用
                      </button>
                      <button type="button" className="button button-ghost button-danger" onClick={() => onRemove(item)}>
                        <Trash2 size={14} aria-hidden="true" />
                        删除
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="muted">目前没有在用药物。</p>
          )}

          {stoppedItems.length > 0 && (
            <details className="pc-details audit-secondary-details cabinet-stopped-details">
              <summary>已停用 / 疗程已结束（{stoppedItems.length}）</summary>
              <ul className="cabinet-list">
                {stoppedItems.map((item) => (
                  <li className="cabinet-item-card cabinet-item-stopped" key={item.id}>
                    <div className="schedule-main">
                      <div className="schedule-title-row">
                        <strong>{formatMedicationDisplayName(item)}</strong>
                        <span className="course-tag">已停用</span>
                      </div>
                      <p className="schedule-meta">
                        <span>{formatChineseIngredientSummary(item)}</span>
                      </p>
                    </div>
                    <div className="schedule-card-actions">
                      <button type="button" className="button button-secondary" onClick={() => onToggleStatus(item)}>
                        <Play size={14} aria-hidden="true" />
                        恢复在用
                      </button>
                      <button type="button" className="button button-ghost button-danger" onClick={() => onRemove(item)}>
                        <Trash2 size={14} aria-hidden="true" />
                        删除
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {analysis && analysisResult && (
        <details className="pc-details audit-secondary-details cabinet-evidence-drawer">
          <summary>查看核对依据与数据来源</summary>
          <div className="cabinet-evidence-body">
            {calculatedAt && (
              <p className="muted">
                最近核对：{calculatedAt}
                {versions ? ` · 规则 ${versions.ruleVersion} · 药库 ${versions.databaseVersion}` : ''}
              </p>
            )}
            {analysis.report.dailyDoses.length > 0 && (
              <section className="audit-section">
                <h4>同成分每日累计</h4>
                {analysis.report.dailyDoses.map((dose) => {
                  const percent = dose.status !== 'UNKNOWN' && dose.total.unit === dose.limit.unit
                    ? Math.min(100, (dose.total.amount / dose.limit.amount) * 100)
                    : null;
                  return (
                    <div className="dose-row" key={dose.ingredient}>
                      <div className="dose-label">
                        <strong>{dose.ingredient}</strong>
                        <span>{dose.status === 'ABOVE_LIMIT' ? '超过上限' : dose.status === 'UNKNOWN' ? '资料不足' : '在参考范围内'}</span>
                      </div>
                      <div className="dose-track" aria-hidden="true">
                        <span className={`dose-fill dose-${dose.status.toLowerCase()}`} style={{ width: percent === null ? '100%' : `${percent}%` }} />
                      </div>
                      <small>
                        {dose.total
                          ? `${dose.total.amount} ${dose.total.unit} / ${dose.limit?.amount ?? '—'} ${dose.limit?.unit ?? ''}`
                          : dose.status === 'UNKNOWN' ? dose.reason : '剂量结果不可用'}
                        {' '}{dose.evidenceIds.map((id) => `[${id}]`).join(' ')}
                      </small>
                    </div>
                  );
                })}
              </section>
            )}
            <AiSupplementaryPanel analysis={analysisResult} />
            <UncertaintyGuidanceCard analysis={analysisResult} collapsible />
            {analysis.warnings.length > 0 && (
              <ul className="audit-warning-list">
                {analysis.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
              </ul>
            )}
            <ReportEvidence evidence={analysis.evidence} />
          </div>
        </details>
      )}
    </section>
  );
}
