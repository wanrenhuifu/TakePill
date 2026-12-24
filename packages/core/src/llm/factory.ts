import { APICallError, generateText, LoadAPIKeyError, type LanguageModel } from 'ai';
import {
  getProviderPreset,
  isProxyEligibleUrl,
  migrateModelSettings,
  normalizeHostname,
  resolveModelSlot,
  type ModelSettings,
  type ProviderId,
  type ProviderPreset,
  type ProviderProtocol,
  type ResolvedModelSlot,
} from '@takepill/shared';
import { VercelStructuredModelAdapter, type StructuredModelAdapter } from './structured';

export type ConnectionErrorCode =
  | 'AUTH_ERROR'
  | 'RATE_LIMIT_OR_QUOTA'
  | 'MODEL_NOT_FOUND'
  | 'CORS_OR_NETWORK'
  | 'PROXY_BLOCKED'
  | 'UNKNOWN';

export class ProviderClientError extends Error {
  public constructor(
    public readonly code: ConnectionErrorCode,
    message: string,
    public readonly statusCode?: number,
  ) {
    super(message);
    this.name = 'ProviderClientError';
  }
}

export interface CreateModelClientOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly mode?: 'browser' | 'server';
  readonly proxyPath?: string;
  readonly timeoutMs?: number;
}

export interface ModelClient extends StructuredModelAdapter {
  readonly providerId: ProviderId;
  readonly protocol: ProviderProtocol;
  readonly modelId: string;
  readonly viaProxy: boolean;
  readonly languageModel: LanguageModel;
}

export interface ConnectionTestResult {
  readonly ok: boolean;
  readonly providerId: ProviderId;
  readonly protocol: ProviderProtocol;
  readonly model: string;
  readonly viaProxy: boolean;
  readonly latencyMs: number;
  readonly errorCode?: ConnectionErrorCode;
  readonly statusCode?: number;
  readonly message: string;
}

const ALLOWED_PROXY_FORWARD_HEADERS = [
  'content-type',
  'accept',
  'authorization',
  'x-api-key',
  'anthropic-version',
  'x-goog-api-key',
] as const;

const PROXY_PATH = '/api/proxy';

function isKeyQueryParam(name: string): boolean {
  return /^(?:key|api[_-]?key|apikey|access[_-]?token|token)$/i.test(name.trim());
}

function isLoopbackHost(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  return host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

export function validateDirectEndpointUrl(rawUrl: string, mode: 'browser' | 'server'): URL {
  const url = new URL(rawUrl);
  if (url.username || url.password || url.search || url.hash) {
    throw new ProviderClientError('UNKNOWN', '模型服务地址不能包含凭据、查询参数或片段');
  }
  if (mode === 'server') {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new ProviderClientError('UNKNOWN', '模型服务地址必须是 HTTP(S) 地址');
    }
    return url;
  }
  const appOrigin = typeof location === 'undefined' ? undefined : location.origin;
  if (
    (url.protocol !== 'https:' && !(isLoopbackHost(url.hostname) && url.protocol === 'http:')) ||
    url.origin === appOrigin ||
    /(?:^|\/)api\/proxy(?:\/|$)/i.test(decodeURIComponent(url.pathname))
  ) {
    throw new ProviderClientError('UNKNOWN', '请使用受信任的外部 HTTPS 或本机模型地址，不要使用本站或代理地址');
  }
  return url;
}

export function isProxyAllowedUrl(url: URL, preset: ProviderPreset): boolean {
  return isProxyEligibleUrl(url.href, preset.allowProxy);
}

function requiresApiKey(providerId: ProviderId): boolean {
  return providerId !== 'ollama' && providerId !== 'lmstudio' && providerId !== 'custom';
}

function redactSecret(message: string, secret: string): string {
  return secret ? message.replaceAll(secret, '[redacted]') : message;
}

