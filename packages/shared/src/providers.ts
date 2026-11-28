import { z } from 'zod';
import { NonBlankTextSchema } from './identity';

export const ProviderIdSchema = z.enum([
  'openai',
  'anthropic',
  'google',
  'deepseek',
  'qwen',
  'zhipu',
  'moonshot',
  'siliconflow',
  'ollama',
  'lmstudio',
  'custom',
]);
export type ProviderId = z.infer<typeof ProviderIdSchema>;

export const ProviderProtocolSchema = z.enum([
  'openai-compatible',
  'openai',
  'anthropic',
  'google',
]);
export type ProviderProtocol = z.infer<typeof ProviderProtocolSchema>;

export const OFFICIAL_PROXY_HOSTS = [
  'api.openai.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
  'api.deepseek.com',
  'dashscope.aliyuncs.com',
  'open.bigmodel.cn',
  'api.moonshot.cn',
  'api.siliconflow.cn',
] as const;

const officialProxyHostSet = new Set<string>(OFFICIAL_PROXY_HOSTS);

export function normalizeHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
}

export function isOfficialProxyHost(hostname: string): boolean {
  return officialProxyHostSet.has(normalizeHostname(hostname));
}

function isKeyQueryParam(name: string): boolean {
  return /^(?:key|api[_-]?key|apikey|access[_-]?token|token)$/i.test(name.trim());
}

/**
 * True when this base URL may be forwarded through the stateless official proxy.
 * Local, custom, non-HTTPS, port-bearing, credential-bearing and key-in-query
 * addresses are always rejected so they fall back to a direct connection.
 */
export function isProxyEligibleUrl(rawUrl: string, allowProxy: boolean): boolean {
  if (!allowProxy) return false;
  const url = URL.parse(rawUrl.trim());
  if (!url) return false;
  if (url.protocol !== 'https:') return false;
  if (url.port !== '') return false;
  if (url.username || url.password || url.hash) return false;
  if ([...url.searchParams.keys()].some(isKeyQueryParam)) return false;
  return isOfficialProxyHost(url.hostname);
}

export interface ProviderPreset {
  readonly id: ProviderId;
  readonly label: string;
  readonly protocol: ProviderProtocol;
  readonly defaultBaseUrl: string;
  /** Prefilled only where a stable default is useful; empty means the user types the model. */
  readonly defaultTextModel: string;
  readonly supportsStructuredOutputs: boolean;
  readonly allowProxy: boolean;
  readonly suggestProxy: boolean;
}

export const ProviderPresetSchema = z.strictObject({
  id: ProviderIdSchema,
  label: NonBlankTextSchema,
  protocol: ProviderProtocolSchema,
  defaultBaseUrl: z.string().trim(),
  defaultTextModel: z.string().trim(),
  supportsStructuredOutputs: z.boolean(),
  allowProxy: z.boolean(),
  suggestProxy: z.boolean(),
}).superRefine((preset, ctx) => {
  if (preset.id !== 'custom') {
    if (!preset.defaultBaseUrl) {
      ctx.addIssue({ code: 'custom', path: ['defaultBaseUrl'], message: '官方或本机预设必须提供默认服务地址' });
    } else {
      const parsed = URL.parse(preset.defaultBaseUrl);
      if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
        ctx.addIssue({ code: 'custom', path: ['defaultBaseUrl'], message: '默认服务地址必须是有效的 HTTP(S) URL' });
      }
    }
  }
  if (preset.id === 'ollama' || preset.id === 'lmstudio' || preset.id === 'custom') {
    if (preset.allowProxy) {
      ctx.addIssue({ code: 'custom', path: ['allowProxy'], message: `${preset.id} 的 allowProxy 必须为 false` });
    }
    if (preset.suggestProxy) {
      ctx.addIssue({ code: 'custom', path: ['suggestProxy'], message: `${preset.id} 的 suggestProxy 必须为 false` });
    }
  }
});

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI (官方)',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultTextModel: '',
    supportsStructuredOutputs: true,
    allowProxy: true,
    suggestProxy: true,
  },
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    protocol: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultTextModel: '',
    supportsStructuredOutputs: true,
    allowProxy: true,
    suggestProxy: false,
  },
  {
    id: 'google',
    label: 'Google (Gemini)',
    protocol: 'google',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultTextModel: '',
    supportsStructuredOutputs: true,
    allowProxy: true,
    suggestProxy: false,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek (深度求索)',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultTextModel: 'deepseek-flash',
    supportsStructuredOutputs: false,
    allowProxy: true,
    suggestProxy: true,
  },
  {
    id: 'qwen',
    label: '通义千问 (DashScope 兼容模式)',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultTextModel: '',
    supportsStructuredOutputs: false,
    allowProxy: true,
    suggestProxy: true,
  },
  {
    id: 'zhipu',
    label: '智谱 GLM (BigModel)',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultTextModel: '',
    supportsStructuredOutputs: false,
    allowProxy: true,
    suggestProxy: true,
  },
  {
    id: 'moonshot',
    label: 'Kimi (Moonshot)',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    defaultTextModel: '',
    supportsStructuredOutputs: false,
    allowProxy: true,
    suggestProxy: true,
  },
  {
    id: 'siliconflow',
    label: '硅基流动 (SiliconFlow)',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.siliconflow.cn/v1',
    defaultTextModel: '',
    supportsStructuredOutputs: false,
    allowProxy: true,
    suggestProxy: true,
  },
  {
    id: 'ollama',
    label: 'Ollama (本机)',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'http://localhost:11434/v1',
    defaultTextModel: '',
    supportsStructuredOutputs: false,
    allowProxy: false,
    suggestProxy: false,
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (本机)',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'http://localhost:1234/v1',
    defaultTextModel: '',
    supportsStructuredOutputs: false,
    allowProxy: false,
    suggestProxy: false,
  },
  {
    id: 'custom',
    label: '自定义 OpenAI 兼容端点',
    protocol: 'openai-compatible',
    defaultBaseUrl: '',
    defaultTextModel: '',
    supportsStructuredOutputs: false,
    allowProxy: false,
    suggestProxy: false,
  },
];

