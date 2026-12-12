import {
  ActionProposalBatchSchema,
  ActionProposalSchema,
  SourceEvidenceRequestSchema,
  SourceEvidenceResultSchema,
  AnalysisResultSchema,
  ConfirmedMedicationSchema,
  type ConfirmedMedication,
  type AnalysisResult,
  type CabinetItem,
  type FamilyProfile,
  type SourceEvidenceAdapter,
} from '@takepill/shared';
import { analyzeCabinet } from '../engine/conflict';
import { inspectPreGuardrail } from '../guardrails/pre';
import { createEvidenceAssembler, type EvidenceAssembler } from '../mcp/sources';
import type { DatabaseReader } from '../types';
import {
  BoundedOrchestrationResultSchema,
  DrugLookupOutputSchema,
  FamilyMemberListOutputSchema,
  GetMemberCabinetInputSchema,
  ListFamilyMembersInputSchema,
  LookupDrugInfoInputSchema,
  LookupExternalEvidenceInputSchema,
  LookupExternalEvidenceOutputSchema,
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

export interface ToolContext {
  readonly members: readonly FamilyProfile[];
  readonly cabinets: Readonly<Record<string, readonly CabinetItem[]>>;
  readonly db: DatabaseReader;
  readonly profile?: FamilyProfile;
  readonly calculatedAt?: string;
  readonly evidenceAdapter?: SourceEvidenceAdapter;
  readonly authorizedExternalSources?: boolean;
  /** Populated by the host after confirmation, scoped to this run and member. */
  readonly confirmedCandidates?: ReadonlyMap<string, ConfirmedMedication>;
  readonly shareCabinet?: boolean;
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

function messageOf(error: unknown): string {
  return error instanceof Error && error.message === '请求超时' ? '请求超时' : '工具或模型返回无效，未核实结果';
}

function isKnownTool(name: string): boolean {
  return ['list_family_members', 'get_member_cabinet', 'lookup_drug_info', 'lookup_external_evidence', 'run_safety_check', 'propose_actions'].includes(name);
}

function asToolResult(value: ToolResult): ToolResult {
  return ToolResultSchema.parse(value);
}

function mergeAnalysis(result: AnalysisResult, assembler: EvidenceAssembler): AnalysisResult {
  const ids = new Map(result.evidence.items.map(({ id, ...draft }) => [id, assembler.add(draft)]));
  const remap = (id: string) => ids.get(id);
  const { report } = result;
  return AnalysisResultSchema.parse({
    report: {
      ...report,
      findings: report.findings.map(finding => ({
        ...finding,
        assessment: { ...finding.assessment, evidenceIds: finding.assessment.evidenceIds.map(remap) },
        ...(finding.spacing ? { spacing: { ...finding.spacing, evidenceId: remap(finding.spacing.evidenceId) } } : {}),
      })),
      dailyDoses: report.dailyDoses.map(dose => ({ ...dose, evidenceIds: dose.evidenceIds.map(remap) })),
    },
    evidence: assembler.pack(),
  });
}

async function bounded<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('请求超时')), ms);
    })]);
  } finally { clearTimeout(timer); }
}