function createControlledFetch(
  slot: ResolvedModelSlot,
  viaProxy: boolean,
  mode: 'browser' | 'server',
  proxyPath: string,
  timeoutMs: number,
  baseFetch: typeof globalThis.fetch,
): typeof globalThis.fetch {
  const expectedBase = validateDirectEndpointUrl(slot.baseUrl, mode);
  const expectedBaseHref = expectedBase.href.replace(/\/+$/, '');

  return async (input, init) => {
    const rawHref = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const targetUrl = new URL(rawHref);
    if (targetUrl.username || targetUrl.password || targetUrl.hash) {
      throw new ProviderClientError('UNKNOWN', '模型请求目标包含非法凭据或片段');
    }
    if ([...targetUrl.searchParams.keys()].some(isKeyQueryParam)) {
      throw new ProviderClientError('PROXY_BLOCKED', '禁止在 URL 查询参数中携带 API Key', 403);
    }
    const cleanTarget = `${targetUrl.origin}${targetUrl.pathname}`;
    if (cleanTarget !== expectedBaseHref && !cleanTarget.startsWith(`${expectedBaseHref}/`)) {
      throw new ProviderClientError('UNKNOWN', '模型请求目标与配置不符');
    }
    if (init?.method && init.method.toUpperCase() !== 'POST') {
      throw new ProviderClientError('UNKNOWN', '模型请求方法无效');
    }

    const sourceHeaders = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (slot.preset.protocol === 'google' && !sourceHeaders.get('x-goog-api-key')?.trim()) {
      throw new ProviderClientError('AUTH_ERROR', 'Google Gemini 必须通过 x-goog-api-key 请求头鉴权');
    }

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const inheritedSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const signal = inheritedSignal ? AbortSignal.any([inheritedSignal, timeoutSignal]) : timeoutSignal;

    if (viaProxy) {
      if (!isProxyAllowedUrl(targetUrl, slot.preset)) {
        throw new ProviderClientError('PROXY_BLOCKED', '目标地址不在云端无状态代理白名单内或属于本机地址，请关闭代理开关。', 403);
      }
      const forwardedHeaders = new Headers();
      for (const name of ALLOWED_PROXY_FORWARD_HEADERS) {
        const value = sourceHeaders.get(name);
        if (value !== null) forwardedHeaders.set(name, value);
      }
      forwardedHeaders.set('x-takepill-target', targetUrl.href);

      const response = await baseFetch(proxyPath, {
        method: 'POST',
        headers: forwardedHeaders,
        body: init?.body,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal,
      });

      if (response.status === 403) {
        const clone = response.clone();
        try {
          const payload = (await clone.json()) as { code?: unknown; error?: unknown };
          if (payload?.code === 'PROXY_BLOCKED') {
            throw new ProviderClientError(
              'PROXY_BLOCKED',
              typeof payload.error === 'string' ? payload.error : '代理拒绝转发该请求',
              403,
            );
          }
        } catch (error) {
          if (error instanceof ProviderClientError) throw error;
        }
      }
      return response;
    }

    if (mode === 'browser' && slot.preset.protocol === 'anthropic') {
      sourceHeaders.set('anthropic-dangerous-direct-browser-access', 'true');
    }

    return baseFetch(targetUrl.href, {
      ...init,
      method: init?.method ?? 'POST',
      headers: sourceHeaders,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal,
    });
  };
}

async function createLanguageModelForSlot(
  slot: ResolvedModelSlot,
  viaProxy: boolean,
  mode: 'browser' | 'server',
  controlledFetch: typeof globalThis.fetch,
): Promise<LanguageModel> {
  const { protocol } = slot.preset;
  // Local runtimes (Ollama / LM Studio / custom) may legitimately have no key.
  // The SDKs reject an empty key client-side, so send a harmless placeholder and
  // let the server decide; official providers are already blocked above when empty.
  const apiKey = slot.apiKey.trim() || 'local';

  if (protocol === 'anthropic') {
    const { createAnthropic } = await import('@ai-sdk/anthropic');
    const provider = createAnthropic({
      name: 'takepill-anthropic',
      apiKey,
      baseURL: slot.baseUrl,
      ...(mode === 'browser' && !viaProxy ? { headers: { 'anthropic-dangerous-direct-browser-access': 'true' } } : {}),
      fetch: controlledFetch,
    });
    return provider(slot.model);
  }

  if (protocol === 'google') {
    const { createGoogleGenerativeAI } = await import('@ai-sdk/google');
    const provider = createGoogleGenerativeAI({
      name: 'takepill-google',
      apiKey,
      baseURL: slot.baseUrl,
      fetch: controlledFetch,
    });
    return provider(slot.model);
  }

  if (protocol === 'openai') {
    const { createOpenAI } = await import('@ai-sdk/openai');
    const provider = createOpenAI({
      name: 'takepill-openai',
      apiKey,
      baseURL: slot.baseUrl,
      fetch: controlledFetch,
    });
    return provider.chat(slot.model);
  }

  const { createOpenAICompatible } = await import('@ai-sdk/openai-compatible');
  const provider = createOpenAICompatible({
    name: `takepill-${slot.providerId}`,
    apiKey,
    baseURL: slot.baseUrl,
    fetch: controlledFetch,
    supportsStructuredOutputs: false,
  });
  return provider(slot.model);
}

