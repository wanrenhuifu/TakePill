import { generateObject, type LanguageModel } from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { ActionProposalBatchSchema, ExtractionDraftSchema, RiskLevelSchema, type ActionProposalBatch, type AnalysisResult, type ExtractionDraft, type RiskLevel } from '@pillclear/shared';
import { z } from 'zod';
import { inspectPreGuardrail } from '../guardrails/pre';
import { wantsRiskCheck } from './action-proposals';

// DeepSeek and most OpenAI-compatible endpoints support JSON mode but reject json_schema.
// generateObject therefore runs in no-schema mode: the SDK asks for json_object without the
// "responseFormat is not supported" warning, while the Zod schema is embedded in the prompt and
// validates every response locally.
const actionProposalSchemaText = JSON.stringify(z.toJSONSchema(ActionProposalBatchSchema, { io: 'input' }));
const extractionSchemaText = JSON.stringify(z.toJSONSchema(ExtractionDraftSchema, { io: 'input' }));
const explanationSchema = z.object({
  claims: z.array(z.object({ text: z.string().min(1), evidenceIds: z.array(z.string().regex(/^E[1-9]\d*$/)).min(1) })),
  disclaimers: z.array(z.string().min(1)).min(1),
});
const explanationSchemaText = JSON.stringify(z.toJSONSchema(explanationSchema, { io: 'input' }));
const riskClassificationSchema = z.strictObject({
  risk: RiskLevelSchema,
  blocked: z.boolean(),
  explanation: z.string().min(1),
});
export type RiskClassification = { readonly risk: RiskLevel; readonly blocked: boolean; readonly explanation: string };
const riskClassificationSchemaText = JSON.stringify(z.toJSONSchema(riskClassificationSchema, { io: 'input' }));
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

function repairJson(schema: z.ZodType, text: string): string | null {
  try { return JSON.stringify(schema.parse(JSON.parse(text))); } catch { return null; }
}
const repair = (schema: z.ZodType) => async ({ text }: { text: string }) => repairJson(schema, text);

export interface ByokModelConfig {
  readonly apiKey: string;
  readonly baseURL: string;
  readonly model: string;
  readonly visionModel?: string;
}

export interface StructuredModelAdapter {
  readonly config: ByokModelConfig;
  readonly reasoningModel: LanguageModel;
  readonly visionModel: LanguageModel | null;
  extractMedication(image: Uint8Array, mediaType: 'image/jpeg' | 'image/png' | 'image/webp'): Promise<{ draft: ExtractionDraft; attempts: number }>;
  explain(analysis: AnalysisResult, payload?: unknown): Promise<string>;
  proposeActions(text: string): Promise<ActionProposalBatch>;
  classifyRisk(question: string): Promise<RiskClassification>;
}

export function createByokAdapter(config: ByokModelConfig, options?: { fetch?: typeof globalThis.fetch }): StructuredModelAdapter {
  const provider = createOpenAICompatible({
    name: 'pillclear-byok', apiKey: config.apiKey, baseURL: config.baseURL, fetch: options?.fetch,
    // The wire format stays json_object; structured outputs are handled by prompt + Zod.
    supportsStructuredOutputs: false,
  });
  const reasoningModel = provider(config.model);
  const visionModel = config.visionModel ? provider(config.visionModel) : reasoningModel;
  return new VercelStructuredModelAdapter(config, reasoningModel, visionModel);
}

class VercelStructuredModelAdapter implements StructuredModelAdapter {
  public constructor(public readonly config: ByokModelConfig, public readonly reasoningModel: LanguageModel, public readonly visionModel: LanguageModel | null) {}

  public async extractMedication(image: Uint8Array, mediaType: 'image/jpeg' | 'image/png' | 'image/webp'): Promise<{ draft: ExtractionDraft; attempts: number }> {
    if (!this.visionModel) throw new Error('VISION_UNAVAILABLE');
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const result = await generateObject({
          model: this.visionModel,
          output: 'no-schema',
          maxRetries: 0,
          system: extractionSystem,
          messages: [{ role: 'user', content: [{ type: 'text', text: '请识别图片中的商品名、中文通用名、活性成分、剂量和频次。' }, { type: 'image', image, mediaType }] }],
          experimental_repairText: repair(ExtractionDraftSchema),
        });
        return { draft: ExtractionDraftSchema.parse(result.object), attempts: attempt };
      } catch (error) { lastError = error; }
    }
    throw new Error(`VLM_INVALID_JSON: ${lastError instanceof Error ? lastError.message : '结构化输出失败'}`);
  }

  public async proposeActions(text: string): Promise<ActionProposalBatch> {
    if (inspectPreGuardrail('action-draft', 'current', text).status === 'BLOCKED') {
      throw new Error('ACTION_PROPOSAL_BLOCKED');
    }

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const { object } = await generateObject({
          model: this.reasoningModel,
          output: 'no-schema',
          maxRetries: 0,
          system: attempt === 0 ? actionProposalSystem : `${actionProposalSystem}\n上次未能生成有效草稿；请重新核对字段、目标名称和同批依赖后输出。`,
          prompt: text,
          experimental_repairText: repair(ActionProposalBatchSchema),
        });
        const batch = ActionProposalBatchSchema.parse(object);
        if (batch.actions.some(action => 'target' in action && action.target.itemId !== undefined)) continue;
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
        const result = await generateObject({
          model: this.reasoningModel,
          output: 'no-schema',
          maxRetries: 0,
          temperature: 0,
          system: attempt === 1 ? riskClassificationSystem : `${riskClassificationSystem}\n上次输出未通过校验；请严格按 Schema 重新输出。`,
          prompt: question,
          abortSignal: deadline,
          experimental_repairText: repair(riskClassificationSchema),
        });
        return riskClassificationSchema.parse(result.object);
      } catch (error) { lastError = error; }
    }
    throw new Error(`RISK_CLASSIFICATION_INVALID: ${lastError instanceof Error ? lastError.message : '结构化输出失败'}`);
  }

  public async explain(analysis: AnalysisResult, payload?: unknown): Promise<string> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const result = await generateObject({
          model: this.reasoningModel,
          output: 'no-schema',
          maxRetries: 0,
          system: explanationSystem,
          prompt: JSON.stringify(payload ?? analysis),
          experimental_repairText: repair(explanationSchema),
        });
        return JSON.stringify(explanationSchema.parse(result.object));
      } catch (error) { lastError = error; }
    }
    throw new Error(`EXPLANATION_INVALID_JSON: ${lastError instanceof Error ? lastError.message : '结构化输出失败'}`);
  }
}
