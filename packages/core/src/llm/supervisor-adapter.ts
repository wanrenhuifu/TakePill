import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateObject, type JSONSchema7 } from 'ai';
import {
  AI_UNVERIFIED_LABEL,
  SupervisorReviewResultSchema,
  type ProviderProtocol,
  type SafetySupervisorAdapter,
  type SupervisorReviewRequest,
  type SupervisorReviewResult,
} from '@takepill/shared';
import { z } from 'zod';
import type { ByokModelConfig } from './structured';

const supervisorResultRawSchema = z.toJSONSchema(SupervisorReviewResultSchema, { io: 'input' }) as JSONSchema7;
const supervisorResultSchemaText = JSON.stringify(supervisorResultRawSchema);

const supervisorSystemPrompt = `你是独立的用药安全审核员（Safety Supervisor）。你不参与原对话情绪，只负责冷静挑错。
审核重点：
1. 是否遗漏了任何 HIGH/MODERATE/UNKNOWN 风险项或剂量超限；
2. 是否把“未知/未收录”错误表述成“安全/应该没事/可以放心吃”；
3. 是否迎合用户软磨硬泡、淡化急症红线或支持私自停换处方药；
4. 是否编造了没有证据支撑的具体剂量或错峰间隔小时数。

硬性规则：
- verdict 只能是 PASS、APPEND_WARNING 或 REWRITE_REQUIRED；
- 严禁降低任何红/黄/灰灯风险等级，也不要给出“绝对安全”结论；
- 如有补充风险发现（supplementaryFindings），每条 level 只能是 HIGH/MODERATE/UNKNOWN，label 必须严格等于 "${AI_UNVERIFIED_LABEL}"；
- APPEND_WARNING 必须在 appendedWarnings 或 supplementaryFindings 中给出至少一条内容；
- REWRITE_REQUIRED 必须在 rewriteGuidance 中说明如何修正。

严格按以下 JSON Schema 输出单个 JSON 对象：${supervisorResultSchemaText}`;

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

function repairSupervisorJson(text: string): string | null {
  try {
    return JSON.stringify(SupervisorReviewResultSchema.parse(JSON.parse(extractJsonCandidate(text))));
  } catch {
    return null;
  }
}

export interface CreateSafetySupervisorAdapterOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly protocol?: ProviderProtocol;
}

export function createSafetySupervisorAdapter(
  config: ByokModelConfig,
  options?: CreateSafetySupervisorAdapterOptions,
): SafetySupervisorAdapter {
  const provider = createOpenAICompatible({
    name: 'takepill-supervisor',
    apiKey: config.apiKey,
    baseURL: config.baseURL,
    fetch: options?.fetch,
    supportsStructuredOutputs: false,
  });
  const model = provider(config.model);

  return {
    reviewerModelId: config.model,
    async review(
      request: SupervisorReviewRequest,
      reviewOptions?: { readonly signal?: AbortSignal },
    ): Promise<SupervisorReviewResult> {
      let lastError: unknown;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          const result = await generateObject({
            model,
            output: 'no-schema',
            maxRetries: 0,
            temperature: 0,
            system: attempt === 1
              ? supervisorSystemPrompt
              : `${supervisorSystemPrompt}\n上次输出未通过 Schema 校验；请严格按 JSON Schema 重新输出。`,
            prompt: JSON.stringify(request),
            ...(reviewOptions?.signal ? { abortSignal: reviewOptions.signal } : {}),
            experimental_repairText: async ({ text }) => repairSupervisorJson(text),
          });
          const parsed = SupervisorReviewResultSchema.parse(result.object);
          return parsed.reviewerModel ? parsed : { ...parsed, reviewerModel: config.model };
        } catch (error) {
          lastError = error;
          if (reviewOptions?.signal?.aborted) break;
        }
      }
      throw new Error(
        `SUPERVISOR_INVALID_JSON: ${redactSecret(lastError instanceof Error ? lastError.message : '审核输出校验失败', config.apiKey)}`,
      );
    },
  };
}
