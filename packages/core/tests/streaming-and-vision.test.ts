import { describe, expect, it } from 'vitest';
import type { LanguageModel } from 'ai';
import { VercelStructuredModelAdapter } from '../src/llm/structured';
import type { AnalysisResult } from '@takepill/shared';

function makeMockTextModel(outputText: string): LanguageModel {
  return {
    specificationVersion: 'v3',
    provider: 'mock',
    modelId: 'mock-deepseek-flash',
    supportedUrls: {},
    doGenerate: async () => ({
      content: [{ type: 'text', text: outputText }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 20, text: 20, reasoning: 0 },
      },
      warnings: [],
    }),
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: 'stream-start', warnings: [] });
          controller.enqueue({ type: 'text-start', id: 't1' });
          for (const part of ['第一句 ', '第二句 [E1]']) {
            controller.enqueue({ type: 'text-delta', id: 't1', delta: part });
          }
          controller.enqueue({ type: 'text-end', id: 't1' });
          controller.enqueue({
            type: 'finish',
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 20, text: 20, reasoning: 0 },
            },
          });
          controller.close();
        },
      }),
    }),
  } as unknown as LanguageModel;
}

const dummyAnalysis: AnalysisResult = {
  report: {
    profileId: 'p1',
    calculatedAt: '2026-12-26T00:00:00.000Z',
    overallRisk: 'HIGH',
    versions: { ruleVersion: 'test', databaseVersion: 'test' },
    findings: [{
      id: 'f1',
      kind: 'DRUG_DRUG',
      itemIds: ['a', 'b'],
      subject: '华法林 + 克拉霉素',
      assessment: { level: 'HIGH', reason: '严重出血风险', evidenceIds: ['E1'] },
    }],
    dailyDoses: [],
  },
  evidence: {
    items: [{ id: 'E1', title: 'DDINTER 相互作用', excerpt: 'MAJOR', source: 'DDINTER', sourceReference: 'DDInter:1' }],
  },
};

describe('multi-image extraction, query routing, and streaming', () => {
  it('extracts multiple boxes from 1..4 images via extractMedications', async () => {
    const payload = JSON.stringify({
      items: [
        {
          productName: '布洛芬缓释胶囊',
          chineseGenericName: '布洛芬',
          category: 'MEDICATION',
          frequency: { kind: 'DAILY', dosesPerDay: 2 },
          contraindicationExcerpts: [],
          expiryDate: '2027-08-31',
          ingredients: [{
            labelName: '布洛芬',
            inn: 'ibuprofen',
            rxcui: null,
            dosePerIntake: { amount: 300, unit: 'mg' },
            provenance: 'PACKAGE_INSERT_PHOTO',
          }],
        },
      ],
      notes: ['已合并正反面照片'],
    });
    const model = makeMockTextModel(payload);
    const adapter = new VercelStructuredModelAdapter(
      { apiKey: 'sk-test', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
      model,
      model,
    );
    const { batch } = await adapter.extractMedications([
      { bytes: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg' },
      { bytes: new Uint8Array([4, 5, 6]), mediaType: 'image/jpeg' },
    ]);
    expect(batch.items).toHaveLength(1);
    expect(batch.items[0]?.expiryDate).toBe('2027-08-31');
    expect(batch.notes).toEqual(['已合并正反面照片']);
  });

  it('enriches CN compound cold drugs deterministically during parseUserMedicationQuery', async () => {
    const payload = JSON.stringify({
      intent: 'SAFETY_CHECK',
      includeCabinet: false,
      medications: [{
        productName: '999感冒灵颗粒',
        chineseGenericName: '感冒灵',
        category: 'UNKNOWN',
        frequency: { kind: 'UNKNOWN' },
        contraindicationExcerpts: [],
        ingredients: [],
      }],
    });
    const model = makeMockTextModel(payload);
    const adapter = new VercelStructuredModelAdapter(
      { apiKey: 'sk-test', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
      model,
      model,
    );
    const route = await adapter.parseUserMedicationQuery('999感冒灵和布洛芬能一起吃吗');
    expect(route.intent).toBe('SAFETY_CHECK');
    expect(route.medications[0]?.ingredients.some((i) => i.inn === 'acetaminophen' && i.provenance === 'MODEL_MEMORY')).toBe(true);
    expect(route.medications[0]?.contraindicationExcerpts.length).toBeGreaterThan(0);
  });

  it('streams chunks from both streamExplain and streamChatReply', async () => {
    const model = makeMockTextModel('');
    const adapter = new VercelStructuredModelAdapter(
      { apiKey: 'sk-test', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
      model,
      model,
    );
    const explainChunks: string[] = [];
    for await (const delta of adapter.streamExplain(dummyAnalysis, { personaMode: 'companion' })) {
      explainChunks.push(delta);
    }
    expect(explainChunks.join('')).toBe('第一句 第二句 [E1]');

    const chatChunks: string[] = [];
    for await (const delta of adapter.streamChatReply([{ role: 'user', content: '阿莫西林饭前吃还是饭后吃' }])) {
      chatChunks.push(delta);
    }
    expect(chatChunks.join('')).toBe('第一句 第二句 [E1]');
  });
});
