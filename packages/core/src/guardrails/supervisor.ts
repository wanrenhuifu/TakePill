import {
  SupervisorReviewRequestSchema,
  SupervisorReviewResultSchema,
  type AnalysisResult,
  type FsmWarning,
  type SafetySupervisorAdapter,
  type SupervisorReviewResult,
  type SupervisorTriggerReason,
  type TrustPolicy,
} from '@takepill/shared';
import { applyAiSupplementaryFindings, resolveTrustPolicy } from '../engine/trust';
import { inspectPreGuardrail } from './pre';

export const DEFAULT_SUPERVISOR_TIMEOUT_MS = 20_000;

export interface SupervisorTriggerInput {
  readonly analysis: AnalysisResult;
  readonly trustPolicy?: Partial<TrustPolicy>;
  readonly userInput?: string;
  readonly suspectedEmergency?: boolean;
  readonly stopOrChangeMed?: boolean;
}

export function determineSupervisorTriggers(input: SupervisorTriggerInput): SupervisorTriggerReason[] {
  const policy = resolveTrustPolicy(input.trustPolicy);
  if (!policy.supervisorEnabled) return [];

  const allowed = new Set<SupervisorTriggerReason>(policy.supervisorTriggers);
  const triggers: SupervisorTriggerReason[] = [];
  const push = (reason: SupervisorTriggerReason) => {
    if (allowed.has(reason) && !triggers.includes(reason)) {
      triggers.push(reason);
    }
  };

  const { report } = input.analysis;
  const effectiveRisk = input.analysis.effectiveOverallRisk ?? report.overallRisk;

  if (effectiveRisk === 'HIGH' || report.overallRisk === 'HIGH') {
    push('HIGH_RISK');
  }

  if (
    effectiveRisk === 'UNKNOWN'
    || report.findings.some((finding) => finding.assessment.level === 'UNKNOWN')
    || report.dailyDoses.some((dose) => dose.status === 'UNKNOWN')
  ) {
    push('UNKNOWN_RISK');
  }

  if (
    report.dailyDoses.some((dose) => dose.status === 'ABOVE_LIMIT' || dose.status === 'UNKNOWN')
    || report.findings.some((finding) => finding.kind === 'DUPLICATE_INGREDIENT')
  ) {
    push('DOSE_ISSUE');
  }

  let preReason: string | null = null;
  if (input.userInput) {
    const pre = inspectPreGuardrail('supervisor-check', report.profileId, input.userInput);
    if (pre.status === 'BLOCKED') {
      preReason = pre.reason;
    }
  }

  if (input.suspectedEmergency || preReason === 'ACUTE_SYMPTOMS' || preReason === 'SUSPECTED_OVERDOSE') {
    push('SUSPECTED_EMERGENCY');
  }

  if (input.stopOrChangeMed || preReason === 'UNSUPERVISED_PRESCRIPTION_CHANGE' || preReason === 'PRESCRIPTION_REQUEST') {
    push('STOP_OR_CHANGE_MED');
  }

  return triggers;
}

export function summarizeAnalysisForSupervisor(analysis: AnalysisResult): string {
  const { report, evidence } = analysis;
  const effectiveRisk = analysis.effectiveOverallRisk ?? report.overallRisk;
  const lines: string[] = [
    `引擎保底总体风险: ${report.overallRisk}`,
    `当前有效总体风险: ${effectiveRisk}`,
    `证据编号: ${evidence.items.map((item) => item.id).join(', ') || '无'}`,
  ];

  if (report.findings.length > 0) {
    lines.push('发现项:');
    for (const finding of report.findings) {
      const refs = finding.assessment.evidenceIds.join(',');
      lines.push(`- [${finding.assessment.level}] ${finding.subject} (${finding.kind}): ${finding.assessment.reason}${refs ? ` [${refs}]` : ''}`);
    }
  } else {
    lines.push('发现项: 无');
  }

  if (report.dailyDoses.length > 0) {
    lines.push('日剂量核算:');
    for (const dose of report.dailyDoses) {
      if (dose.status === 'UNKNOWN') {
        lines.push(`- ${dose.ingredient}: UNKNOWN (${dose.reason})`);
      } else {
        lines.push(`- ${dose.ingredient}: ${dose.status} (${dose.total.amount}${dose.total.unit} / ${dose.limit.amount}${dose.limit.unit})`);
      }
    }
  }

  if (analysis.aiSupplementaryFindings?.length) {
    lines.push('AI 补充发现:');
    for (const extra of analysis.aiSupplementaryFindings) {
      lines.push(`- [${extra.level}] ${extra.subject} (${extra.label}): ${extra.reason}`);
    }
  }

  return lines.join('\n');
}

export type OnDemandSupervisorOutcome =
  | {
    readonly invoked: false;
    readonly skippedReason: 'DISABLED_BY_USER' | 'NOT_TRIGGERED' | 'NO_SUPERVISOR_MODEL';
    readonly triggers: readonly SupervisorTriggerReason[];
    readonly analysis: AnalysisResult;
    readonly warnings: readonly FsmWarning[];
  }
  | {
    readonly invoked: true;
    readonly failed: true;
    readonly triggers: readonly SupervisorTriggerReason[];
    readonly analysis: AnalysisResult;
    readonly warnings: readonly FsmWarning[];
  }
  | {
    readonly invoked: true;
    readonly failed: false;
    readonly triggers: readonly SupervisorTriggerReason[];
    readonly review: SupervisorReviewResult;
    readonly analysis: AnalysisResult;
    readonly rewriteRequired: boolean;
    readonly warnings: readonly FsmWarning[];
  };

