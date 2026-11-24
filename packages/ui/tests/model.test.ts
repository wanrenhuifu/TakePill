import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnalysisResult, ExtractionDraft, MedicationImage } from '@pillclear/shared';
import { createBrowserModel, emptyModelSettings, readModelSettings, saveModelSettings, testMcpConnection } from '../src/model';
import { repository } from '../src/storage/repository';

const image: MedicationImage = { bytes: new Uint8Array([255, 216, 255, 217]), mediaType: 'image/jpeg', width: 12, height: 8 };
const draft: ExtractionDraft = { productName: 'test product', chineseGenericName: null, category: 'MEDICATION', frequency: { kind: 'UNKNOWN' }, ingredients: [], contraindicationExcerpts: [] };
const config = {
  ...emptyModelSettings, baseURL: 'https://main.invalid/v1/', apiKey: 'main-key', model: 'main-model',
  reuseMainForVision: false, visionBaseURL: 'http://localhost:1234/v1', visionApiKey: 'vision-key', visionModel: 'vision-model',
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
    choices: [{ message: { role: 'assistant', content: JSON.stringify(content) }, finish_reason: 'stop' }],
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

  it('uses the main endpoint for vision only when reuse is enabled', async () => {
    const fetch = mockCompletion(draft);
    await createBrowserModel({ ...config, reuseMainForVision: true }).extractMedication(image);
    const [url, request] = fetch.mock.calls[0]!;
    expect(url).toBe('https://main.invalid/v1/chat/completions');
    expect(new Headers(request?.headers).get('authorization')).toBe('Bearer main-key');
    expect(JSON.parse(String(request?.body)).model).toBe('main-model');
  });

  it('defaults to browser-direct transport and never adds the proxy target header', async () => {
    expect(emptyModelSettings.proxyEnabled).toBe(false);
    const fetch = mockCompletion(draft);
    await createBrowserModel(config).extractMedication(image);
    const [url, request] = fetch.mock.calls[0]!;
    expect(url).toBe('http://localhost:1234/v1/chat/completions');
    expect(new Headers(request?.headers).has('x-pillclear-target')).toBe(false);
    expect(request?.body).toContain('data:image/jpeg;base64,');
  });

  it('routes the visual request through the same-origin proxy only when opted in', async () => {
    const fetch = mockCompletion(draft);
    await createBrowserModel({ ...config, proxyEnabled: true }).extractMedication(image);
    const [url, request] = fetch.mock.calls[0]!;
    expect(url).toBe('/api/proxy');
    const headers = new Headers(request?.headers);
    expect(headers.get('x-pillclear-target')).toBe('http://localhost:1234/v1/chat/completions');
    expect(headers.get('authorization')).toBe('Bearer vision-key');
    expect(headers.get('content-type')).toMatch(/^application\/json/);
    expect(headers.has('cookie')).toBe(false);
    expect(request).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' });
    expect(JSON.parse(String(request?.body)).model).toBe('vision-model');
    expect(request?.body).not.toContain('main-key');
  });

  it('routes the main reasoning request through the same-origin proxy only when opted in', async () => {
    const explanation = { claims: [{ text: 'An interaction needs review.', evidenceIds: ['E1'] }], disclaimers: ['Consult your pharmacist.'] };
    const fetch = mockCompletion(explanation);
    await expect(createBrowserModel({ ...config, proxyEnabled: true }).explain(analysis)).resolves.toEqual(explanation);
    const [url, request] = fetch.mock.calls[0]!;
    expect(url).toBe('/api/proxy');
    const headers = new Headers(request?.headers);
    expect(headers.get('x-pillclear-target')).toBe('https://main.invalid/v1/chat/completions');
    expect(headers.get('authorization')).toBe('Bearer main-key');
    expect(request).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' });
    expect(JSON.parse(String(request?.body)).model).toBe('main-model');
    expect(JSON.parse(String(request?.body)).response_format.type).toBe('json_object');
  });

  it('sends only selected evidence and validates references in the structured explanation', async () => {
    const explanation = { claims: [{ text: 'An interaction needs review.', evidenceIds: ['E1'] }], disclaimers: ['Consult your pharmacist.'] };
    const fetch = mockCompletion(explanation);
    await expect(createBrowserModel(config).explain(analysis)).resolves.toEqual(explanation);
    const [url, request] = fetch.mock.calls[0]!;
    expect(url).toBe('https://main.invalid/v1/chat/completions');
    expect(request?.body).toContain('Public interaction evidence');
    expect(request?.body).not.toMatch(/private-|calculatedAt|WITHIN_LIMIT|E2|E3/);
    mockCompletion({ ...explanation, claims: [{ text: 'Unsent reference.', evidenceIds: ['E2'] }] });
    await expect(createBrowserModel(config).explain(analysis)).rejects.toThrow('没有取得可核对的模型解释');
  });

  it('blocks the app origin and proxy paths without requesting them', async () => {
    const fetch = mockCompletion(draft);
    vi.stubGlobal('location', { origin: 'https://app.invalid' });
    for (const baseURL of ['https://app.invalid/v1', 'https://main.invalid/api/%70roxy/openai-compatible', 'http://main.invalid/v1']) {
      const model = createBrowserModel({ ...config, baseURL, reuseMainForVision: true });
      expect(model.hasVision).toBe(false);
      await expect(model.extractMedication(image)).rejects.toThrow('请手动输入');
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reads and saves locally, preserving legacy independent model behavior', async () => {
    const fetch = mockCompletion(draft);
    vi.spyOn(repository.config, 'read').mockResolvedValue({ baseURL: config.baseURL, model: config.model, visionModel: 'old-vision' });
    const write = vi.spyOn(repository.config, 'write').mockResolvedValue('byok');
    expect(await readModelSettings()).toMatchObject({ reuseMainForVision: false, visionBaseURL: config.baseURL, visionModel: 'old-vision', proxyEnabled: false });
    await expect(saveModelSettings(config)).resolves.toEqual(config);
    expect(write).toHaveBeenCalledWith('byok', config);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('persists the proxy opt-in only when explicitly enabled', async () => {
    const write = vi.spyOn(repository.config, 'write').mockResolvedValue('byok');
    const enabled = { ...config, proxyEnabled: true };
    await expect(saveModelSettings(enabled)).resolves.toEqual(enabled);
    expect(write).toHaveBeenCalledWith('byok', enabled);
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
});