function isUnsafeAnalysis(analysis: AnalysisResult): boolean {
  return analysis.report.overallRisk === 'HIGH' || analysis.report.overallRisk === 'UNKNOWN' ||
    analysis.report.findings.some(f => f.assessment.level === 'UNKNOWN') || analysis.report.dailyDoses.some((dose) => dose.status === 'ABOVE_LIMIT' || dose.status === 'UNKNOWN');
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
    const assembler = createEvidenceAssembler();
    let assistantText = '';
    let repairUsed = false;

    for (let step = 1; step <= (this.options.maxSteps ?? MAX_STEPS); step += 1) {
      let response;
      try {
        const raw = await bounded(this.options.model.step({ input, step, toolResults: structuredClone(toolResults), ...(repairUsed ? { repair: '上次工具调用或响应未通过 Schema，请仅返回有效工具调用。' } : {}) }), 30_000);
        response = ToolModelResponseSchema.parse(raw);
      } catch (error) {
        if (!repairUsed) {
          repairUsed = true;
          warnings.push(`第 ${step} 步模型响应校验失败，已请求一次修复：${messageOf(error)}`);
          continue;
        }
        warnings.push(`模型响应校验失败，安全收口：${messageOf(error)}`);
        return this.result('DEGRADED', assistantText, checks, proposedActions, trace, warnings, true, assembler);
      }
      assistantText = response.assistantText ?? assistantText;
      if (response.toolCalls.length === 0) {
        return this.result('COMPLETE', assistantText, checks, proposedActions, trace, warnings, false, assembler);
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
        const result = await this.execute(parsedCall.data.id, parsedCall.data.name, parsedCall.data.args, context, checks, proposedActions, warnings, assembler);
        toolResults.push(result);
        trace.push(ToolTraceEntrySchema.parse({ step, callId: result.callId, name: result.name, status: result.ok ? 'SUCCEEDED' : 'FAILED', ...(result.error ? { errorCode: result.error.code } : {}) }));
        if (!result.ok) {
          hadFailure = true;
          warnings.push(result.error?.message ?? '工具执行失败，未得到核实结果');
        }
      }
      if (hadFailure && !repairUsed) repairUsed = true;
    }
    warnings.push(`已达到工具编排最大步数 ${this.options.maxSteps ?? MAX_STEPS}，未继续调用模型。`);
    return this.result('MAX_STEPS', assistantText, checks, proposedActions, trace, warnings, true, assembler);
  }

  private async execute(
    callId: string,
    name: string,
    args: unknown,
    context: ToolContext,
    checks: DeterministicCheckResult[],
    proposedActions: BoundedOrchestrationResult['proposedActions'],
    warnings: string[],
    assembler: EvidenceAssembler,
  ): Promise<ToolResult> {
    if (!isKnownTool(name)) return asToolResult({ callId, name: name as never, ok: false, error: { code: 'UNKNOWN_TOOL', message: `不允许调用工具：${name}` } } as ToolResult);
    try {
      if (name === 'list_family_members') {
        const input = ListFamilyMembersInputSchema.parse(args);
        void input;
        return asToolResult({ callId, name, ok: true, output: FamilyMemberListOutputSchema.parse(context.members.filter(m => m.id === this.options.profileId).map(({ id }) => ({ id }))) });
      }
      if (name === 'get_member_cabinet') {
        const { profileId } = GetMemberCabinetInputSchema.parse(args);
        if (!context.shareCabinet || profileId !== this.options.profileId) throw new Error('未授权读取该成员药箱');
        if (!context.members.some((member) => member.id === profileId)) throw new Error('成员不存在');
        return asToolResult({ callId, name, ok: true, output: MemberCabinetOutputSchema.parse((context.cabinets[profileId] ?? []).filter(item => item.profileId === profileId && item.status !== 'STOPPED').map(({ id, ingredients, frequency }) => ({ id, ingredients, frequency }))) });
      }
      if (name === 'lookup_drug_info') {
        const { name: query } = LookupDrugInfoInputSchema.parse(args);
        const matches = context.db.findDrugsByName(query);
        return asToolResult({ callId, name, ok: true, output: DrugLookupOutputSchema.parse({ query, status: matches.length ? 'KNOWN' : 'UNKNOWN', matches }) });
      }
      if (name === 'lookup_external_evidence') {
        const { ingredient, rxcui, sources } = LookupExternalEvidenceInputSchema.parse(args);
        if (!context.evidenceAdapter) {
          return asToolResult({ callId, name, ok: false, error: { code: 'UNSUPPORTED', message: '未配置外部证据或 MCP 检索适配器' } });
        }
        if (context.authorizedExternalSources !== true) {
          return asToolResult({ callId, name, ok: false, error: { code: 'WRITE_BLOCKED', message: '未经用户授权，不得向外部分发药名查询' } });
        }
        const allowed = [...(context.confirmedCandidates?.values() ?? [])].some(med => med.ingredients.some(part =>
          part.inn === ingredient && (!rxcui || part.rxcui === rxcui)));
        if (!allowed) throw new Error('只能查询本轮用户已核对的标准成分');
        const request = SourceEvidenceRequestSchema.parse({
          ingredient,
          ...(rxcui ? { rxcui } : {}),
          ...(sources ? { sources } : {}),
          includeLactation: false,
          authorized: true,
        });
        const response = SourceEvidenceResultSchema.parse(await bounded(context.evidenceAdapter.query(request), 12_000));
        if (response.query !== ingredient) throw new Error('资料来源与查询成分不匹配');
        const evidenceIds = assembler.addMany(response.evidence);
        warnings.push(...response.warnings);
        return asToolResult({
          callId,
          name,
          ok: true,
          output: LookupExternalEvidenceOutputSchema.parse({
            query: response.query,
            evidenceIds,
            sourceStatuses: response.sourceStatuses,
            warnings: response.warnings,
          }),
        });
      }
      if (name === 'run_safety_check') {
        const { profileId, candidateId } = RunSafetyCheckInputSchema.parse(args);
        const candidate = ConfirmedMedicationSchema.parse(context.confirmedCandidates?.get(candidateId));
        if (!candidate.ingredients.length || candidate.ingredients.some(part => !part.dosePerIntake) || candidate.frequency.kind === 'UNKNOWN') throw new Error('候选资料不完整，请先核对');
        if (profileId !== this.options.profileId) throw new Error('安全检查成员与当前成员不一致');
        const cabinet = context.cabinets[profileId] ?? [];
        if (cabinet.some((item) => item.profileId !== profileId || item.id === candidateId)) throw new Error('药箱成员不一致');
        const result = analyzeCabinet(profileId, [...cabinet, { ...candidate, id: candidateId, profileId }], context.db, context.calculatedAt, context.profile);
        const analysis = mergeAnalysis(result, assembler);
        const check = { candidateId, risk: result.report.overallRisk, analysis, warnings: [...result.warnings] };
        checks.push(check);
        return asToolResult({ callId, name, ok: true, output: SafetyCheckOutputSchema.parse({ candidateId, risk: check.risk }) });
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
        if (action.type === 'export_ics_schedule') {
          warnings.push('模型不能授权日程，请在核对当前药箱后单独确认。');
          continue;
        }
        const validated = ActionProposalSchema.parse(action);
        proposedActions.push({ status: 'QUEUED_FOR_USER_CONFIRMATION', actionId: validated.actionId, action: validated });
      }
      return asToolResult({ callId, name, ok: true, output: { status: 'QUEUED_FOR_USER_CONFIRMATION', actionIds: actions.filter(action => action.type !== 'export_ics_schedule').map((action) => action.actionId) } });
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
    assembler?: EvidenceAssembler,
  ): BoundedOrchestrationResult {
    const pack = assembler?.pack();
    return BoundedOrchestrationResultSchema.parse({
      status,
      assistantText,
      deterministicCheckResults,
      ...(pack && pack.items.length > 0 ? { evidencePack: pack } : {}),
      proposedActions,
      toolTrace,
      warnings,
      degraded,
    });
  }
}

export async function runBoundedOrchestration(options: BoundedOrchestrationOptions): Promise<BoundedOrchestrationResult> {
  return new BoundedOrchestrator(options).run();
}