const presetsById = new Map<ProviderId, ProviderPreset>(
  PROVIDER_PRESETS.map((preset) => [preset.id, preset]),
);

export function getProviderPreset(id: ProviderId): ProviderPreset {
  const preset = presetsById.get(id);
  if (!preset) throw new Error(`未知的模型厂商预设: ${id}`);
  return preset;
}

export function inferProviderIdFromBaseUrl(rawUrl: string): ProviderId {
  const trimmed = rawUrl.trim();
  if (!trimmed) return 'custom';
  const parsed = URL.parse(trimmed);
  if (!parsed) return 'custom';
  const host = normalizeHostname(parsed.hostname);
  if (host === 'api.openai.com') return 'openai';
  if (host === 'api.anthropic.com') return 'anthropic';
  if (host === 'generativelanguage.googleapis.com') return 'google';
  if (host === 'api.deepseek.com') return 'deepseek';
  if (host === 'dashscope.aliyuncs.com') return 'qwen';
  if (host === 'open.bigmodel.cn') return 'zhipu';
  if (host === 'api.moonshot.cn') return 'moonshot';
  if (host === 'api.siliconflow.cn') return 'siliconflow';
  if ((host === 'localhost' || host === '127.0.0.1' || host === '::1') && parsed.port === '11434') return 'ollama';
  if ((host === 'localhost' || host === '127.0.0.1' || host === '::1') && parsed.port === '1234') return 'lmstudio';
  return 'custom';
}

export interface ModelSettings {
  readonly providerId: ProviderId;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly reuseMainForVision: boolean;
  readonly visionProviderId: ProviderId;
  readonly visionBaseUrl: string;
  readonly visionApiKey: string;
  readonly visionModel: string;
  readonly mcpUrl: string;
  readonly proxyEnabled: boolean;
}

export const ModelSettingsSchema = z.strictObject({
  providerId: ProviderIdSchema,
  baseUrl: z.string(),
  apiKey: z.string(),
  model: z.string(),
  reuseMainForVision: z.boolean(),
  visionProviderId: ProviderIdSchema,
  visionBaseUrl: z.string(),
  visionApiKey: z.string(),
  visionModel: z.string(),
  mcpUrl: z.string(),
  proxyEnabled: z.boolean(),
});

const looseText = z.string().optional().catch(undefined);
const looseBool = z.boolean().optional().catch(undefined);
const looseProvider = ProviderIdSchema.optional().catch(undefined);

const rawStoredSettingsSchema = z.object({
  providerId: looseProvider,
  baseUrl: looseText,
  baseURL: looseText,
  apiKey: looseText,
  model: looseText,
  reuseMainForVision: looseBool,
  visionProviderId: looseProvider,
  visionBaseUrl: looseText,
  visionBaseURL: looseText,
  visionApiKey: looseText,
  visionModel: looseText,
  mcpUrl: looseText,
  proxyEnabled: looseBool,
});

