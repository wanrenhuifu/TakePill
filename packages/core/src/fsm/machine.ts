import {
  AnalysisResultSchema, ConfirmedMedicationSchema, FsmStateSchema, ExplanationSchema, type Explanation, type ConfirmedMedication, type FsmState, type FsmWarning, type HumanConfirmationCard, type CabinetItem,
} from '@pillclear/shared';
import { inspectPreGuardrail } from '../guardrails/pre';
import type { DatabaseReader, FamilyProfile } from '../types';
import { analyzeCabinet } from '../engine/conflict';

export type FsmProgress = FsmState;
export interface FsmOptions {
  readonly runId: string;
  readonly profileId: string;
  readonly profile?: FamilyProfile;
  readonly db: DatabaseReader | null;
  readonly cabinet?: readonly CabinetItem[];
  readonly onProgress?: (state: FsmState) => void;
}

export class MedicationSafetyMachine {
  private state: FsmState;
  private warnings: FsmWarning[] = [];
  private started = false;
  public constructor(private readonly options: FsmOptions) {
    this.state = inspectPreGuardrail(options.runId, options.profileId, '');
  }
  public get current(): FsmState { return this.state; }
  public preGuardrail(input: string): FsmState {
    if (this.started) throw new Error('请新开一轮检查');
    this.started = true;
    return this.emit(inspectPreGuardrail(this.options.runId, this.options.profileId, input));
  }
  public extracting(): FsmState {
    this.require('PRE_GUARDRAIL', 'RUNNING');
    return this.emit({ phase: 'EXTRACTION_AND_CONFIRMATION', status: 'RUNNING' });
  }
  public warn(warning: FsmWarning): void {
    this.warnings.push(warning);
    this.emit(this.state);
  }
  public awaitConfirmation(card: HumanConfirmationCard): FsmState {
    if (this.state.phase === 'PRE_GUARDRAIL') this.extracting();
    this.require('EXTRACTION_AND_CONFIRMATION', 'RUNNING');
    return this.emit({ phase: 'EXTRACTION_AND_CONFIRMATION', status: 'AWAITING_CONFIRMATION', card });
  }
  public confirm(input: ConfirmedMedication): FsmState {
    this.require('EXTRACTION_AND_CONFIRMATION', 'AWAITING_CONFIRMATION');
    const medication = ConfirmedMedicationSchema.parse(input);
    if (this.state.status !== 'AWAITING_CONFIRMATION' || this.state.card.id !== medication.confirmation.cardId) throw new Error('确认卡与本轮不匹配');
    return this.emit({ phase: 'SLOT_FILLING', status: 'RUNNING', confirmedMedications: [medication] });
  }
  public askClarification(questions: readonly { id: string; prompt: string; options: readonly string[] }[]): FsmState {
    this.require('SLOT_FILLING', 'RUNNING');
    return this.emit({ ...this.state, status: 'AWAITING_CLARIFICATION', questions });
  }
  public resumeClarification(input: ConfirmedMedication): FsmState {
    this.require('SLOT_FILLING', 'AWAITING_CLARIFICATION');
    const medication = ConfirmedMedicationSchema.parse(input);
    if (this.state.status !== 'AWAITING_CLARIFICATION' || this.state.confirmedMedications[0]?.confirmation.cardId !== medication.confirmation.cardId) throw new Error('补充信息与本轮不匹配');
    return this.emit({ phase: 'SLOT_FILLING', status: 'RUNNING', confirmedMedications: [medication] });
  }
  /** Re-enter checks for an already-confirmed, committed cabinet snapshot, without adding a candidate. */
  public checkCommittedCabinet(): FsmState {
    this.require('PRE_GUARDRAIL', 'RUNNING');
    this.extracting();
    this.emit({ phase: 'SLOT_FILLING', status: 'RUNNING', confirmedMedications: [] });
    return this.analyze();
  }
  public analyze(): FsmState {
    this.require('SLOT_FILLING', 'RUNNING');
    if (this.state.phase !== 'SLOT_FILLING' || !this.options.db) throw new Error('本地药库未就绪');
    const confirmedMedications = this.state.confirmedMedications;
    const { profileId, runId, cabinet = [] } = this.options;
    if (cabinet.some(item => item.profileId !== profileId)) throw new Error('药箱不属于本轮成员');
    this.emit({ phase: 'DETERMINISTIC_ANALYSIS', status: 'RUNNING', confirmedMedications });
    const result = analyzeCabinet(profileId, [...cabinet, ...confirmedMedications.map((medication, index) => ({ ...medication, id: `${runId}-candidate-${index}`, profileId }))], this.options.db, undefined, this.options.profile);
    const analysis = AnalysisResultSchema.parse({ report: result.report, evidence: result.evidence });
    this.warnings.push(...result.warnings.map((message): FsmWarning => ({ phase: 'DETERMINISTIC_ANALYSIS', code: 'DATA_COVERAGE_GAP', message })));
    return this.emit({ phase: 'CITED_EXPLANATION', status: 'RUNNING', analysis });
  }
  public complete(explanation?: Explanation): FsmState {
    this.require('CITED_EXPLANATION', 'RUNNING');
    if (this.state.phase !== 'CITED_EXPLANATION') throw new Error('当前不能完成');
    const { analysis } = this.state;
    this.emit({ phase: 'POST_VALIDATION', status: 'RUNNING', analysis });
    const parsed = ExplanationSchema.safeParse(explanation);
    const ids = new Set(analysis.evidence.items.map(item => item.id));
    const valid = parsed.success && parsed.data.claims.every(claim => claim.evidenceIds.every(id => ids.has(id))) && analysis.report.findings.every(finding => (
      !['HIGH', 'MODERATE'].includes(finding.assessment.level) || parsed.data.claims.some(claim => finding.assessment.evidenceIds.some(id => claim.evidenceIds.includes(id)))
    ));
    if (explanation && !valid) this.warnings.push({ phase: 'POST_VALIDATION', code: 'EXPLANATION_INVALID', message: '解释未通过证据核对，保留本地报告。' });
    return this.emit({ phase: 'POST_VALIDATION', status: 'COMPLETE', analysis, claims: valid ? parsed.data.claims : [], disclaimers: ['本结果只用于风险排查，不替代医生或药师诊疗。'] });
  }
  private require(phase: FsmState['phase'], status: FsmState['status']): void {
    if (!this.started || this.state.phase !== phase || this.state.status !== status) throw new Error(`当前状态 ${this.state.phase}/${this.state.status} 不允许此操作`);
  }
  private emit(value: object): FsmState {
    this.state = FsmStateSchema.parse({ ...value, runId: this.options.runId, profileId: this.options.profileId, warnings: this.warnings });
    this.options.onProgress?.(this.state);
    return this.state;
  }
}
