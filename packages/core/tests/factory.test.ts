import { describe, expect, it, vi } from 'vitest';
import { emptyModelSettings, migrateModelSettings } from '@takepill/shared';
import { createModelClient, testProviderConnection, testVisionCapability } from '../src/index';

const sampleImage = new Uint8Array([255, 216, 255, 217]);
const sampleDraft = {
  productName: '布洛芬缓释胶囊',
  chineseGenericName: '布洛芬',
  category: 'MEDICATION' as const,
  frequency: { kind: 'DAILY' as const, dosesPerDay: 2 },
  ingredients: [{ labelName: '布洛芬', inn: 'ibuprofen', rxcui: null, dosePerIntake: { amount: 300, unit: 'mg' as const } }],
  contraindicationExcerpts: [],
};

describe('multi-provider factory and auth transport', () => {
  it('sends Anthropic direct browser access header and x-api-key + anthropic-version in browser direct mode', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-4-5',
      content: [{ type: 'text', text: JSON.stringify(sampleDraft) }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 10, output_tokens: 20 },
    }));

    const settings = migrateModelSettings({
      providerId: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'sk-ant-test',
      model: 'claude-sonnet-4-5',
      proxyEnabled: false,
    });
    const client = await createModelClient(settings, 'vision', { fetch, mode: 'browser' });
    const { draft } = await client.extractMedication(sampleImage, 'image/jpeg');
    expect(draft).toEqual(sampleDraft);

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    const headers = new Headers(init?.headers);
    expect(headers.get('x-api-key')).toBe('sk-ant-test');
    expect(headers.get('anthropic-version')).toBe('2023-06-01');
    expect(headers.get('anthropic-dangerous-direct-browser-access')).toBe('true');
  });

  it('routes Anthropic through /api/proxy without browser-direct header when proxyEnabled is true', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      id: 'msg_2',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-4-5',
      content: [{ type: 'text', text: JSON.stringify({ risk: 'UNKNOWN', blocked: false, explanation: '无法核对' }) }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 10, output_tokens: 10 },
    }));

    const settings = migrateModelSettings({
      providerId: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'sk-ant-proxy',
      model: 'claude-sonnet-4-5',
      proxyEnabled: true,
    });
    const client = await createModelClient(settings, 'text', { fetch, mode: 'browser' });
    await client.classifyRisk('这个中成药安全吗？');

    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('/api/proxy');
    const headers = new Headers(init?.headers);
    expect(headers.get('x-takepill-target')).toBe('https://api.anthropic.com/v1/messages');
    expect(headers.get('x-api-key')).toBe('sk-ant-proxy');
    expect(headers.get('anthropic-version')).toBe('2023-06-01');
    expect(headers.has('anthropic-dangerous-direct-browser-access')).toBe(false);
  });

  it('sends Google Gemini key strictly via x-goog-api-key header and never in URL query', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      candidates: [{
        content: {
          parts: [{ text: JSON.stringify({ risk: 'HIGH', blocked: false, explanation: '存在冲突' }) }],
        },
        finishReason: 'STOP',
      }],
    }));

    const settings = migrateModelSettings({
      providerId: 'google',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'AIzaTestHeaderOnlyKey',
      model: 'gemini-2.5-flash',
      proxyEnabled: false,
    });
    const client = await createModelClient(settings, 'text', { fetch, mode: 'browser' });
    const result = await client.classifyRisk('华法林和阿司匹林可以一起吃吗？');
    expect(result.risk).toBe('HIGH');

    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    expect(String(url)).not.toContain('AIzaTestHeaderOnlyKey');
    expect(String(url)).not.toContain('key=');
    const headers = new Headers(init?.headers);
    expect(headers.get('x-goog-api-key')).toBe('AIzaTestHeaderOnlyKey');
  });

  it('uses OpenAI official protocol with Authorization Bearer and local Zod fallback validation', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'invalid-json' } }],
      }))
      .mockResolvedValueOnce(Response.json({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ risk: 'MODERATE', blocked: false, explanation: '需错开服用' }) } }],
      }));

    const settings = migrateModelSettings({
      providerId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-openai-test',
      model: 'gpt-4.1-mini',
      proxyEnabled: true,
    });
    const client = await createModelClient(settings, 'text', { fetch, mode: 'browser' });
    const result = await client.classifyRisk('左甲状腺素和钙片能同时吃吗？');
    expect(result.risk).toBe('MODERATE');
    expect(fetch).toHaveBeenCalledTimes(2);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('/api/proxy');
    const headers = new Headers(init?.headers);
    expect(headers.get('x-takepill-target')).toBe('https://api.openai.com/v1/chat/completions');
    expect(headers.get('authorization')).toBe('Bearer sk-openai-test');
    const body = JSON.parse(String(init?.body));
    expect(body.response_format.type).toBe('json_schema');
    expect(body.response_format.json_schema.strict).toBe(false);
  });

  it('accepts the prefilled DeepSeek model at vision entry without a network request', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const settings = migrateModelSettings({
      providerId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-ds-test',
      model: 'deepseek-flash',
      reuseMainForVision: true,
    });
    const client = await createModelClient(settings, 'vision', { fetch, mode: 'browser' });
    expect(client.config.model).toBe('deepseek-flash');
    expect(client.visionModel).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('blocks vision entry when no model is configured', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const settings = migrateModelSettings({
      providerId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: '',
      reuseMainForVision: true,
    });
    await expect(createModelClient(settings, 'vision', { fetch, mode: 'browser' })).rejects.toThrow('VISION_UNAVAILABLE');
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('testVisionCapability probe', () => {
  const base = {
    ...emptyModelSettings,
    providerId: 'deepseek' as const,
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-ds-test',
    reuseMainForVision: true,
  };

  it('sends a 32x32 PNG with a low-token cap and reports the model that accepted it', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'OK' } }],
    }));
    const result = await testVisionCapability({ ...base, model: 'deepseek-flash' }, { fetch, mode: 'browser' });
    expect(result).toMatchObject({ ok: true, model: 'deepseek-flash', message: '识图可用' });
    const body = String(fetch.mock.calls[0]?.[1]?.body);
    expect(JSON.parse(body).max_tokens).toBeGreaterThanOrEqual(16);
    const base64 = /data:image\/png;base64,([A-Za-z0-9+/=]+)/.exec(body)?.[1];
    expect(base64).toBeTruthy();
    const png = Buffer.from(base64!, 'base64');
    // IHDR width/height sit at byte offsets 16 and 20.
    expect(png.readUInt32BE(16)).toBeGreaterThanOrEqual(32);
    expect(png.readUInt32BE(20)).toBeGreaterThanOrEqual(32);
  });

  it('surfaces a provider rejection when the model cannot read images', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      error: { message: 'image input is not supported by this model', type: 'invalid_request_error' },
    }, { status: 400 }));
    const result = await testVisionCapability({ ...base, model: 'deepseek-v4-pro' }, { fetch, mode: 'browser' });
    expect(result.ok).toBe(false);
    expect(result.message.toLowerCase()).toContain('image input');
  });

  it('reports a missing model without sending a request', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const result = await testVisionCapability({ ...base, model: '' }, { fetch, mode: 'browser' });
    expect(result).toMatchObject({ ok: false, message: '尚未配置识图模型，请先填写模型名称。' });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('mixed slots and local keys', () => {
  const completion = () => Response.json({
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'OK' } }],
  });

  it('routes local and official slots independently when the proxy switch is on', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => completion());
    const settings = migrateModelSettings({
      providerId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      apiKey: '',
      model: 'qwen3:8b',
      reuseMainForVision: false,
      visionProviderId: 'deepseek',
      visionBaseUrl: 'https://api.deepseek.com/v1',
      visionApiKey: 'sk-ds-test',
      visionModel: 'deepseek-flash',
      proxyEnabled: true,
    });
    expect(settings.proxyEnabled).toBe(true);

    const text = await testProviderConnection(settings, { fetch, mode: 'browser' });
    const vision = await testProviderConnection(settings, { fetch, mode: 'browser', capability: 'vision' });
    expect(text).toMatchObject({ ok: true, viaProxy: false });
    expect(vision).toMatchObject({ ok: true, viaProxy: true });

    expect(String(fetch.mock.calls[0]?.[0])).toBe('http://localhost:11434/v1/chat/completions');
    expect(String(fetch.mock.calls[1]?.[0])).toBe('/api/proxy');
    const forwarded = new Headers(fetch.mock.calls[1]?.[1]?.headers);
    expect(forwarded.get('x-takepill-target')).toBe('https://api.deepseek.com/v1/chat/completions');
  });

  it('builds a local client with a harmless placeholder key instead of throwing', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => completion());
    const settings = migrateModelSettings({
      providerId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen3:8b',
    });
    const result = await testProviderConnection(settings, { fetch, mode: 'browser' });
    expect(result.ok).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe('testProviderConnection error classification', () => {
  const baseOpenAi = {
    ...emptyModelSettings,
    providerId: 'openai' as const,
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-secret-value',
    model: 'gpt-4.1-mini',
  };

  it('returns ok on a lightweight 1-token completion', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'OK' } }],
    }));
    const res = await testProviderConnection(baseOpenAi, { fetch, mode: 'browser' });
    expect(res).toMatchObject({ ok: true, providerId: 'openai', protocol: 'openai', model: 'gpt-4.1-mini', viaProxy: false });
    const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
    expect(body.max_tokens).toBeGreaterThanOrEqual(16);
  });

  it.each([
    [401, 'AUTH_ERROR'],
    [403, 'AUTH_ERROR'],
    [429, 'RATE_LIMIT_OR_QUOTA'],
    [404, 'MODEL_NOT_FOUND'],
    [502, 'UNKNOWN'],
  ] as const)('maps HTTP %s to %s without leaking the API key', async (status, expectedCode) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'bad sk-secret-value' } }), { status, headers: { 'Content-Type': 'application/json' } }),
    );
    const res = await testProviderConnection(baseOpenAi, { fetch, mode: 'browser' });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe(expectedCode);
    expect(res.statusCode).toBe(status);
    expect(res.message).not.toContain('sk-secret-value');
  });

  it('classifies TypeError / network failures and timeouts as CORS_OR_NETWORK', async () => {
    const corsFetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
    const corsRes = await testProviderConnection(baseOpenAi, { fetch: corsFetch, mode: 'browser' });
    expect(corsRes.ok).toBe(false);
    expect(corsRes.errorCode).toBe('CORS_OR_NETWORK');

    const timeoutErr = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    const timeoutFetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(timeoutErr);
    const timeoutRes = await testProviderConnection(baseOpenAi, { fetch: timeoutFetch, mode: 'browser' });
    expect(timeoutRes.ok).toBe(false);
    expect(timeoutRes.errorCode).toBe('CORS_OR_NETWORK');
  });

  it('falls back to a direct request for non-allowlisted targets and classifies proxy 403 responses', async () => {
    const directFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'OK' } }],
    }));
    const nonAllowlisted = {
      ...baseOpenAi,
      baseUrl: 'https://unofficial.example.com/v1',
      proxyEnabled: true,
    };
    const direct = await testProviderConnection(nonAllowlisted, { fetch: directFetch, mode: 'browser' });
    expect(direct).toMatchObject({ ok: true, viaProxy: false });
    expect(String(directFetch.mock.calls[0]?.[0])).toBe('https://unofficial.example.com/v1/chat/completions');

    const proxyRejectedFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      Response.json({ error: '转发目标不在允许列表', code: 'PROXY_BLOCKED' }, { status: 403 }),
    );
    const proxyRes = await testProviderConnection({ ...baseOpenAi, proxyEnabled: true }, { fetch: proxyRejectedFetch, mode: 'browser' });
    expect(proxyRes.ok).toBe(false);
    expect(proxyRes.errorCode).toBe('PROXY_BLOCKED');
  });

  it('redacts API keys from structured adapter errors', async () => {
    const secret = 'sk-super-secret-leak-check';
    const leakingFetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error(`upstream rejected ${secret}`));
    const settings = migrateModelSettings({
      providerId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: secret,
      model: 'gpt-4.1-mini',
      proxyEnabled: false,
    });
    const client = await createModelClient(settings, 'text', { fetch: leakingFetch, mode: 'browser' });
    await expect(client.classifyRisk('测试密钥脱敏')).rejects.not.toThrow(secret);
    await expect(client.classifyRisk('测试密钥脱敏')).rejects.toThrow('[REDACTED]');
  });
});
