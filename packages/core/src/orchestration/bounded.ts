import {
  ActionProposalBatchSchema,
  ActionProposalSchema,
  type ActionProposal,
  type AnalysisResult,
  type CabinetItem,
  type ConfirmedMedication,
  type FamilyProfile,
} from '@takepill/shared';
import { analyzeCabinet } from '../engine/conflict';
import { inspectPreGuardrail } from '../guardrails/pre';
import type { DatabaseReader } from '../types';
import {
  BoundedOrchestrationResultSchema,
  DrugLookupOutputSchema,
  FamilyMemberListOutputSchema,
  GetMemberCabinetInputSchema,
  ListFamilyMembersInputSchema,
  LookupDrugInfoInputSchema,
  MemberCabinetOutputSchema,
  ProposeActionsInputSchema,
  RunSafetyCheckInputSchema,
  SafetyCheckOutputSchema,
  ToolCallSchema,
  ToolModelResponseSchema,
  ToolResultSchema,
  ToolTraceEntrySchema,
  type BoundedOrchestrationResult,
  type DeterministicCheckResult,
  type ToolModelRequest,
  type ToolResult,
} from './schemas';
import { z } from 'zod';

export interface ToolContext {
  readonly members: readonly FamilyProfile[];
  readonly cabinets: Readonly<Record<string, readonly CabinetItem[]>>;
  readonly db: DatabaseReader;
  readonly profile?: FamilyProfile;
  readonly calculatedAt?: string;
}

/**
 * Provider-neutral model seam. Tests can supply scripted responses and no token
 * or network work is needed by the bounded runner.
 */
export interface ToolModel {
  readonly supportsTools?: boolean;
  step(request: ToolModelRequest): Promise<unknown>;
}

export interface BoundedOrchestrationOptions {
  readonly runId: string;
  readonly profileId: string;
  readonly input: string;
  readonly context: ToolContext;
  readonly model: ToolModel;
  readonly maxSteps?: 4;
}

const MAX_STEPS = 4 as const;
const actionResultSchema = z.object({
  batch: z.unknown(),
  requiresSafetyCheck: z.boolean().default(false),
  candidateId: z.string().optional(),
});

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : '工具执行失败';
}

function isKnownTool(name: string): boolean {
  return ['list_family_members', 'get_member_cabinet', 'lookup_drug_info', 'run_safety_check', 'propose_actions'].includes(name);
}

function asToolResult(value: ToolResult): ToolResult {
  return ToolResultSchema.parse(value);
}

function isUnsafeAnalysis(analysis: AnalysisResult): boolean {
  return analysis.report.overallRisk === 'HIGH' || analysis.report.overallRisk === 'UNKNOWN' ||
    analysis.report.dailyDoses.some((dose) => dose.status === 'ABOVE_LIMIT' || dose.status === 'UNKNOWN');
}

export class BoundedOrchestrator {
  public constructor(private readonly options: BoundedOrchestrationOptions) {}

  public async run(): Promise<BoundedOrchestrationResult> {
    const { runId, profileId, input, context } = this.options;
    const pre = inspectPreGuardrail(runId, profileId, input);
    if (pre.status === 'BLOCKED') {
      return this.result('BLOCKED', pre.guidance, [], [], [], ['输入命中安全前置拦截，未调用模型或工具。'], false);
    }
    if (this.options.model.supportsTools === false) {
      return this.result('DEGRADED', '当前模型不支持受限工具编排，请改用手动确认流程。', [], [], [], ['PROVIDER_TOOL_UNSUPPORTED'], true);
    }

    const checks: DeterministicCheckResult[] = [];
    const proposedActions: BoundedOrchestrationResult['proposedActions'] = [];
    const trace: BoundedOrchestrationResult['toolTrace'] = [];
    const warnings: string[] = [];
    const toolResults: ToolResult[] = [];
    let assistantText = '';
    let repairUsed = false;

    for (let step = 1; step <= (this.options.maxSteps ?? MAX_STEPS); step += 1) {
      let response;
      try {
        const raw = await this.options.model.step({ input, step, toolResults, ...(repairUsed ? { repair: '上次工具调用或响应未通过 Schema，请仅返回有效工具调用。' } : {}) });
        response = ToolModelResponseSchema.parse(raw);
      } catch (error) {
        if (!repairUsed) {
          repairUsed = true;
          warnings.push(`第 ${step} 步模型响应校验失败，已请求一次修复：${messageOf(error)}`);
          continue;
        }
        warnings.push(`模型响应校验失败，安全收口：${messageOf(error)}`);
        return this.result('DEGRADED', assistantText, checks, proposedActions, trace, warnings, true);
      }
      assistantText = response.assistantText ?? assistantText;
      if (response.toolCalls.length === 0) {
        return this.result('COMPLETE', assistantText, checks, proposedActions, trace, warnings, false);
      }

      let hadFailure = false;
      for (const rawCall of response.toolCalls) {
        const parsedCall = ToolCallSchema.safeParse(rawCall);
        if (!parsedCall.success) {
          hadFailure = true;
          const callId = `invalid-${step}-${trace.length + 1}`;
          const result = asToolResult({ callId, name: 'invalid_tool_call', ok: false, error: { code: 'INVALID_ARGUMENTS', message: parsedCall.error.message } } as ToolResult);
          toolResults.push(result);
          warnings.push(`工具调用参数格式无效：${parsedCall.error.message}`);
          continue;
        }
        const result = await this.execute(parsedCall.data.id, parsedCall.data.name, parsedCall.data.args, context, checks, proposedActions, step);
        toolResults.push(result);
        trace.push(ToolTraceEntrySchema.parse({ step, callId: result.callId, name: result.name, status: result.ok ? 'SUCCEEDED' : 'FAILED', ...(result.error ? { errorCode: result.error.code } : {}) }));
        if (!result.ok) hadFailure = true;
      }
      if (hadFailure && !repairUsed) repairUsed = true;
    }
    warnings.push(`已达到工具编排最大步数 ${this.options.maxSteps ?? MAX_STEPS}，未继续调用模型。`);
    return this.result('MAX_STEPS', assistantText, checks, proposedActions, trace, warnings, true);
  }