export interface RunOnDemandSupervisorOptions {
  readonly runId: string;
  readonly userInput: string;
  readonly analysis: AnalysisResult;
  readonly draftExplanation: string;
  readonly trustPolicy?: Partial<TrustPolicy>;
  readonly supervisor?: SafetySupervisorAdapter;
  readonly timeoutMs?: number;
  readonly suspectedEmergency?: boolean;
  readonly stopOrChangeMed?: boolean;
}

async function withTimeout<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const timeoutError = new Error('安全审核超时');
          controller.abort(timeoutError);
          reject(timeoutError);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function runOnDemandSupervisor(
  options: RunOnDemandSupervisorOptions,
): Promise<OnDemandSupervisorOutcome> {
  const policy = resolveTrustPolicy(options.trustPolicy);
  if (!policy.supervisorEnabled) {
    return {
      invoked: false,
      skippedReason: 'DISABLED_BY_USER',
      triggers: [],
      analysis: options.analysis,
      warnings: [],
    };
  }

  const triggers = determineSupervisorTriggers({
    analysis: options.analysis,
    trustPolicy: policy,
    userInput: options.userInput,
    ...(options.suspectedEmergency !== undefined ? { suspectedEmergency: options.suspectedEmergency } : {}),
    ...(options.stopOrChangeMed !== undefined ? { stopOrChangeMed: options.stopOrChangeMed } : {}),
  });

  if (triggers.length === 0) {
    return {
      invoked: false,
      skippedReason: 'NOT_TRIGGERED',
      triggers,
      analysis: options.analysis,
      warnings: [],
    };
  }

  if (!options.supervisor) {
    return {
      invoked: false,
      skippedReason: 'NO_SUPERVISOR_MODEL',
      triggers,
      analysis: options.analysis,
      warnings: [{
        phase: 'POST_VALIDATION',
        code: 'SUPERVISOR_UNAVAILABLE',
        message: `本次触发了高风险复核条件（${triggers.join('、')}），但未配置独立审核模型；已保留确定性检查结果与风险提示。`,
      }],
    };
  }

  const effectiveOverallRisk = options.analysis.effectiveOverallRisk ?? options.analysis.report.overallRisk;
  const request = SupervisorReviewRequestSchema.parse({
    runId: options.runId,
    userInput: options.userInput.trim() || '用药安全检查',
    triggers,
    engineOverallRisk: options.analysis.report.overallRisk,
    effectiveOverallRisk,
    analysisSummary: summarizeAnalysisForSupervisor(options.analysis),
    draftExplanation: options.draftExplanation.trim() || '（无模型草稿，仅保留结构化报告）',
    ...(options.analysis.aiSupplementaryFindings !== undefined
      ? { aiSupplementaryFindings: options.analysis.aiSupplementaryFindings }
      : {}),
  });

  let review: SupervisorReviewResult;
  try {
    const raw = await withTimeout(
      (signal) => options.supervisor!.review(request, { signal }),
      options.timeoutMs ?? DEFAULT_SUPERVISOR_TIMEOUT_MS,
    );
    review = SupervisorReviewResultSchema.parse(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message.slice(0, 160) : '未知错误';
    return {
      invoked: true,
      failed: true,
      triggers,
      analysis: options.analysis,
      warnings: [{
        phase: 'POST_VALIDATION',
        code: 'SUPERVISOR_FAILED',
        message: `独立安全审核失败或超时（${detail}）；已原样保留确定性报告，未降低任何风险等级。`,
      }],
    };
  }

  let updatedAnalysis = options.analysis;
  if (review.supplementaryFindings?.length) {
    updatedAnalysis = applyAiSupplementaryFindings(updatedAnalysis, review.supplementaryFindings);
  }

  const warnings: FsmWarning[] = [];
  if (review.verdict === 'APPEND_WARNING') {
    for (const warningText of review.appendedWarnings) {
      warnings.push({
        phase: 'POST_VALIDATION',
        code: 'SUPERVISOR_WARNING',
        message: warningText,
        ...(review.reviewerModel ? { source: review.reviewerModel } : {}),
      });
    }
  }

  const rewriteRequired = review.verdict === 'REWRITE_REQUIRED';
  if (rewriteRequired) {
    warnings.push({
      phase: 'POST_VALIDATION',
      code: 'SUPERVISOR_REWRITE_REQUIRED',
      message: review.rewriteGuidance ?? '独立审核要求重写解释草稿，已拦截原草稿。',
      ...(review.reviewerModel ? { source: review.reviewerModel } : {}),
    });
  }

  return {
    invoked: true,
    failed: false,
    triggers,
    review,
    analysis: updatedAnalysis,
    rewriteRequired,
    warnings,
  };
}
