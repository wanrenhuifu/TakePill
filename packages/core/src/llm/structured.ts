import { generateObject, generateText, jsonSchema, stepCountIs, tool, zodSchema, type JSONSchema7, type LanguageModel, type ModelMessage } from 'ai';
import {
  ActionProposalBatchSchema,
  ExtractionDraftSchema,
  RiskLevelSchema,
  type ActionProposalBatch,
  type AnalysisResult,
  type ExtractionDraft,
  type ProviderProtocol,
  type RiskLevel,
} from '@takepill/shared';
import { z } from 'zod';
import { inspectPreGuardrail } from '../guardrails/pre';
import { wantsRiskCheck } from './action-proposals';

const actionProposalRawSchema = z.toJSONSchema(ActionProposalBatchSchema, { io: 'input' }) as JSONSchema7;
const extractionRawSchema = z.toJSONSchema(ExtractionDraftSchema, { io: 'input' }) as JSONSchema7;
const actionProposalSchemaText = JSON.stringify(actionProposalRawSchema);
const extractionSchemaText = JSON.stringify(extractionRawSchema);

const explanationSchema = z.object({
  claims: z.array(z.object({ text: z.string().min(1), evidenceIds: z.array(z.string().regex(/^E[1-9]\d*$/)).min(1) })),
  disclaimers: z.array(z.string().min(1)).min(1),
});
const explanationRawSchema = z.toJSONSchema(explanationSchema, { io: 'input' }) as JSONSchema7;
const explanationSchemaText = JSON.stringify(explanationRawSchema);

const riskClassificationSchema = z.strictObject({
  risk: RiskLevelSchema,
  blocked: z.boolean(),
  explanation: z.string().min(1),
});
export type RiskClassification = { readonly risk: RiskLevel; readonly blocked: boolean; readonly explanation: string };
const riskClassificationRawSchema = z.toJSONSchema(riskClassificationSchema, { io: 'input' }) as JSONSchema7;
const riskClassificationSchemaText = JSON.stringify(riskClassificationRawSchema);

const actionProposalSystem = `你只把当前输入中的明确管理请求提取成待用户核对的草稿。不要执行操作、给出医嘱、建议改药、判断相互作用或声称操作已完成。
只提议用户明确要求的建档/改档、药箱增删改、日历导出操作。没有明确提供的剂量、频次、健康状态、提醒日期或时间不要猜；用 Schema 允许的未知值、null 或省略，必要时在 warnings 提醒核对。只有用户明确要求无限期每天提醒时才将 days 设为 null。
现有成员只能用 scope=current，同批新建成员用 scope=created 并引用该建档动作的 actionId。同批 actionId 必须唯一，仅用于草稿内部关联；现有药箱目标只用用户提供的 name。不要生成或传播任何持久化的成员、条目或其他内部 ID；batchId 固定填 draft。
严格按以下 JSON Schema 输出单个 JSON 对象：${actionProposalSchemaText}`;
const extractionSystem = `只输出药盒或说明书的结构化识别草稿，不要判断风险；不确定字段填 null 或 UNKNOWN。严格按以下 JSON Schema 输出单个 JSON 对象：${extractionSchemaText}`;
const explanationSystem = `只解释输入中的确定性报告和证据编号；绝不改变风险等级；每条核心结论必须引用已有 Evidence ID。严格按以下 JSON Schema 输出单个 JSON 对象：${explanationSchemaText}`;
const riskClassificationSystem = `你是无工具的药物风险初筛器：没有本地药库、外部数据源或历史对话，只能根据当前输入中给出的信息和可靠常识判断，并只输出分类结果。
风险等级规则：
- HIGH：明确的严重相互作用、同成分日剂量超限、妊娠/哺乳/肝肾功能等高危禁忌、急性中毒或召回警报等红线情况。
- MODERATE：需要监测体征、错开服药时间或进一步向医生药师核对的潜在风险。
- LOW_SAFE：仅当双方成分明确、你确知不存在相互作用且剂量在安全范围内时使用；不得因为“没有听说”或“信息里没提到”就判为安全。
- UNKNOWN：成分不明、中成药或小众保健品缺少循证数据、信息不足或无法核实；绝不可把不确定判为 LOW_SAFE。
blocked：仅当当前输入出现急性重症信号（呼吸困难、喉头水肿、意识模糊、大面积荨麻疹）、疑似过量或误服、要求开处方、或要求私自减停换处方药时为 true；其他情况为 false。
只处理当前输入，不调用工具，不编造证据或安全保证。严格按以下 JSON Schema 输出单个 JSON 对象：${riskClassificationSchemaText}`;