/**
 * Unified provider factory using dynamic import() so unused official SDKs
 * are split out of the initial browser bundle.
 */
export async function createModelClient(
  rawSettings: ModelSettings,
  capability: 'text' | 'vision',
  options?: CreateModelClientOptions,
): Promise<ModelClient> {
  const settings = migrateModelSettings(rawSettings);
  const mode = options?.mode ?? (typeof window !== 'undefined' ? 'browser' : 'server');
  const proxyPath = options?.proxyPath ?? PROXY_PATH;
  const timeoutMs = options?.timeoutMs ?? 30_000;
  const baseFetch: typeof globalThis.fetch = options?.fetch ?? ((input, init) => globalThis.fetch(input, init));

  const slot = resolveModelSlot(settings, capability);
  if (!slot) {
    if (capability === 'vision') {
      throw new ProviderClientError('UNKNOWN', 'VISION_UNAVAILABLE');
    }
    throw new ProviderClientError('UNKNOWN', '尚未配置有效的模型服务地址与模型名');
  }

  const endpointUrl = validateDirectEndpointUrl(slot.baseUrl, mode);
  // Proxy is decided per slot: allowlisted official hosts use the stateless proxy,
  // while local/custom slots always go direct even when the global switch is on.
  const viaProxy = mode === 'browser' && settings.proxyEnabled && isProxyAllowedUrl(endpointUrl, slot.preset);
  if (requiresApiKey(slot.providerId) && !slot.apiKey.trim()) {
    throw new ProviderClientError('AUTH_ERROR', '请先填写 API Key', 401);
  }

  const controlledFetch = createControlledFetch(slot, viaProxy, mode, proxyPath, timeoutMs, baseFetch);
  const languageModel = await createLanguageModelForSlot(slot, viaProxy, mode, controlledFetch);

  const byokConfig = {
    apiKey: slot.apiKey.trim() || 'local',
    baseURL: slot.baseUrl,
    model: slot.model,
    ...(capability === 'vision' ? { visionModel: slot.model } : {}),
  };

  const adapter = new VercelStructuredModelAdapter(
    byokConfig,
    languageModel,
    capability === 'vision' ? languageModel : null,
    {
      protocol: slot.preset.protocol,
      supportsStructuredOutputs: slot.preset.supportsStructuredOutputs,
    },
  );

  return {
    config: adapter.config,
    reasoningModel: adapter.reasoningModel,
    visionModel: adapter.visionModel,
    createToolModel: () => adapter.createToolModel(),
    extractMedication: (image, mediaType) => adapter.extractMedication(image, mediaType),
    explain: (analysis, payload) => adapter.explain(analysis, payload),
    proposeActions: (text) => adapter.proposeActions(text),
    classifyRisk: (question) => adapter.classifyRisk(question),
    providerId: slot.providerId,
    protocol: slot.preset.protocol,
    modelId: slot.model,
    viaProxy,
    languageModel,
  };
}

function unwrapApiError(error: unknown): APICallError | null {
  if (APICallError.isInstance(error)) return error;
  if (error && typeof error === 'object') {
    const rec = error as { lastError?: unknown; errors?: unknown[]; cause?: unknown };
    if (rec.lastError) {
      const inner = unwrapApiError(rec.lastError);
      if (inner) return inner;
    }
    if (Array.isArray(rec.errors) && rec.errors.length > 0) {
      const inner = unwrapApiError(rec.errors[rec.errors.length - 1]);
      if (inner) return inner;
    }
    if (rec.cause) {
      const inner = unwrapApiError(rec.cause);
      if (inner) return inner;
    }
  }
  return null;
}

