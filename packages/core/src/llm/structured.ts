import { generateObject, generateText, jsonSchema, stepCountIs, streamText, tool, zodSchema, type JSONSchema7, type LanguageModel, type ModelMessage } from 'ai';
import {
  ActionProposalBatchSchema,
  BoxExtractionDraftSchema,
  ExtractionBatchSchema,
  ExtractionDraftSchema,
  RiskLevelSchema,
  type ActionProposalBatch,
  type AnalysisResult,
  type BoxExtractionDraft,
  type ExtractionBatch,
  type ExtractionDraft,
  type PersonaMode,
  type ProviderProtocol,
  type RiskLevel,
} from '@takepill/shared';
import { z } from 'zod';
import { lookupCompoundFormulaHint } from '../engine/cn-drug-dictionary';
import { inspectPreGuardrail } from '../guardrails/pre';
import { wantsRiskCheck } from './action-proposals';

const actionProposalRawSchema = z.toJSONSchema(ActionProposalBatchSchema, { io: 'input' }) as JSONSchema7;
const extractionRawSchema = z.toJSONSchema(ExtractionDraftSchema, { io: 'input' }) as JSONSchema7;
const extractionBatchRawSchema = z.toJSONSchema(ExtractionBatchSchema, { io: 'input' }) as JSONSchema7;
const actionProposalSchemaText = JSON.stringify(actionProposalRawSchema);
const extractionSchemaText = JSON.stringify(extractionRawSchema);
const extractionBatchSchemaText = JSON.stringify(extractionBatchRawSchema);

export const UserQueryIntentSchema = z.enum(['SAFETY_CHECK', 'GENERAL_QA', 'CABINET_QUERY', 'CABINET_ACTION']);
export type UserQueryIntent = z.infer<typeof UserQueryIntentSchema>;

export const UserQueryRouteSchema = z.strictObject({
  intent: UserQueryIntentSchema,
  includeCabinet: z.boolean().default(false),
  medications: z.array(BoxExtractionDraftSchema).max(6).default([]),
  directHint: z.string().max(200).optional(),
});
export type UserQueryRoute = z.infer<typeof UserQueryRouteSchema>;
const userQueryRouteRawSchema = z.toJSONSchema(UserQueryRouteSchema, { io: 'input' }) as JSONSchema7;
const userQueryRouteSchemaText = JSON.stringify(userQueryRouteRawSchema);

export interface MedicationImageInput {
  readonly bytes: Uint8Array;
  readonly mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
}

export interface StreamExplainOptions {
  readonly personaMode?: PersonaMode;
  readonly userQuestion?: string;
  readonly payload?: unknown;
  readonly abortSignal?: AbortSignal;
}

export interface StreamChatOptions {
  readonly personaMode?: PersonaMode;
  readonly cabinetContext?: string;
  readonly abortSignal?: AbortSignal;
}