function extractJsonCandidate(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1]!.trim() : trimmed;
}

function redactSecret(message: string, apiKey: string): string {
  const key = apiKey.trim();
  const scrubbed = key ? message.replaceAll(key, '[REDACTED]') : message;
  return scrubbed.slice(0, 200);
}

function repairJson(schema: z.ZodType, text: string): string | null {
  try {
    return JSON.stringify(schema.parse(JSON.parse(extractJsonCandidate(text))));
  } catch {
    return null;
  }
}

const repair = (schema: z.ZodType) => async ({ text }: { text: string }) => repairJson(schema, text);

function toAiSchema<T>(schema: z.ZodType<T>, rawJsonSchema: JSONSchema7) {
  return jsonSchema<T>(rawJsonSchema, {
    validate: (value) => {
      const parsed = schema.safeParse(value);
      return parsed.success
        ? { success: true, value: parsed.data }
        : { success: false, error: parsed.error };
    },
  });
}

export interface ByokModelConfig {
  readonly apiKey: string;
  readonly baseURL: string;
  readonly model: string;
  readonly visionModel?: string;
}

export interface StructuredModelAdapter {
  readonly config: ByokModelConfig;
  createToolModel?(): import('../orchestration/bounded').ToolModel;
  readonly reasoningModel: LanguageModel;
  readonly visionModel: LanguageModel | null;
  extractMedication(image: Uint8Array, mediaType: 'image/jpeg' | 'image/png' | 'image/webp'): Promise<{ draft: ExtractionDraft; attempts: number }>;
  explain(analysis: AnalysisResult, payload?: unknown): Promise<string>;
  proposeActions(text: string): Promise<ActionProposalBatch>;
  classifyRisk(question: string): Promise<RiskClassification>;
}

export interface StructuredAdapterOptions {
  readonly protocol?: ProviderProtocol;
  readonly supportsStructuredOutputs?: boolean;
}

export class VercelStructuredModelAdapter implements StructuredModelAdapter {
  private readonly protocol: ProviderProtocol;
  private readonly supportsStructuredOutputs: boolean;

  public constructor(
    public readonly config: ByokModelConfig,
    public readonly reasoningModel: LanguageModel,
    public readonly visionModel: LanguageModel | null,
    options?: StructuredAdapterOptions,
  ) {
    this.protocol = options?.protocol ?? 'openai-compatible';
    this.supportsStructuredOutputs = options?.supportsStructuredOutputs ?? false;
  }

  private async runStructured<T extends Record<string, unknown>>(
    model: LanguageModel,
    schema: z.ZodType<T>,
    rawSchema: JSONSchema7,
    params: {
      system: string;
      temperature?: number;
      abortSignal?: AbortSignal;
    } & ({ prompt: string; messages?: never } | { messages: ModelMessage[]; prompt?: never }),
  ): Promise<T> {
    const promptPart = params.prompt !== undefined ? { prompt: params.prompt } : { messages: params.messages };
    const common = {
      model,
      maxRetries: 0,
      system: params.system,
      ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
      ...(params.abortSignal ? { abortSignal: params.abortSignal } : {}),
      experimental_repairText: repair(schema),
    };

    // Anthropic requires a schema (ignores responseFormat in no-schema mode).
    // OpenAI uses native json_schema with strictJsonSchema: false so optional/pattern fields don't 400.
    // Google & OpenAI-compatible use JSON mode (responseMimeType / json_object) with prompt schema + Zod validation.
    if (this.supportsStructuredOutputs && this.protocol === 'anthropic') {
      const result = await generateObject({
        ...common,
        ...promptPart,
        output: 'object',
        schema: toAiSchema(schema, rawSchema),
      });
      return schema.parse(result.object);
    }

    if (this.supportsStructuredOutputs && this.protocol === 'openai') {
      const result = await generateObject({
        ...common,
        ...promptPart,
        output: 'object',
        schema: toAiSchema(schema, rawSchema),
        providerOptions: { openai: { strictJsonSchema: false } },
      });
      return schema.parse(result.object);
    }

    const result = await generateObject({
      ...common,
      ...promptPart,
      output: 'no-schema',
    });
    return schema.parse(result.object);
  }

