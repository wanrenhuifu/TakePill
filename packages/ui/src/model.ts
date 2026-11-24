import type { ByokModelConfig } from '@pillclear/core/model';
import {
  ActionProposalBatchSchema, ExplanationSchema, FAERS_LIMITATION, MedicationImageSchema,
  type ActionProposalBatch, type AnalysisResult, type Explanation, type ExtractionDraft, type MedicationImage,
} from '@pillclear/shared';
import { z } from 'zod';
import { repository } from './storage/repository';

export type { Explanation } from '@pillclear/shared';

export interface ModelSettings extends Omit<ByokModelConfig, 'visionModel'> {
  readonly reuseMainForVision: boolean;
  readonly visionBaseURL: string;
  readonly visionApiKey: string;
  readonly visionModel: string;
  readonly mcpUrl: string;
  readonly proxyEnabled: boolean;
}

const settingsKey = 'byok';
const storedText = z.string().catch('').default('');
const storedSettingsSchema = z.object({
  baseURL: storedText, apiKey: storedText, model: storedText,
  reuseMainForVision: z.boolean().optional().catch(undefined),
  visionBaseURL: storedText, visionApiKey: storedText, visionModel: storedText, mcpUrl: storedText,
  proxyEnabled: z.boolean().optional().catch(undefined),
});

function normalizeModelSettings(value: unknown): ModelSettings {
  const parsed = storedSettingsSchema.safeParse(value);
  const settings = parsed.success ? parsed.data : storedSettingsSchema.parse({});
  // Existing installs could specify a separate vision model on the main endpoint.
  const legacyVision = settings.reuseMainForVision === undefined && settings.visionModel.trim() !== '';
  return {
    baseURL: settings.baseURL.trim(), apiKey: settings.apiKey.trim(), model: settings.model.trim(),
    reuseMainForVision: settings.reuseMainForVision ?? !legacyVision,
    visionBaseURL: (legacyVision ? settings.baseURL : settings.visionBaseURL).trim(),
    visionApiKey: (legacyVision ? settings.apiKey : settings.visionApiKey).trim(),
    visionModel: settings.visionModel.trim(), mcpUrl: settings.mcpUrl.trim(),
    proxyEnabled: settings.proxyEnabled ?? false,
  };
}

export const emptyModelSettings: ModelSettings = normalizeModelSettings(undefined);

export async function readModelSettings(): Promise<ModelSettings> {
  return normalizeModelSettings(await repository.config.read(settingsKey));
}

function directEndpoint(value: string): URL {
  const url = new URL(value);
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const appOrigin = typeof location === 'undefined' ? undefined : location.origin;
  if ((url.protocol !== 'https:' && !(isLoopback && url.protocol === 'http:')) || url.origin === appOrigin ||
      url.username || url.password || url.search || url.hash ||
      /(?:^|\/)api\/proxy(?:\/|$)/i.test(decodeURIComponent(url.pathname))) {
    throw new Error('请使用受信任的外部 HTTPS 或本机模型地址，不要使用本站或代理地址');
  }
  return url;
}

function modelSlot(baseURL: string, apiKey: string, model: string): ByokModelConfig | undefined {
  if (!baseURL || !model) return undefined;
  try {
    return { baseURL: directEndpoint(baseURL).href.replace(/\/+$/, ''), apiKey, model };
  } catch {
    return undefined;
  }
}

export async function saveModelSettings(value: ModelSettings): Promise<ModelSettings> {
  const settings = normalizeModelSettings(value);
  if ((settings.baseURL || settings.model || settings.apiKey) && !modelSlot(settings.baseURL, settings.apiKey, settings.model)) {
    throw new Error('主模型需要有效的服务地址与模型名。云端请用 HTTPS，本机可用 localhost。');
  }
  if (!settings.reuseMainForVision && (settings.visionBaseURL || settings.visionModel || settings.visionApiKey) &&
      !modelSlot(settings.visionBaseURL, settings.visionApiKey, settings.visionModel)) {
    throw new Error('独立视觉模型需要有效的服务地址与模型名，或把三项留空以使用手动输入。');
  }
  if (settings.mcpUrl) directEndpoint(settings.mcpUrl);
  await repository.config.write(settingsKey, settings);
  return settings;
}

const proxyPath = '/api/proxy';

async function createSlotAdapter(slot: ByokModelConfig, proxyEnabled: boolean) {
  const { createByokAdapter } = await import('@pillclear/core/model');
  const expected = `${slot.baseURL}/chat/completions`;
  const timeout = AbortSignal.timeout(30_000);
  const controlledFetch: typeof fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (directEndpoint(url.href).href !== expected || init?.method !== 'POST') {
      throw new Error('模型请求目标与配置不符');
    }
    timeout.throwIfAborted();
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    if (!proxyEnabled) {
      return fetch(url.href, {
        ...init,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal,
      });
    }
    const source = new Headers(init?.headers);
    const headers = new Headers();
    for (const name of ['content-type', 'authorization', 'accept']) {
      const value = source.get(name);
      if (value !== null) headers.set(name, value);
    }
    headers.set('x-pillclear-target', expected);
    return fetch(proxyPath, {
      method: 'POST',
      headers,
      body: init?.body,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal,
    });
  };
  return createByokAdapter(slot, { fetch: controlledFetch });
}