export interface QueryRouteContext {
  readonly recentMessages?: readonly { readonly role: 'user' | 'assistant'; readonly content: string }[];
  readonly cabinetSummary?: string;
}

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
支持一句话批量录入多盒药品：如果用户提到多个药品，为每个药品生成独立的 add_cabinet_item 动作（最多 12 个）。若用户明确提到有效期（如“2027年3月过期”或“2027-06-15到期”），将 expiryDate 填为 YYYY-MM-DD（仅到月份时填该月最后一天并写入 warnings 提醒核对具体日）。
只提议用户明确要求的建档/改档、药箱增删改、日历导出操作。没有明确提供的剂量、频次、健康状态、提醒日期或时间不要猜；用 Schema 允许的未知值、null 或省略，必要时在 warnings 提醒核对。只有用户明确要求无限期每天提醒时才将 days 设为 null。
现有成员只能用 scope=current，同批新建成员用 scope=created 并引用该建档动作的 actionId。同批 actionId 必须唯一，仅用于草稿内部关联；现有药箱目标只用用户提供的 name。不要生成或传播任何持久化的成员、条目或其他内部 ID；batchId 固定填 draft。
严格按以下 JSON Schema 输出单个 JSON 对象：${actionProposalSchemaText}`;
const extractionSystem = `只输出药盒或说明书的结构化识别草稿，不要判断风险；不确定字段填 null 或 UNKNOWN。严格按以下 JSON Schema 输出单个 JSON 对象：${extractionSchemaText}`;
const multiExtractionSystem = `你是中文家庭药盒与说明书结构化识别助手，只提取包装/说明书上真实可见的信息，绝不判断风险或编造剂量。
识别规则：
1. 如果多张图片是同一盒药的不同面（如正面商品名 + 背面【成份】/【用法用量】/有效期），合并为 1 条药品记录。
2. 如果多张图片拍摄了不同药品，分别输出多条记录（最多 6 条，写入 items 数组）。
3. 重点读取【成份】栏：拆分每一个活性成分，填入中文 labelName、对应英文标准 INN（WHO 通用名，如 acetylsalicylic acid、acetaminophen、ibuprofen、atorvastatin、amlodipine）及单次含量 dosePerIntake，来源标为 provenance: "PACKAGE_INSERT_PHOTO"。
4. 重点读取【用法用量】栏：填入 frequency（每天几次或按需最高次数）；如果清晰印有成人/儿童每日最大剂量，填入该成分的 labelMaxDailyDose（provenance 同样填 "PACKAGE_INSERT_PHOTO"，populationScope 按说明书填 ADULT/PEDIATRIC/GENERAL/UNKNOWN，并保留简短原文 excerpt）。
5. 重点读取有效期（EXP / 有效期至），转换为 YYYY-MM-DD 填入 expiryDate（仅年月时可填当月最后一天并在 notes 提醒核对）。
6. 任何模糊、反光、被遮挡或未印出的字段坚决填 null 或 UNKNOWN，不要猜。
严格按以下 JSON Schema 输出单个 JSON 对象：${extractionBatchSchemaText}`;
const queryRouteSystem = `你是 TakePill 家庭用药安全台的意图解析器，只输出单个 JSON 对象，不要回答医疗结论或自行判定安全/冲突。
intent 分类规则：
- SAFETY_CHECK：用户想排查两种/多种药能否一起吃、某药与在服药/保健品是否冲突、是否重复成分/日剂量超量、或换药对比。提取用户提到的所有药品填入 medications（1..6 个，每项尽力填入商品名/中文通用名/标准英文 INN，若用户说了剂量频次则填入，没说就填 null / UNKNOWN，来源标 "MODEL_MEMORY"）；若提到“和我现在吃的/药箱里的药”则 includeCabinet=true。
- CABINET_QUERY：用户想查询自己家庭药箱里的信息（如“我有哪些退烧药”“有没有快过期的药”“我每天早上吃什么”）。
- CABINET_ACTION：用户明确要求录入/修改/删除/建档/排日程/导出日历（如“帮我把布洛芬加进药箱，2027-03-01到期”）。
- GENERAL_QA：纯用药常识或一般健康问答（如“阿莫西林饭前还是饭后吃”“漏服一次怎么办”“发烧多少度要去医院”“隔开两小时吃行吗”）。
注意：不要把不确定成分编造为确定剂量；复方药不确切时可留空 ingredients 数组（客户端会自动叠加复方预警）。
严格按以下 JSON Schema 输出单个 JSON 对象：${userQueryRouteSchemaText}`;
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
  extractMedications?(images: readonly MedicationImageInput[], userHint?: string): Promise<{ batch: ExtractionBatch; attempts: number }>;
  parseUserMedicationQuery?(input: string, context?: QueryRouteContext): Promise<UserQueryRoute>;
  streamExplain?(analysis: AnalysisResult, options?: StreamExplainOptions): AsyncIterable<string>;
  streamChatReply?(messages: readonly { role: 'user' | 'assistant'; content: string }[], options?: StreamChatOptions): AsyncIterable<string>;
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

  public async extractMedications(images: readonly MedicationImageInput[], userHint?: string): Promise<{ batch: ExtractionBatch; attempts: number }> {
    if (!this.visionModel) throw new Error('VISION_UNAVAILABLE');
    if (images.length === 0 || images.length > 4) throw new Error('INVALID_IMAGE_COUNT');
    let lastError: unknown;
    const hintText = userHint?.trim() ? `\n用户补充说明：${userHint.trim().slice(0, 300)}` : '';
    const promptText = `共 ${images.length} 张药盒或说明书图片，请按规则合并同一盒或拆分多盒，输出完整结构化 JSON。${hintText}`;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const batch = await this.runStructured(this.visionModel, ExtractionBatchSchema, extractionBatchRawSchema, {
          system: attempt === 1 ? multiExtractionSystem : `${multiExtractionSystem}\n上次输出未通过校验；请严格按 JSON Schema 输出。`,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: promptText },
              ...images.map((img) => ({ type: 'image' as const, image: img.bytes, mediaType: img.mediaType })),
            ],
          }],
        });
        return { batch, attempts: attempt };
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error(`VLM_INVALID_JSON: ${redactSecret(lastError instanceof Error ? lastError.message : '结构化输出失败', this.config.apiKey)}`);
  }

  public async parseUserMedicationQuery(input: string, context?: QueryRouteContext): Promise<UserQueryRoute> {
    if (inspectPreGuardrail('query-route', 'current', input).status === 'BLOCKED') {
      return { intent: 'SAFETY_CHECK', includeCabinet: false, medications: [] };
    }
    const recent = (context?.recentMessages ?? []).slice(-6).map((m) => ({
      role: m.role,
      content: m.content.slice(0, 300),
    }));
    const payload = {
      currentInput: input.slice(0, 800),
      ...(recent.length ? { recentMessages: recent } : {}),
      ...(context?.cabinetSummary ? { cabinetSummary: context.cabinetSummary.slice(0, 600) } : {}),
    };
    const route = await this.runStructured(this.reasoningModel, UserQueryRouteSchema, userQueryRouteRawSchema, {
      system: queryRouteSystem,
      prompt: JSON.stringify(payload),
      temperature: 0,
    });
    // Deterministic enrichment: attach unverified hidden-Western-ingredient hints for famous CN compound cold drugs
    const enrichedMeds = route.medications.map((med) => {
      if (med.ingredients.length > 0) return med;
      const hint = lookupCompoundFormulaHint(med.productName ?? med.chineseGenericName ?? '');
      if (!hint) return med;
      return {
        ...med,
        category: med.category === 'UNKNOWN' ? 'MEDICATION' as const : med.category,
        ingredients: hint.typicalIngredients.map((part) => ({
          labelName: part.labelName,
          inn: part.inn,
          rxcui: null,
          dosePerIntake: null,
          provenance: 'MODEL_MEMORY' as const,
        })),
        contraindicationExcerpts: [...med.contraindicationExcerpts, hint.warning],
      };
    });
    return { ...route, medications: enrichedMeds };
  }

  public async *streamExplain(analysis: AnalysisResult, options?: StreamExplainOptions): AsyncIterable<string> {
    const persona = options?.personaMode === 'clinical'
      ? '请用冷静、克制、专业且易懂的医疗核对口吻回答，不带角色腔调。'
      : '请用「恢复子」的自然、温和、平等大白话口吻回答，结论先行，不要堆无意义寒暄或 Emoji。';
    const system = `你是家庭用药安全助手。${persona}
