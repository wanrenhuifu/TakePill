import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnalysisResult, ExtractionDraft, MedicationImage } from '@takepill/shared';
import { createBrowserModel, emptyModelSettings, readModelSettings, saveModelSettings, testMcpConnection, testProviderConnection } from '../src/model';
import { repository } from '../src/storage/repository';

const image: MedicationImage = { bytes: new Uint8Array([255, 216, 255, 217]), mediaType: 'image/jpeg', width: 12, height: 8 };
const draft: ExtractionDraft = { productName: 'test product', chineseGenericName: null, category: 'MEDICATION', frequency: { kind: 'UNKNOWN' }, ingredients: [], contraindicationExcerpts: [] };
const config = {
  ...emptyModelSettings,
  providerId: 'openai' as const,
  baseUrl: 'https://api.openai.com/v1/',
  apiKey: 'main-key',
  model: 'gpt-4.1-mini',
  reuseMainForVision: false,
  visionProviderId: 'lmstudio' as const,
  visionBaseUrl: 'http://localhost:1234/v1',
  visionApiKey: 'vision-key',
  visionModel: 'vision-model',
};
const analysis: AnalysisResult = {
  report: {
    profileId: 'private-profile', calculatedAt: '2025-01-01T00:00:00.000Z', overallRisk: 'HIGH',
    findings: [
      { id: 'private-finding', itemIds: ['private-item'], kind: 'DRUG_DRUG', subject: 'private-product', assessment: { level: 'HIGH', reason: 'private-reason', evidenceIds: ['E1'] } },
      { id: 'private-condition-id', itemIds: ['private-item'], kind: 'ALLERGY', subject: 'private-allergy', assessment: { level: 'HIGH', reason: 'private-allergy', evidenceIds: ['E2'] } },
    ],
    dailyDoses: [
      { ingredient: 'private-ingredient', status: 'WITHIN_LIMIT', total: { amount: 1, unit: 'mg' }, limit: { amount: 4, unit: 'mg' }, contributions: [{ itemId: 'private-item', dailyDose: { amount: 1, unit: 'mg' } }], evidenceIds: ['E3'] },
    ],
  },
  evidence: { items: [
    { id: 'E1', source: 'DDINTER', title: 'public', excerpt: 'Public interaction evidence', sourceReference: 'public' },
    { id: 'E2', source: 'LOCAL_RULE', title: 'private-allergy', excerpt: 'private-allergy', sourceReference: 'private-allergy' },
    { id: 'E3', source: 'LOCAL_RULE', title: 'private-ingredient', excerpt: 'private-ingredient', sourceReference: 'private-ingredient' },
  ] },
};