function hasNetworkCause(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if (error instanceof TypeError) return true;
  const err = error as { name?: string; code?: string; message?: string; cause?: unknown };
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
  if (err.code && ['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ERR_NETWORK'].includes(err.code)) {
    return true;
  }
  if (typeof err.message === 'string' && /failed to fetch|networkerror|load failed|cors|econnrefused|enotfound|timed out|timeout/i.test(err.message)) {
    return true;
  }
  return err.cause ? hasNetworkCause(err.cause) : false;
}

export function classifyConnectionError(
  error: unknown,
  apiKeyToRedact = '',
): { code: ConnectionErrorCode; statusCode?: number; message: string } {
  if (error instanceof ProviderClientError) {
    return {
      code: error.code,
      ...(error.statusCode !== undefined ? { statusCode: error.statusCode } : {}),
      message: redactSecret(error.message, apiKeyToRedact),
    };
  }
  if (LoadAPIKeyError.isInstance(error)) {
    return { code: 'AUTH_ERROR', statusCode: 401, message: '请先填写有效的 API Key' };
  }

  const apiError = unwrapApiError(error);
  if (apiError) {
    const status = apiError.statusCode;
    const msg = redactSecret(apiError.message || '请求失败', apiKeyToRedact);
    if (status === 401 || status === 403) {
      return { code: 'AUTH_ERROR', statusCode: status, message: msg };
    }
    if (status === 429) {
      return { code: 'RATE_LIMIT_OR_QUOTA', statusCode: status, message: msg };
    }
    if (status === 404) {
      return { code: 'MODEL_NOT_FOUND', statusCode: status, message: msg };
    }
    if (status === undefined && hasNetworkCause(apiError)) {
      return { code: 'CORS_OR_NETWORK', message: msg };
    }
    return { code: 'UNKNOWN', ...(status !== undefined ? { statusCode: status } : {}), message: msg };
  }

  if (hasNetworkCause(error)) {
    const raw = error instanceof Error ? error.message : '网络请求失败或被浏览器跨域拦截';
    return { code: 'CORS_OR_NETWORK', message: redactSecret(raw, apiKeyToRedact) };
  }

  const raw = error instanceof Error ? error.message : '未知连接错误';
  return { code: 'UNKNOWN', message: redactSecret(raw, apiKeyToRedact) };
}

export interface TestProviderConnectionOptions extends CreateModelClientOptions {
  readonly capability?: 'text' | 'vision';
}

/** Proxy routing for one resolved slot, mirroring createModelClient. */
function slotRouteUsesProxy(settings: ModelSettings, slot: ResolvedModelSlot, mode: 'browser' | 'server'): boolean {
  if (mode !== 'browser' || !settings.proxyEnabled) return false;
  try {
    return isProxyAllowedUrl(validateDirectEndpointUrl(slot.baseUrl, mode), slot.preset);
  } catch {
    return false;
  }
}

/**
 * Low-token connectivity probe with timeout control and standardized error classification.
 */
export async function testProviderConnection(
  rawSettings: ModelSettings,
  options?: TestProviderConnectionOptions,
): Promise<ConnectionTestResult> {
  const startedAt = Date.now();
  const settings = migrateModelSettings(rawSettings);
  const capability = options?.capability ?? 'text';
  const mode = options?.mode ?? (typeof window !== 'undefined' ? 'browser' : 'server');
  const timeoutMs = options?.timeoutMs ?? 15_000;

  const slot = resolveModelSlot(settings, capability);
  const fallbackPreset = getProviderPreset(capability === 'vision' && !settings.reuseMainForVision ? settings.visionProviderId : settings.providerId);
  if (!slot) {
    return {
      ok: false,
      providerId: fallbackPreset.id,
      protocol: fallbackPreset.protocol,
      model: capability === 'vision' && !settings.reuseMainForVision ? settings.visionModel : settings.model,
      viaProxy: false,
      latencyMs: Date.now() - startedAt,
      errorCode: 'UNKNOWN',
      message: capability === 'vision' ? '尚未配置支持视觉的模型。' : '请先填写服务地址与模型名称。',
    };
  }
  const viaProxy = slotRouteUsesProxy(settings, slot, mode);

  try {
    const client = await createModelClient(settings, capability, { ...options, mode, timeoutMs });
    await generateText({
      model: client.languageModel,
      prompt: 'Reply with OK.',
      // Some reasoning-served or strict official endpoints reject a 1-token cap.
      maxOutputTokens: 16,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(timeoutMs),
    });
    return {
      ok: true,
      providerId: slot.providerId,
      protocol: slot.preset.protocol,
      model: slot.model,
      viaProxy: client.viaProxy,
      latencyMs: Date.now() - startedAt,
      message: '连接成功',
    };
  } catch (error) {
    const classified = classifyConnectionError(error, slot.apiKey);
    return {
      ok: false,
      providerId: slot.providerId,
      protocol: slot.preset.protocol,
      model: slot.model,
      viaProxy,
      latencyMs: Date.now() - startedAt,
      errorCode: classified.code,
      ...(classified.statusCode !== undefined ? { statusCode: classified.statusCode } : {}),
      message: classified.message,
    };
  }
}