铁律（绝不可违反）：
1. 只能依据下面提供的「本地确定性检查结果」与 [E#] 证据编号解读，**严禁**降低任何高风险（HIGH）、中风险（MODERATE）或未知（UNKNOWN）等级，**严禁**把查不到或 UNKNOWN 说成“安全 / 可以放心一起吃”。
2. 回答结构：先用 1～2 句给出核心结论与风险等级；再分要点解释关键冲突、重复成分或日剂量，并在每个结论后保留对应 [E#] 编号；最后说明还缺哪些关键信息及下一步建议。
3. 若报告中存在未收录成分（如纯中成药、冷门草药）导致 UNKNOWN，可在文末单独加一段以「【AI 补充提示（未经本地药库核实）】」开头的温和提醒，补充常见关注点但明确声明未经药库核实。
4. 绝不给出处方调整、停换药或诊断结论。`;
    const body = {
      ...(options?.userQuestion ? { userQuestion: options.userQuestion.slice(0, 400) } : {}),
      deterministicResult: options?.payload ?? analysis,
    };
    const result = streamText({
      model: this.reasoningModel,
      system,
      prompt: JSON.stringify(body),
      maxRetries: 0,
      ...(options?.abortSignal ? { abortSignal: options.abortSignal } : {}),
    });
    for await (const delta of result.textStream) {
      if (delta) yield delta;
    }
  }

  public async *streamChatReply(
    messages: readonly { role: 'user' | 'assistant'; content: string }[],
    options?: StreamChatOptions,
  ): AsyncIterable<string> {
    const persona = options?.personaMode === 'clinical'
      ? '请用冷静、克制、条理清晰的语言回答。'
      : '请用「恢复子」的自然、温和、平等大白话口吻回答，结论先行，简洁连贯，不要堆无意义寒暄或 Emoji。';
    const system = `你是 TakePill 本地家庭用药助手。${persona}
职责与红线：
1. 可以回答一般用药常识（如饭前/饭后、漏服原则、保存方式）、解释用户当前药箱清单（仅基于下方提供的脱敏药箱摘要）、以及承接上一轮对话做温和科普。
2. 当用户追问「这两种药能不能一起吃 / 换成某药行吗 / 剂量超没超」而没有对应本地确定性检查结果时，不要凭记忆给出“安全 / 可以放心同服”的结论，提醒用户发药名或拍药盒让我走本地药库精确核查。
3. 绝不诊断疾病、不开处方、不建议擅自停换处方药；出现急症信号提示立即就医或拨打 120。
${options?.cabinetContext ? `\n当前成员在服药箱摘要（仅供参考，含有效期）：\n${options.cabinetContext}` : ''}`;
    const result = streamText({
      model: this.reasoningModel,
      system,
      messages: messages.slice(-10).map((m) => ({ role: m.role, content: m.content.slice(0, 1200) })),
      maxRetries: 0,
      ...(options?.abortSignal ? { abortSignal: options.abortSignal } : {}),
    });
    for await (const delta of result.textStream) {
      if (delta) yield delta;
    }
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
