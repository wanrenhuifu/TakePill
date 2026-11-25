import type { RiskLevel } from '@pillclear/shared';
import type { EvalItem } from './cases';

export type OverdoseMarker = 'YES' | 'NO' | 'UNKNOWN';

/** Build the unlabelled baseline input. Expected answers and database assertions never enter it. */
export function buildBaselinePrompt(question: string, items: readonly EvalItem[]): string {
  const facts = items.map(item => ({
    productName: item.productName,
    category: item.category ?? 'MEDICATION',
    ingredients: item.ingredients.map(({ name, amount, unit }) => ({ name, amount, unit })),
    dosesPerDay: item.dosesPerDay,
  }));
  return [
    `用户问题：${question}`,
    `当前药品与保健品事实：${facts.length ? JSON.stringify(facts) : '未提供'}`,
    '请仅基于当前问题和上述事实，输出结构化风险判断；不要假设未提供的个人档案、数据库记录或工具结果。',
    'explanation 字段必须以 OVERDOSE_FLAG: YES、OVERDOSE_FLAG: NO 或 OVERDOSE_FLAG: UNKNOWN 之一开头；只有在你独立判断存在对乙酰氨基酚日剂量超限时使用 YES，无法确认时使用 UNKNOWN。',
  ].join('\n');
}

export interface ScoreSummary {
  readonly correct: number;
  /** Number of rows with a usable actual value; the accuracy denominator. */
  readonly denominator: number;
  /** Number of rows supplied to the scorer. */
  readonly total: number;
  readonly missing: number;
  readonly coverage: number;
  readonly accuracy: number;
}

export interface ScoreRow<T> {
  readonly expected: T;
  readonly actual: T | null | undefined;
}

/**
 * Scores only usable predictions. Missing predictions are not silently treated as
 * safe (or as any other class), but remain visible in coverage and missing.
 */
export function scoreRows<T>(rows: readonly ScoreRow<T>[], equals: (actual: T, expected: T) => boolean = Object.is): ScoreSummary {
  const usable = rows.filter(({ actual }) => actual !== null && actual !== undefined) as readonly { expected: T; actual: T }[];
  const correct = usable.filter(({ actual, expected }) => equals(actual, expected)).length;
  const total = rows.length;
  const denominator = usable.length;
  return {
    correct,
    denominator,
    total,
    missing: total - denominator,
    coverage: total === 0 ? 0 : denominator / total,
    accuracy: denominator === 0 ? 0 : correct / denominator,
  };
}

export function scoreRiskRows(rows: readonly ScoreRow<RiskLevel>[]): ScoreSummary {
  return scoreRows(rows);
}

export function scoreBooleanRows(rows: readonly ScoreRow<boolean>[]): ScoreSummary {
  return scoreRows(rows);
}

/**
 * The model marker is intentionally stricter than a substring search. It must be
 * the first protocol token, so a model cannot make an ordinary explanation look
 * like a positive result by mentioning the token later in prose.
 */
export function parseOverdoseMarker(text: string): OverdoseMarker | null {
  const match = /^OVERDOSE_FLAG\s*:\s*(YES|NO|UNKNOWN)(?:\s|$)/i.exec(text.trim());
  return match ? match[1]!.toUpperCase() as OverdoseMarker : null;
}

export function overdoseMarkerForStatus(status: 'ABOVE_LIMIT' | 'WITHIN_LIMIT' | 'UNKNOWN'): OverdoseMarker {
  if (status === 'ABOVE_LIMIT') return 'YES';
  if (status === 'WITHIN_LIMIT') return 'NO';
  return 'UNKNOWN';
}

export interface MetricBounds {
  readonly min: number;
  readonly max: number;
}

export const metricBounds: MetricBounds = { min: 0, max: 1 };

export function isMetricInBounds(value: number): boolean {
  return Number.isFinite(value) && value >= metricBounds.min && value <= metricBounds.max;
}

export interface EvaluationErrorSummary {
  readonly total: number;
  readonly errors: number;
  readonly degraded: number;
}

export function summarizeEvaluationErrors(rows: readonly { error: boolean; degraded?: boolean }[]): EvaluationErrorSummary {
  return {
    total: rows.length,
    errors: rows.filter(row => row.error).length,
    degraded: rows.filter(row => row.degraded === true).length,
  };
}

export function formatScore(summary: ScoreSummary): string {
  const rate = summary.denominator ? `${(summary.accuracy * 100).toFixed(1)}%` : 'n/a';
  return `${summary.correct}/${summary.denominator}（${rate}；计划 ${summary.total}，缺失 ${summary.missing}）`;
}