/**
 * A 32×32 solid teal PNG used only by the explicit vision capability probe.
 * Some multimodal models reject tiny images (for example a 1×1 pixel), so a
 * small but realistic square avoids false "unsupported" results.
 */
const VISION_PROBE_PNG = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 32, 0, 0, 0, 32, 8, 2, 0, 0, 0,
  252, 24, 237, 163, 0, 0, 0, 42, 73, 68, 65, 84, 120, 156, 99, 224, 47, 203, 163, 41, 98, 24, 181, 96,
  212, 130, 81, 11, 70, 45, 24, 181, 96, 212, 130, 81, 11, 70, 45, 24, 181, 96, 212, 130, 81, 11, 134,
  138, 5, 0, 169, 92, 204, 46, 74, 201, 16, 112, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

/**
 * Explicit vision capability probe: sends a 32×32 PNG plus a low-token reply
 * request. Only a user action in Settings calls this, so no member data or
 * saved images ever leave the device through it.
 */
export async function testVisionCapability(
  rawSettings: ModelSettings,
  options?: TestProviderConnectionOptions,
): Promise<ConnectionTestResult> {
  const startedAt = Date.now();
  const settings = migrateModelSettings(rawSettings);
  const mode = options?.mode ?? (typeof window !== 'undefined' ? 'browser' : 'server');
  const timeoutMs = options?.timeoutMs ?? 15_000;

  const slot = resolveModelSlot(settings, 'vision');
  const fallbackPreset = getProviderPreset(settings.reuseMainForVision ? settings.providerId : settings.visionProviderId);
  const configuredModel = settings.reuseMainForVision ? settings.model : settings.visionModel;
  if (!slot) {
    return {
      ok: false,
      providerId: fallbackPreset.id,
      protocol: fallbackPreset.protocol,
      model: configuredModel,
      viaProxy: false,
      latencyMs: Date.now() - startedAt,
      errorCode: 'UNKNOWN',
      message: '尚未配置识图模型，请先填写模型名称。',
    };
  }
  const viaProxy = slotRouteUsesProxy(settings, slot, mode);

  try {
    const client = await createModelClient(settings, 'vision', { ...options, mode, timeoutMs });
    if (!client.visionModel) throw new ProviderClientError('UNKNOWN', 'VISION_UNAVAILABLE');
    await generateText({
      model: client.visionModel,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', image: VISION_PROBE_PNG, mediaType: 'image/png' },
          { type: 'text', text: 'Reply with OK.' },
        ],
      }],
      maxOutputTokens: 16,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(timeoutMs),
    });
    return {
      ok: true,
      providerId: slot.providerId,
      protocol: slot.preset.protocol,
      model: slot.model,
      viaProxy: client.viaProxy,
      latencyMs: Date.now() - startedAt,
      message: '识图可用',
    };
  } catch (error) {
    const classified = classifyConnectionError(error, slot.apiKey);
    return {
      ok: false,
      providerId: slot.providerId,
      protocol: slot.preset.protocol,
      model: slot.model,
      viaProxy,
      latencyMs: Date.now() - startedAt,
      errorCode: classified.code,
      ...(classified.statusCode !== undefined ? { statusCode: classified.statusCode } : {}),
      message: classified.message,
    };
  }
}