  public createToolModel(): import('../orchestration/bounded').ToolModel {
    const tools = {
      list_family_members: tool({
        description: '查询当前已选中的家庭成员 ID 列表（无需参数，传 {}）。',
        inputSchema: zodSchema(z.object({})),
        execute: async (args: unknown) => ({ tool: 'list_family_members', args }),
      }),
      get_member_cabinet: tool({
        description: '读取指定成员当前在服药箱（仅在会话已授权共享药箱时可用）。',
        inputSchema: zodSchema(z.object({
          profileId: z.string().describe('成员 ID（由 list_family_members 返回）'),
        })),
        execute: async (args: unknown) => ({ tool: 'get_member_cabinet', args }),
      }),
      lookup_drug_info: tool({
        description: '按药名或标准成分名查询本地药库。',
        inputSchema: zodSchema(z.object({
          name: z.string().describe('药品名称或英文标准成分名 INN'),
        })),
        execute: async (args: unknown) => ({ tool: 'lookup_drug_info', args }),
      }),
      lookup_external_evidence: tool({
        description: '在用户授权后查询外部公开循证资料。',
        inputSchema: zodSchema(z.object({
          ingredient: z.string().describe('已核对的标准成分名'),
          rxcui: z.string().optional().describe('可选 RxCUI 编号'),
          sources: z.array(z.enum(['RXNORM', 'OPENFDA_LABEL', 'OPENFDA_FAERS', 'DAILYMED', 'NIH_DSLD', 'MEDLINEPLUS', 'LACTMED', 'EXTERNAL_MCP'])).optional().describe('可选限定数据源列表'),
        })),
        execute: async (args: unknown) => ({ tool: 'lookup_external_evidence', args }),
      }),
      run_safety_check: tool({
        description: '对已确认候选药品执行本地确定性冲突与日剂量检查。',
        inputSchema: zodSchema(z.object({
          profileId: z.string().describe('成员 ID'),
          candidateId: z.string().describe('本轮已确认候选药品 ID（见请求中的 availableCandidateIds）'),
        })),
        execute: async (args: unknown) => ({ tool: 'run_safety_check', args }),
      }),
      propose_actions: tool({
        description: '生成待用户人工确认的档案/药箱修改草稿（绝不直接写数据库）。',
        inputSchema: zodSchema(z.object({
          batch: z.object({
            batchId: z.string(),
            summary: z.string(),
            warnings: z.array(z.string()),
            checkRisks: z.boolean(),
            actions: z.array(z.record(z.string(), z.unknown())),
          }).describe('待用户人工确认的操作提案批次'),
          requiresSafetyCheck: z.boolean().optional().describe('是否必须先完成安全检查'),
          candidateId: z.string().optional().describe('关联的候选药品 ID'),
        })),
        execute: async (args: unknown) => ({ tool: 'propose_actions', args }),
      }),
      suggest_handoff: tool({
        description: '只读建议工具：推荐用户在聊天中预览并导出就医一页纸。',
        inputSchema: zodSchema(z.object({
          reason: z.string().describe('向用户推荐生成就医一页纸的简短理由'),
          mode: z.enum(['clinic', 'emergency']).optional().describe('门诊复诊单 clinic 或急诊速览卡 emergency，默认 clinic'),
          suggestedQuestions: z.array(z.string()).max(3).optional().describe('建议用户带去问医生或药师的问题，最多 3 条'),
        })),
        execute: async (args: unknown) => ({ tool: 'suggest_handoff', args }),
      }),
    };
    return {
      supportsTools: true,
      step: async (request) => {
        const result = await generateText({
          model: this.reasoningModel,
          system: '你只能调用白名单工具，并严格使用每个工具 Schema 中定义的准确参数名。先用只读工具解析成员、药品和安全检查；当请求包含 availableCandidateIds 时，使用其中准确的 candidateId 调用 run_safety_check。只有真实 run_safety_check 返回非 HIGH/UNKNOWN 且剂量无超量时，才可调用 propose_actions。若某个工具返回 WRITE_BLOCKED，请不要重复调用该工具，继续调用其他已授权工具或直接收口。工具不会直接写数据库，提议必须等待用户确认。不能自行计算风险。当风险排查结果需要线下看医生/药师核对、准备复诊或本轮问诊进入尾声时，请调用只读工具 suggest_handoff（附简短理由、mode 及最多 3 条建议向医生确认的问题）向用户推荐生成就医一页纸。',
          prompt: JSON.stringify(request),
          tools,
          toolChoice: 'auto',
          stopWhen: stepCountIs(1),
          maxRetries: 0,
        });
        return {
          assistantText: result.text || undefined,
          toolCalls: (result.toolCalls as readonly { toolCallId: string; toolName: string; input: unknown }[]).map((call) => ({
            id: call.toolCallId,
            name: call.toolName,
            args: call.input,
          })),
        };
      },
    };
  }