  private async execute(
    callId: string,
    name: string,
    args: unknown,
    context: ToolContext,
    checks: DeterministicCheckResult[],
    proposedActions: BoundedOrchestrationResult['proposedActions'],
    step: number,
  ): Promise<ToolResult> {
    if (!isKnownTool(name)) return asToolResult({ callId, name: name as never, ok: false, error: { code: 'UNKNOWN_TOOL', message: `不允许调用工具：${name}` } } as ToolResult);
    try {
      if (name === 'list_family_members') {
        const input = ListFamilyMembersInputSchema.parse(args);
        void input;
        return asToolResult({ callId, name, ok: true, output: FamilyMemberListOutputSchema.parse(context.members) });
      }
      if (name === 'get_member_cabinet') {
        const { profileId } = GetMemberCabinetInputSchema.parse(args);
        if (!context.members.some((member) => member.id === profileId)) throw new Error('成员不存在');
        return asToolResult({ callId, name, ok: true, output: MemberCabinetOutputSchema.parse(context.cabinets[profileId] ?? []) });
      }
      if (name === 'lookup_drug_info') {
        const { name: query } = LookupDrugInfoInputSchema.parse(args);
        const matches = context.db.findDrugsByName(query);
        return asToolResult({ callId, name, ok: true, output: DrugLookupOutputSchema.parse({ query, status: matches.length ? 'KNOWN' : 'UNKNOWN', matches }) });
      }
      if (name === 'run_safety_check') {
        const { profileId, candidateId, candidate } = RunSafetyCheckInputSchema.parse(args);
        if (profileId !== this.options.profileId) throw new Error('安全检查成员与当前成员不一致');
        const cabinet = context.cabinets[profileId] ?? [];
        if (cabinet.some((item) => item.profileId !== profileId)) throw new Error('药箱成员不一致');
        const result = analyzeCabinet(profileId, [...cabinet, { ...candidate, id: candidateId, profileId }], context.db, context.calculatedAt, context.profile);
        const analysis = { report: result.report, evidence: result.evidence } as AnalysisResult;
        const check = { candidateId, risk: result.report.overallRisk, analysis, warnings: [...result.warnings] };
        checks.push(check);
        return asToolResult({ callId, name, ok: true, output: SafetyCheckOutputSchema.parse(check) });
      }
      const parsed = ProposeActionsInputSchema.parse(args);
      const batch = ActionProposalBatchSchema.parse(parsed.batch);
      const candidateCheck = parsed.candidateId ? checks.find((check) => check.candidateId === parsed.candidateId) : undefined;
      if (parsed.requiresSafetyCheck && !candidateCheck) {
        return asToolResult({ callId, name, ok: false, error: { code: 'WRITE_BLOCKED', message: '条件写入必须先完成同一候选的真实安全检查' } });
      }
      if (parsed.requiresSafetyCheck && candidateCheck && isUnsafeAnalysis(candidateCheck.analysis)) {
        return asToolResult({ callId, name, ok: false, error: { code: 'WRITE_BLOCKED', message: '安全检查为 HIGH、UNKNOWN 或剂量不确定，不能生成条件加药提议' } });
      }
      const actions = batch.actions.filter((action) => action.selected !== false);
      for (const action of actions) {
        const validated = ActionProposalSchema.parse(action);
        proposedActions.push({ status: 'QUEUED_FOR_USER_CONFIRMATION', actionId: validated.actionId, action: validated });
      }
      return asToolResult({ callId, name, ok: true, output: { status: 'QUEUED_FOR_USER_CONFIRMATION', actionIds: actions.map((action) => action.actionId) } });
    } catch (error) {
      const code = name === 'propose_actions' ? 'INVALID_ARGUMENTS' : 'TOOL_FAILED';
      return asToolResult({ callId, name, ok: false, error: { code, message: messageOf(error) } });
    }
  }

  private result(
    status: BoundedOrchestrationResult['status'],
    assistantText: string,
    deterministicCheckResults: readonly DeterministicCheckResult[],
    proposedActions: readonly BoundedOrchestrationResult['proposedActions'][number][],
    toolTrace: readonly BoundedOrchestrationResult['toolTrace'][number][],
    warnings: readonly string[],
    degraded: boolean,
  ): BoundedOrchestrationResult {
    return BoundedOrchestrationResultSchema.parse({ status, assistantText, deterministicCheckResults, proposedActions, toolTrace, warnings, degraded });
  }
}

export async function runBoundedOrchestration(options: BoundedOrchestrationOptions): Promise<BoundedOrchestrationResult> {
  return new BoundedOrchestrator(options).run();
}
