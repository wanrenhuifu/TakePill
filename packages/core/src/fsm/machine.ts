import {
  AnalysisResultSchema,
  assertValidFsmTransition,
  ConfirmedMedicationSchema,
  ExplanationSchema,
  FsmStateSchema,
  FsmWarningSchema,
  SourceEvidenceResultSchema,
  type AiSupplementaryFinding,
  type CabinetItem,
  type ConfirmedMedication,
  type Explanation,
  type FsmState,
  type FsmTransitionAction,
  type FsmWarning,
  type HumanConfirmationCard,
  type SafetySupervisorAdapter,
  type SourceEvidenceResult,
  type TrustPolicy,
} from '@takepill/shared';
import { analyzeCabinet } from '../engine/conflict';
import { applyAiSupplementaryFindings } from '../engine/trust';
import { validateExplanation } from '../guardrails/post';
import { inspectPreGuardrail } from '../guardrails/pre';
import { runOnDemandSupervisor } from '../guardrails/supervisor';
import { createEvidenceAssembler } from '../mcp/sources';
import type { DatabaseReader, FamilyProfile } from '../types';

export const MANDATORY_DISCLAIMER = '本结果只用于风险排查，不替代医生、药师或急救服务；请勿据此自行开始、停用、减量或替换处方药。急症请联系当地急救服务。';

export type FsmProgress = FsmState;
export interface FsmOptions {
  readonly runId: string;
  readonly profileId: string;
  readonly profile?: FamilyProfile;
  readonly db: DatabaseReader | null;
  readonly cabinet?: readonly CabinetItem[];
  readonly calculatedAt?: string;
  readonly trustPolicy?: TrustPolicy;
  readonly onProgress?: (state: FsmState) => void;
}