function mockCompletion(content: unknown) {
  const send = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({
    choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(content) }, finish_reason: 'stop' }],
  }));
  vi.stubGlobal('fetch', send);
  return send;
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('browser BYOK', () => {
  it('uses only the separate visual endpoint, model and key, after invocation', async () => {
    const fetch = mockCompletion(draft);
    const model = createBrowserModel(config);
    expect(model.hasVision).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    await expect(model.extractMedication(image)).resolves.toEqual(draft);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, request] = fetch.mock.calls[0]!;
    expect(url).toBe('http://localhost:1234/v1/chat/completions');
    expect(request).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    expect(new Headers(request?.headers).get('authorization')).toBe('Bearer vision-key');
    expect(JSON.parse(String(request?.body)).model).toBe('vision-model');
    expect(request?.body).toContain('data:image/jpeg;base64,');
    expect(request?.body).not.toContain('main-key');
  });

  it('uses the main endpoint for vision only when reuse is enabled on a multimodal provider', async () => {
    const fetch = mockCompletion(draft);
    await createBrowserModel({ ...config, reuseMainForVision: true }).extractMedication(image);
    const [url, request] = fetch.mock.calls[0]!;
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(new Headers(request?.headers).get('authorization')).toBe('Bearer main-key');
    expect(JSON.parse(String(request?.body)).model).toBe('gpt-4.1-mini');
  });

  it('enables vision on the DeepSeek preset through its prefilled model', async () => {
    const fetch = mockCompletion(draft);
    const deepseek = createBrowserModel({
      ...emptyModelSettings,
      providerId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'ds-key',
      model: 'deepseek-flash',
      reuseMainForVision: true,
    });
    expect(deepseek.hasVision).toBe(true);
    await deepseek.extractMedication(image);
    const [url, request] = fetch.mock.calls[0]!;
    expect(url).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(JSON.parse(String(request?.body)).model).toBe('deepseek-flash');
    expect(request?.body).toContain('data:image/jpeg;base64,');
  });

  it('lets the real request decide vision support instead of a static model list', async () => {
    const fetch = mockCompletion(draft);
    const model = createBrowserModel({
      ...emptyModelSettings,
      providerId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'ds-key',
      model: 'deepseek-v4-pro',
      reuseMainForVision: true,
    });
    expect(model.hasVision).toBe(true);
    await model.extractMedication(image);
    const [, request] = fetch.mock.calls[0]!;
    expect(JSON.parse(String(request?.body)).model).toBe('deepseek-v4-pro');
  });

  it('blocks vision pre-flight when no model is configured', async () => {
    const fetch = mockCompletion(draft);
    const unconfigured = createBrowserModel({
      ...emptyModelSettings,
      providerId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      apiKey: '',
      model: '',
      reuseMainForVision: true,
    });
    expect(unconfigured.hasReasoning).toBe(false);
    expect(unconfigured.hasVision).toBe(false);
    expect(unconfigured.visionDisabledReason).toContain('尚未配置识图模型');
    await expect(unconfigured.extractMedication(image)).rejects.toThrow('尚未配置识图模型');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('defaults to browser-direct transport and never adds the proxy target header', async () => {
    expect(emptyModelSettings.proxyEnabled).toBe(false);
    const fetch = mockCompletion(draft);
    await createBrowserModel(config).extractMedication(image);
    const [url, request] = fetch.mock.calls[0]!;
    expect(url).toBe('http://localhost:1234/v1/chat/completions');
    expect(new Headers(request?.headers).has('x-takepill-target')).toBe(false);
    expect(request?.body).toContain('data:image/jpeg;base64,');
  });

  it('routes a local vision endpoint directly even when the proxy is on for the cloud main model', async () => {
    const fetch = mockCompletion(draft);
    await expect(createBrowserModel({ ...config, proxyEnabled: true }).extractMedication(image)).resolves.toBeTruthy();
    const [url, request] = fetch.mock.calls[0]!;
    expect(url).toBe('http://localhost:1234/v1/chat/completions');
    expect(new Headers(request?.headers).has('x-takepill-target')).toBe(false);
  });

  it('routes an allowlisted main reasoning request through the same-origin proxy only when opted in', async () => {
    const explanation = { claims: [{ text: 'An interaction needs review.', evidenceIds: ['E1'] }], disclaimers: ['Consult your pharmacist.'] };
    const fetch = mockCompletion(explanation);
    await expect(createBrowserModel({ ...config, proxyEnabled: true }).explain(analysis)).resolves.toEqual(explanation);
    const [url, request] = fetch.mock.calls[0]!;
    expect(url).toBe('/api/proxy');
    const headers = new Headers(request?.headers);
    expect(headers.get('x-takepill-target')).toBe('https://api.openai.com/v1/chat/completions');
    expect(headers.get('authorization')).toBe('Bearer main-key');
    expect(request).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' });
    expect(JSON.parse(String(request?.body)).model).toBe('gpt-4.1-mini');
  });

  it('sends only selected evidence and validates references in the structured explanation', async () => {
    const explanation = { claims: [{ text: 'An interaction needs review.', evidenceIds: ['E1'] }], disclaimers: ['Consult your pharmacist.'] };
    const fetch = mockCompletion(explanation);
    await expect(createBrowserModel(config).explain(analysis)).resolves.toEqual(explanation);
    const [url, request] = fetch.mock.calls[0]!;
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(request?.body).toContain('Public interaction evidence');
    expect(request?.body).not.toMatch(/private-|calculatedAt|WITHIN_LIMIT|E2|E3/);
    mockCompletion({ ...explanation, claims: [{ text: 'Unsent reference.', evidenceIds: ['E2'] }] });
    await expect(createBrowserModel(config).explain(analysis)).rejects.toThrow('没有取得可核对的模型解释');
  });

  it('blocks the app origin and proxy paths without requesting them', async () => {
    const fetch = mockCompletion(draft);
    vi.stubGlobal('location', { origin: 'https://app.invalid' });
    for (const baseUrl of ['https://app.invalid/v1', 'https://main.invalid/api/%70roxy/openai-compatible', 'http://main.invalid/v1']) {
      const model = createBrowserModel({ ...config, baseUrl, reuseMainForVision: true });
      expect(model.hasVision).toBe(false);
      await expect(model.extractMedication(image)).rejects.toThrow('手动输入');
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reads and saves locally, preserving legacy independent model migration', async () => {
    const fetch = mockCompletion(draft);
    vi.spyOn(repository.config, 'read').mockResolvedValue({ baseURL: 'https://main.invalid/v1/', model: 'main-model', visionModel: 'old-vision' });
    const write = vi.spyOn(repository.config, 'write').mockResolvedValue('byok');
    expect(await readModelSettings()).toMatchObject({
      providerId: 'custom',
      reuseMainForVision: false,
      visionBaseUrl: 'https://main.invalid/v1/',
      visionModel: 'old-vision',
      proxyEnabled: false,
    });
    const expectedSaved = { ...config, baseUrl: 'https://api.openai.com/v1' };
    await expect(saveModelSettings(config)).resolves.toEqual(expectedSaved);
    expect(write).toHaveBeenCalledWith('byok', expectedSaved);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('persists the proxy opt-in only when the provider allows it', async () => {
    const write = vi.spyOn(repository.config, 'write').mockResolvedValue('byok');
    const enabled = { ...config, baseUrl: 'https://api.openai.com/v1', proxyEnabled: true };
    await expect(saveModelSettings(enabled)).resolves.toEqual(enabled);
    expect(write).toHaveBeenCalledWith('byok', enabled);

    const localDisallowed = {
      ...emptyModelSettings,
      providerId: 'ollama' as const,
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b',
      proxyEnabled: true,
    };
    await expect(saveModelSettings(localDisallowed)).resolves.toMatchObject({ providerId: 'ollama', proxyEnabled: false });
  });

  it('exposes testProviderConnection wrapper for UI Settings probe', async () => {
    const fetch = mockCompletion('OK');
    const result = await testProviderConnection(config, { fetch });
    expect(result.ok).toBe(true);
    expect(result.providerId).toBe('openai');
  });

  it('tests MCP with protocol initialization only, without credentials or member data', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26' } }));
    vi.stubGlobal('fetch', send);
    await testMcpConnection('https://mcp.invalid/mcp');
    const [url, request] = send.mock.calls[0]!;
    expect(url).toBe('https://mcp.invalid/mcp');
    expect(request).toMatchObject({ credentials: 'omit', redirect: 'error' });
    expect(new Headers(request?.headers).has('authorization')).toBe(false);
    expect(JSON.parse(String(request?.body))).toMatchObject({ method: 'initialize', params: { capabilities: {} } });
    expect(request?.body).not.toMatch(/member|profile|cabinet|key/i);
  });

  it('accepts SSE initialize responses in testMcpConnection and rejects malformed percent-encoded URLs without URIError', async () => {
    const sse = `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-11-25' } })}\n\n`;
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(sse, { headers: { 'Content-Type': 'text/event-stream' } }));
    vi.stubGlobal('fetch', send);
    await expect(testMcpConnection('https://mcp.invalid/mcp')).resolves.toBeUndefined();

    await expect(testMcpConnection('https://example.com/%E0%A4%A')).rejects.toThrow('受信任的外部 HTTPS');
  });

  it('builds a composite evidence adapter including MCP only when mcpUrl is valid', async () => {
    const withoutMcp = createBrowserModel(config);
    expect(withoutMcp.hasMcpEndpoint).toBe(false);

    const withMcp = createBrowserModel({ ...config, mcpUrl: 'https://mcp.invalid/mcp' });
    expect(withMcp.hasMcpEndpoint).toBe(true);
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'mock', version: '1.0.0' } },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(Response.json({
        jsonrpc: '2.0',
        id: 2,
        result: { tools: [{ name: 'lookup_drug_evidence', inputSchema: { type: 'object' } }] },
      }))
      .mockResolvedValueOnce(Response.json({
        jsonrpc: '2.0',
        id: 3,
        result: { content: [{ type: 'text', text: '仅查询标准药名。' }] },
      }));
    vi.stubGlobal('fetch', send);
    const evidence = await withMcp.createEvidenceAdapter().query({
      ingredient: 'acetaminophen',
      sources: ['EXTERNAL_MCP'],
      includeLactation: false,
      authorized: true,
    });
    expect(evidence.sourceStatuses.find((entry) => entry.source === 'EXTERNAL_MCP')?.status).toBe('OK');
    expect(evidence.evidence[0]?.source).toBe('EXTERNAL_MCP');
    expect(send).toHaveBeenCalledTimes(4);
    for (const [, init] of send.mock.calls) {
      expect(String(init?.body ?? '')).not.toMatch(/private-profile|member/i);
    }
  });

  it('routes model settings and public HTTP evidence through injected host hooks when provided', async () => {
    let persisted: unknown = {
      ...emptyModelSettings,
      providerId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'vault-key',
      model: 'gpt-4.1-mini',
    };
    const configRead = vi.spyOn(repository.config, 'read');
    const configWrite = vi.spyOn(repository.config, 'write');
    const store = {
      storageLabel: 'Windows 系统密钥库',
      read: vi.fn(async () => persisted),
      write: vi.fn(async (value: typeof emptyModelSettings) => { persisted = value; }),
    };

    const loaded = await readModelSettings(store);
    expect(loaded.apiKey).toBe('vault-key');
    await saveModelSettings({ ...loaded, model: 'gpt-4.1' }, store);
    expect(store.write).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt-4.1' }));
    expect(configRead).not.toHaveBeenCalled();
    expect(configWrite).not.toHaveBeenCalled();

    const fetchStub = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchStub);
    const httpAdapter = {
      request: vi.fn(async () => ({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: new TextEncoder().encode(JSON.stringify({ idGroup: { rxnormId: ['161'] } })),
      })),
    };
    const model = createBrowserModel({ ...config, reuseMainForVision: true, proxyEnabled: true }, { httpAdapter, allowProxy: false });
    const evidence = await model.createEvidenceAdapter().query({
      ingredient: 'acetaminophen',
      sources: ['RXNORM'],
      includeLactation: false,
      authorized: true,
    });
    expect(httpAdapter.request).toHaveBeenCalledOnce();
    expect(evidence.sourceStatuses.find((entry) => entry.source === 'RXNORM')?.status).toBe('OK');

    const llmFetch = mockCompletion(draft);
    await model.extractMedication(image);
    expect(llmFetch.mock.calls[0]?.[0]).toBe('https://api.openai.com/v1/chat/completions');
    expect(fetchStub).not.toHaveBeenCalled();
  });
});