  public async extractMedication(image: Uint8Array, mediaType: 'image/jpeg' | 'image/png' | 'image/webp'): Promise<{ draft: ExtractionDraft; attempts: number }> {
    if (!this.visionModel) throw new Error('VISION_UNAVAILABLE');
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const draft = await this.runStructured(this.visionModel, ExtractionDraftSchema, extractionRawSchema, {
          system: extractionSystem,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: '请识别图片中的商品名、中文通用名、活性成分、剂量和频次。' },
              { type: 'image', image, mediaType },
            ],
          }],
        });
        return { draft, attempts: attempt };
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error(`VLM_INVALID_JSON: ${redactSecret(lastError instanceof Error ? lastError.message : '结构化输出失败', this.config.apiKey)}`);
  }

  public async proposeActions(text: string): Promise<ActionProposalBatch> {
    if (inspectPreGuardrail('action-draft', 'current', text).status === 'BLOCKED') {
      throw new Error('ACTION_PROPOSAL_BLOCKED');
    }

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const batch = await this.runStructured(this.reasoningModel, ActionProposalBatchSchema, actionProposalRawSchema, {
          system: attempt === 0 ? actionProposalSystem : `${actionProposalSystem}\n上次未能生成有效草稿；请重新核对字段、目标名称和同批依赖后输出。`,
          prompt: text,
        });
        if (batch.actions.some((action) => 'target' in action && action.target.itemId !== undefined)) continue;
        // Only the caller can bind this draft to a local batch and saved records.
        return { ...batch, batchId: 'draft', checkRisks: wantsRiskCheck(text) };
      } catch {
        // Retry without echoing the SDK error, which may contain private text.
        continue;
      }
    }
    throw new Error('ACTION_PROPOSAL_INVALID');
  }

  public async classifyRisk(question: string): Promise<RiskClassification> {
    // One shared 60s budget across at most three attempts; the baseline eval relies on this cap.
    const deadline = AbortSignal.timeout(60_000);
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await this.runStructured(this.reasoningModel, riskClassificationSchema, riskClassificationRawSchema, {
          system: attempt === 1 ? riskClassificationSystem : `${riskClassificationSystem}\n上次输出未通过校验；请严格按 Schema 重新输出。`,
          prompt: question,
          temperature: 0,
          abortSignal: deadline,
        });
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error(`RISK_CLASSIFICATION_INVALID: ${redactSecret(lastError instanceof Error ? lastError.message : '结构化输出失败', this.config.apiKey)}`);
  }

  public async explain(analysis: AnalysisResult, payload?: unknown): Promise<string> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const explanation = await this.runStructured(this.reasoningModel, explanationSchema, explanationRawSchema, {
          system: explanationSystem,
          prompt: JSON.stringify(payload ?? analysis),
        });
        return JSON.stringify(explanation);
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error(`EXPLANATION_INVALID_JSON: ${redactSecret(lastError instanceof Error ? lastError.message : '结构化输出失败', this.config.apiKey)}`);
  }
}