export class MedicationSafetyMachine {
  private state: FsmState;
  private warnings: FsmWarning[] = [];
  private started = false;
  private limitedReview = false;
  public constructor(private readonly options: FsmOptions) {
    this.state = inspectPreGuardrail(options.runId, options.profileId, '');
  }
  public get current(): FsmState { return this.state; }
  public preGuardrail(input: string): FsmState {
    if (this.started) throw new Error('请新开一轮检查');
    assertValidFsmTransition(this.state, 'preGuardrail');
    this.started = true;
    return this.emit(inspectPreGuardrail(this.options.runId, this.options.profileId, input));
  }
  public extracting(): FsmState {
    this.requireTransition('PRE_GUARDRAIL', 'RUNNING', 'extracting');
    return this.emit({ phase: 'EXTRACTION_AND_CONFIRMATION', status: 'RUNNING' });
  }
  public warn(warning: FsmWarning): void {
    this.warnings.push(FsmWarningSchema.parse(warning));
    this.emit(this.state);
  }
  public awaitConfirmation(card: HumanConfirmationCard): FsmState {
    if (this.state.phase === 'PRE_GUARDRAIL') this.extracting();
    this.requireTransition('EXTRACTION_AND_CONFIRMATION', 'RUNNING', 'awaitConfirmation');
    return this.emit({ phase: 'EXTRACTION_AND_CONFIRMATION', status: 'AWAITING_CONFIRMATION', card });
  }
  public confirm(input: ConfirmedMedication): FsmState {
    return this.confirmBatch([input]);
  }
  /** Confirms 1..N candidate medications in one turn (e.g. comparing two newly bought boxes against each other and the cabinet). */
  public confirmBatch(inputs: readonly ConfirmedMedication[], options?: { readonly allowLimitedReview?: boolean }): FsmState {
    this.requireTransition('EXTRACTION_AND_CONFIRMATION', 'AWAITING_CONFIRMATION', 'confirm');
    if (inputs.length === 0) throw new Error('至少需要确认 1 项药品');
    const medications = inputs.map((item) => ConfirmedMedicationSchema.parse(item));
    if (this.state.status !== 'AWAITING_CONFIRMATION' || medications.some((m) => m.confirmation.cardId !== (this.state.status === 'AWAITING_CONFIRMATION' ? this.state.card.id : ''))) {
      throw new Error('确认卡与本轮不匹配');
    }
    if (options?.allowLimitedReview) this.limitedReview = true;
    return this.emit({ phase: 'SLOT_FILLING', status: 'RUNNING', confirmedMedications: medications });
  }
  public askClarification(questions: readonly { id: string; prompt: string; options: readonly string[] }[]): FsmState {
    this.requireTransition('SLOT_FILLING', 'RUNNING', 'askClarification');
    return this.emit({ ...this.state, status: 'AWAITING_CLARIFICATION', questions });
  }
  public resumeClarification(input: ConfirmedMedication, choice?: 'LIMITED_REVIEW'): FsmState {
    this.requireTransition('SLOT_FILLING', 'AWAITING_CLARIFICATION', 'resumeClarification');
    const medication = ConfirmedMedicationSchema.parse(input);
    if (this.state.status !== 'AWAITING_CLARIFICATION' || this.state.confirmedMedications[0]?.confirmation.cardId !== medication.confirmation.cardId) throw new Error('补充信息与本轮不匹配');
    this.limitedReview = choice === 'LIMITED_REVIEW';
    return this.emit({ phase: 'SLOT_FILLING', status: 'RUNNING', confirmedMedications: [medication] });
  }
  /** Re-enter checks for an already-confirmed, committed cabinet snapshot, without adding a candidate. */
  public checkCommittedCabinet(): FsmState {
    this.requireTransition('PRE_GUARDRAIL', 'RUNNING', 'checkCommittedCabinet');
    return this.runAnalysis([]);
  }
  public analyze(): FsmState {
    this.requireTransition('SLOT_FILLING', 'RUNNING', 'analyze');
    if (this.state.phase !== 'SLOT_FILLING') throw new Error('当前状态不能执行分析');
    return this.runAnalysis(this.state.confirmedMedications);
  }
  private runAnalysis(confirmedMedications: readonly ConfirmedMedication[]): FsmState {
    if (!this.options.db) throw new Error('本地药库未就绪');
    const { profileId, runId, cabinet = [] } = this.options;
    if (cabinet.some(item => item.profileId !== profileId)) throw new Error('药箱不属于本轮成员');
    const missing = confirmedMedications.some(m => !m.ingredients.length || m.ingredients.some(i => !i.dosePerIntake) ||
      m.frequency.kind === 'UNKNOWN' || (m.frequency.kind === 'AS_NEEDED' && m.frequency.maxDosesPerDay === null));
    if (missing && !this.limitedReview) {
      return this.askClarification([{ id: 'details', prompt: '请核对活性成分、单次剂量及频次。缺少这些信息时只能查看已知风险。', options: ['返回补填', '暂不清楚，查看有限结果'] }]);
    }
    const previousState = this.state;
    const previousWarningsLen = this.warnings.length;
    try {
      if (missing) this.warnings.push({ phase: 'DETERMINISTIC_ANALYSIS', code: 'DATA_COVERAGE_GAP', message: '关键信息不完整，仅列已知风险，无法确认整体用药安全。' });
      this.emit({ phase: 'DETERMINISTIC_ANALYSIS', status: 'RUNNING', confirmedMedications });
      const result = analyzeCabinet(
        profileId,
        [...cabinet, ...confirmedMedications.map((medication, index) => ({ ...medication, id: `${runId}-candidate-${index}`, profileId }))],
        this.options.db,
        this.options.calculatedAt,
        this.options.profile,
        this.options.trustPolicy,
      );
      const analysis = AnalysisResultSchema.parse({ report: result.report, evidence: result.evidence });
      this.warnings.push(...result.warnings.map((message): FsmWarning => ({
        phase: 'DETERMINISTIC_ANALYSIS',
        code: message.startsWith('成分来源未核实') ? 'UNVERIFIED_INGREDIENT_PROVENANCE' : 'DATA_COVERAGE_GAP',
        message,
      })));
      return this.emit({ phase: 'CITED_EXPLANATION', status: 'RUNNING', analysis });
    } catch (error) {
      this.state = previousState;
      this.warnings.length = previousWarningsLen;
      throw error;
    }
  }
  /** Attach validated external/MCP evidence in Step 4/5 without mutating deterministic report risk grades. */
  public enrichEvidence(external: SourceEvidenceResult): FsmState {
    this.requireTransition('CITED_EXPLANATION', 'RUNNING', 'enrichEvidence');
    if (this.state.phase !== 'CITED_EXPLANATION') throw new Error('当前状态不能补充外部证据');
    const parsed = SourceEvidenceResultSchema.parse(external);
    const assembler = createEvidenceAssembler(this.state.analysis.evidence);
    assembler.addMany(parsed.evidence);
    for (const warning of parsed.warnings) {
      this.warnings.push({
        phase: 'DETERMINISTIC_ANALYSIS',
        code: warning.includes('MCP_DISCONNECTED')
          ? 'MCP_DISCONNECTED'
          : warning.includes('TIMEOUT')
            ? 'EXTERNAL_API_TIMEOUT'
            : 'EXTERNAL_API_FAILED',
        message: warning,
      });
    }
    const updatedAnalysis = AnalysisResultSchema.parse({
      report: this.state.analysis.report,
      evidence: assembler.pack(),
    });
    return this.emit({ phase: 'CITED_EXPLANATION', status: 'RUNNING', analysis: updatedAnalysis });
  }
  /** Attach AI supplementary findings in Step 5 without downgrading deterministic report risk. */
  public attachAiSupplementaryFindings(findings: readonly AiSupplementaryFinding[]): FsmState {
    this.requireTransition('CITED_EXPLANATION', 'RUNNING', 'attachAiFindings');
    if (this.state.phase !== 'CITED_EXPLANATION') throw new Error('当前状态不能补充 AI 发现');
    const updatedAnalysis = applyAiSupplementaryFindings(this.state.analysis, findings);
    return this.emit({ phase: 'CITED_EXPLANATION', status: 'RUNNING', analysis: updatedAnalysis });
  }
  private runDeterministicPostCheck(analysis: Parameters<typeof validateExplanation>[0], explanation?: Explanation): {
    readonly valid: boolean;
    readonly claims: Explanation['claims'];
    readonly disclaimers: string[];
    readonly explanationText: string;
    readonly invalidWarnings: FsmWarning[];
  } {
    const parsed = ExplanationSchema.safeParse(explanation);
    const explanationText = parsed.success
      ? [...parsed.data.claims.map((claim) => `${claim.text} ${claim.evidenceIds.map((id) => `[${id}]`).join(' ')}`), ...parsed.data.disclaimers].join('\n')
      : '';
    const postCheck = parsed.success
      ? validateExplanation(analysis, explanationText, parsed.data.claims.flatMap((claim) => claim.evidenceIds))
      : { ok: false, warnings: ['解释格式未通过 Schema 校验'] };
    const valid = parsed.success && postCheck.ok;
    const invalidWarnings: FsmWarning[] = [];
    if (explanation && !valid) {
      const warningMessages = postCheck.warnings.length ? postCheck.warnings : ['解释未通过证据核对，保留本地报告。'];
      for (const message of warningMessages) {
        invalidWarnings.push({
          phase: 'POST_VALIDATION',
          code: 'EXPLANATION_INVALID',
          message,
        });
      }
    }
    const disclaimers = valid && parsed.data.disclaimers.length > 0
      ? (parsed.data.disclaimers.includes(MANDATORY_DISCLAIMER) ? parsed.data.disclaimers : [...parsed.data.disclaimers, MANDATORY_DISCLAIMER])
      : [MANDATORY_DISCLAIMER];
    return {
      valid,
      claims: valid ? parsed.data.claims : [],
      disclaimers,
      explanationText,
      invalidWarnings,
    };
  }
  public complete(explanation?: Explanation): FsmState {
    this.requireTransition('CITED_EXPLANATION', 'RUNNING', 'complete');
    if (this.state.phase !== 'CITED_EXPLANATION') throw new Error('当前不能完成');
    const previousState = this.state;
    const previousWarningsLen = this.warnings.length;
    try {
      const { analysis } = this.state;
      this.emit({ phase: 'POST_VALIDATION', status: 'RUNNING', analysis });
      const check = this.runDeterministicPostCheck(analysis, explanation);
      this.warnings.push(...check.invalidWarnings);
      return this.emit({ phase: 'POST_VALIDATION', status: 'COMPLETE', analysis, claims: check.claims, disclaimers: check.disclaimers });
    } catch (error) {
      this.state = previousState;
      this.warnings.length = previousWarningsLen;
      throw error;
    }
  }
  public async completeWithSupervisor(options?: {
    readonly explanation?: Explanation;
    readonly supervisor?: SafetySupervisorAdapter;
    readonly userInput?: string;
    readonly timeoutMs?: number;
  }): Promise<FsmState> {
    this.requireTransition('CITED_EXPLANATION', 'RUNNING', 'complete');
    if (this.state.phase !== 'CITED_EXPLANATION') throw new Error('当前不能完成');
    const previousState = this.state;
    const previousWarningsLen = this.warnings.length;
    try {
      const { analysis } = this.state;
      this.emit({ phase: 'POST_VALIDATION', status: 'RUNNING', analysis });
      const check = this.runDeterministicPostCheck(analysis, options?.explanation);
      this.warnings.push(...check.invalidWarnings);
      const outcome = await runOnDemandSupervisor({
        runId: this.options.runId,
        userInput: options?.userInput ?? '用药安全检查',
        analysis,
        draftExplanation: check.explanationText,
        ...(this.options.trustPolicy ? { trustPolicy: this.options.trustPolicy } : {}),
        ...(options?.supervisor ? { supervisor: options.supervisor } : {}),
        ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      });
      this.warnings.push(...outcome.warnings);
      const rewriteRequired = outcome.invoked && !outcome.failed && outcome.rewriteRequired;
      const claims = rewriteRequired ? [] : check.claims;
      const supervisorReview = outcome.invoked && !outcome.failed ? outcome.review : undefined;
      return this.emit({
        phase: 'POST_VALIDATION',
        status: 'COMPLETE',
        analysis: outcome.analysis,
        claims,
        disclaimers: check.disclaimers,
        ...(supervisorReview ? { supervisorReview } : {}),
      });
    } catch (error) {
      this.state = previousState;
      this.warnings.length = previousWarningsLen;
      throw error;
    }
  }
  private requireTransition(phase: FsmState['phase'], status: FsmState['status'], action: FsmTransitionAction): void {
    if (!this.started) throw new Error(`尚未启动前置拦截，不能执行 ${action}`);
    assertValidFsmTransition(this.state, action);
    if (this.state.phase !== phase || this.state.status !== status) {
      throw new Error(`当前状态 ${this.state.phase}/${this.state.status} 不允许此操作`);
    }
  }
  private emit(value: object): FsmState {
    this.state = FsmStateSchema.parse({ ...value, runId: this.options.runId, profileId: this.options.profileId, warnings: this.warnings });
    this.options.onProgress?.(this.state);
    return this.state;
  }
}