function explanationPayload({ report, evidence }: AnalysisResult) {
  const findings = report.findings.filter(({ assessment, kind }) =>
    (assessment.level === 'HIGH' || assessment.level === 'MODERATE') &&
    !['ALLERGY', 'PREGNANCY', 'BREASTFEEDING', 'DRUG_CONDITION'].includes(kind),
  ).slice(0, 12).map(({ kind, assessment }) => ({ kind, level: assessment.level, evidenceIds: assessment.evidenceIds }));
  const dailyDoses = report.dailyDoses.filter(({ status }) => status === 'ABOVE_LIMIT').slice(0, 8)
    .map(({ status, total, limit, evidenceIds }) => ({ status, total, limit, evidenceIds }));
  const used = new Set([...findings.flatMap(({ evidenceIds }) => evidenceIds), ...dailyDoses.flatMap(({ evidenceIds }) => evidenceIds)]);
  const items = evidence.items.filter(({ id, source }) => used.has(id) && source !== 'EXTERNAL_MCP')
    .slice(0, 24).map((item) => ({
      id: item.id, source: item.source,
      // Local rules can contain user-provided labels, doses, and names. Keep the numbered reference only.
      ...(item.source === 'LOCAL_RULE' ? {} : { excerpt: item.excerpt.slice(0, 800) }),
      ...(item.source === 'OPENFDA_FAERS' ? { limitation: FAERS_LIMITATION } : {}),
    }));
  const included = new Set(items.map(({ id }) => id));
  const withIncludedRefs = <T extends { evidenceIds: string[] }>(rows: T[]) => rows.map((row) => ({
    ...row, evidenceIds: row.evidenceIds.filter((id) => included.has(id)),
  })).filter(({ evidenceIds }) => evidenceIds.length > 0);
  return { report: { findings: withIncludedRefs(findings), dailyDoses: withIncludedRefs(dailyDoses) }, evidence: { items } };
}

export interface BrowserModel {
  readonly hasReasoning: boolean;
  readonly hasVision: boolean;
  extractMedication(image: MedicationImage): Promise<ExtractionDraft>;
  explain(analysis: AnalysisResult): Promise<Explanation>;
  proposeActions(text: string): Promise<ActionProposalBatch>;
}

// No request is started until a Shell action explicitly authorized by the user calls one of these methods.
export function createBrowserModel(config: ModelSettings): BrowserModel {
  const settings = normalizeModelSettings(config);
  const main = modelSlot(settings.baseURL, settings.apiKey, settings.model);
  const vision = settings.reuseMainForVision ? main : modelSlot(settings.visionBaseURL, settings.visionApiKey, settings.visionModel);
  const proxyEnabled = settings.proxyEnabled;
  return {
    hasReasoning: Boolean(main),
    hasVision: Boolean(vision),
    async extractMedication(image) {
      if (!vision) throw new Error('尚未配置视觉模型，请手动输入');
      const input = MedicationImageSchema.parse(image);
      try {
        const adapter = await createSlotAdapter(vision, proxyEnabled);
        const { draft } = await adapter.extractMedication(input.bytes, input.mediaType);
        return draft;
      } catch {
        throw new Error('视觉模型不可用。请检查视觉支持、API Key 和浏览器跨域（CORS）权限，或改用手动输入。');
      }
    },
    async proposeActions(text) {
      if (!main) throw new Error('尚未配置主模型，可使用本地演示。');
      try {
        const adapter = await createSlotAdapter(main, proxyEnabled);
        return ActionProposalBatchSchema.parse(await adapter.proposeActions(text));
      } catch {
        throw new Error('未能提取可核对的操作草稿。未修改家庭档案或药箱。');
      }
    },
    async explain(analysis) {
      if (!main) throw new Error('尚未配置主模型，仍可查看本地药库结果');
      const payload = explanationPayload(analysis);
      if (payload.evidence.items.length === 0) throw new Error('本轮没有适合发送给模型的必要证据，请查看本地结果');
      try {
        const adapter = await createSlotAdapter(main, proxyEnabled);
        const response = await adapter.explain(analysis, payload);
        const explanation = ExplanationSchema.parse(typeof response === 'string' ? JSON.parse(response) : response);
        const validIds = new Set(payload.evidence.items.map(({ id }) => id));
        if (explanation.claims.some(({ evidenceIds }) => evidenceIds.some((id) => !validIds.has(id)))) {
          throw new Error('解释引用了未发送的证据');
        }
        return payload.evidence.items.some(({ source }) => source === 'OPENFDA_FAERS') && !explanation.disclaimers.includes(FAERS_LIMITATION)
          ? { ...explanation, disclaimers: [...explanation.disclaimers, FAERS_LIMITATION] }
          : explanation;
      } catch {
        throw new Error('没有取得可核对的模型解释。请检查 API Key 和浏览器跨域（CORS）权限；本地结果仍可用。');
      }
    },
  };
}

// A protocol initialization probe, not an evidence request or a call carrying member/model data.
export async function testMcpConnection(endpoint: string): Promise<void> {
  const url = directEndpoint(endpoint.trim());
  const response = await fetch(url.href, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'PillClear', version: '1' },
    } }),
    credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok || !response.headers.get('Content-Type')?.startsWith('application/json')) {
    if (response.body) await response.body.cancel();
    throw new Error('未收到可验证的 MCP JSON 初始化响应');
  }
  const result = z.object({ jsonrpc: z.literal('2.0'), id: z.literal(1), result: z.object({ protocolVersion: z.string() }) });
  if (!result.safeParse(await response.json()).success) throw new Error('MCP 初始化响应不符合协议');
}