/**
 * Lossless automatic migration from legacy single-provider settings
 * (`baseURL` / `visionBaseURL` without `providerId`) to the multi-provider format.
 */
export function migrateModelSettings(raw: unknown): ModelSettings {
  const parsed = rawStoredSettingsSchema.safeParse(raw);
  const data = parsed.success ? parsed.data : {};

  const baseUrl = (data.baseUrl ?? data.baseURL ?? '').trim();
  const apiKey = (data.apiKey ?? '').trim();
  const model = (data.model ?? '').trim();
  const providerId = data.providerId ?? inferProviderIdFromBaseUrl(baseUrl);
  const preset = getProviderPreset(providerId);

  const rawVisionBaseUrl = (data.visionBaseUrl ?? data.visionBaseURL ?? '').trim();
  const rawVisionApiKey = (data.visionApiKey ?? '').trim();
  const visionModel = (data.visionModel ?? '').trim();
  // Legacy installs could configure a separate visionModel on the main endpoint without setting reuseMainForVision.
  const legacyVision = data.reuseMainForVision === undefined && visionModel !== '';
  const reuseMainForVision = data.reuseMainForVision ?? !legacyVision;
  const visionBaseUrl = legacyVision ? (rawVisionBaseUrl || baseUrl) : rawVisionBaseUrl;
  const visionApiKey = legacyVision ? (rawVisionApiKey || apiKey) : rawVisionApiKey;
  const visionProviderId = data.visionProviderId
    ?? (reuseMainForVision
      ? providerId
      : (visionBaseUrl ? inferProviderIdFromBaseUrl(visionBaseUrl) : providerId));

  // A mixed setup (local main model + official vision slot) must keep the global
  // proxy switch usable: routing is decided per slot when the request is built.
  const visionProxyPreset = getProviderPreset(visionProviderId);
  const visionProxyBaseUrl = visionBaseUrl
    || (visionProviderId === providerId ? baseUrl : visionProxyPreset.defaultBaseUrl);
  const proxyAvailable = isProxyEligibleUrl(baseUrl, preset.allowProxy)
    || (!reuseMainForVision && isProxyEligibleUrl(visionProxyBaseUrl, visionProxyPreset.allowProxy));

  return {
    providerId,
    baseUrl,
    apiKey,
    model,
    reuseMainForVision,
    visionProviderId,
    visionBaseUrl,
    visionApiKey,
    visionModel,
    mcpUrl: (data.mcpUrl ?? '').trim(),
    proxyEnabled: proxyAvailable ? (data.proxyEnabled ?? false) : false,
  };
}

export const emptyModelSettings: ModelSettings = migrateModelSettings(undefined);

export interface ResolvedModelSlot {
  readonly capability: 'text' | 'vision';
  readonly providerId: ProviderId;
  readonly preset: ProviderPreset;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
}

export function resolveModelSlot(settings: ModelSettings, capability: 'text' | 'vision'): ResolvedModelSlot | null {
  const normalized = migrateModelSettings(settings);
  if (capability === 'text') {
    const preset = getProviderPreset(normalized.providerId);
    const baseUrl = normalized.baseUrl.replace(/\/+$/, '');
    const model = normalized.model.trim();
    if (!baseUrl || !model) return null;
    return {
      capability: 'text',
      providerId: normalized.providerId,
      preset,
      baseUrl,
      apiKey: normalized.apiKey,
      model,
    };
  }

  if (normalized.reuseMainForVision) {
    const main = resolveModelSlot(normalized, 'text');
    if (!main) return null;
    // Whether the model actually accepts images is verified by the real request
    // (or the explicit vision probe) instead of a static capability list.
    return {
      capability: 'vision',
      providerId: main.providerId,
      preset: main.preset,
      baseUrl: main.baseUrl,
      apiKey: main.apiKey,
      model: main.model,
    };
  }

  const visionModel = normalized.visionModel.trim();
  if (!visionModel) return null;
  const visionPreset = getProviderPreset(normalized.visionProviderId);

  const sameProvider = normalized.visionProviderId === normalized.providerId;
  const rawBaseUrl = normalized.visionBaseUrl
    || (sameProvider ? normalized.baseUrl : visionPreset.defaultBaseUrl);
  const baseUrl = rawBaseUrl.trim().replace(/\/+$/, '');
  const apiKey = normalized.visionApiKey || (sameProvider ? normalized.apiKey : '');
  if (!baseUrl) return null;

  return {
    capability: 'vision',
    providerId: normalized.visionProviderId,
    preset: visionPreset,
    baseUrl,
    apiKey,
    model: visionModel,
  };
}
