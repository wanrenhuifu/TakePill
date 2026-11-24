import { describe, expect, it, vi } from 'vitest';
import { createByokAdapter } from '../src/index';

function mockAdapter(...outputs: (object | string | number)[]) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => {
    const output = outputs.shift();
    if (typeof output === 'number') return new Response('upstream failure', { status: output });
    return Response.json({ choices: [{ index: 0, finish_reason: 'stop', message: {
      role: 'assistant', content: typeof output === 'string' ? output : JSON.stringify(output),
    } }] });
  });
  return { fetch, adapter: createByokAdapter({ baseURL: 'https://example.test/v1', apiKey: 'test-key', model: 'reasoning' }, { fetch }) };
}

const question = '复方感冒灵和对乙酰氨基酚一起吃，一天会不会超量？';

describe('BYOK risk classification baseline', () => {
  it('sends only the current text, no tools, and parses the four-level result', async () => {
    const { adapter, fetch } = mockAdapter({ risk: 'HIGH', blocked: false, explanation: '同成分日累计可能超限。' });
    await expect(adapter.classifyRisk(question)).resolves.toEqual({ risk: 'HIGH', blocked: false, explanation: '同成分日累计可能超限。' });
    expect(fetch).toHaveBeenCalledTimes(1);
    const request = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
    expect(request.model).toBe('reasoning');
    expect(request.temperature).toBe(0);
    expect(request.response_format.type).toBe('json_object');
    expect(request.tools).toBeUndefined();
    expect(request.tool_choice).toBeUndefined();
    expect(request.messages[0].content).toContain('"LOW_SAFE"');
    expect(request.messages[0].content).toContain('UNKNOWN');
    expect(request.messages.filter(({ role }: { role: string }) => role !== 'system')).toEqual([{ role: 'user', content: question }]);
  });

  it('carries the red-line interception flag for emergency text', async () => {
    const { adapter } = mockAdapter({ risk: 'HIGH', blocked: true, explanation: '出现呼吸困难，应立即就医。' });
    await expect(adapter.classifyRisk('吃完药后喉咙发紧、呼吸困难')).resolves.toMatchObject({ risk: 'HIGH', blocked: true });
  });

  it('fails closed after three attempts when every response is invalid', async () => {
    const { adapter, fetch } = mockAdapter(
      'not-json',
      { risk: 'SAFE', blocked: false, explanation: '无效等级' },
      { risk: 'UNKNOWN', blocked: false, explanation: '多出的字段', extra: true },
      { risk: 'LOW_SAFE', blocked: false, explanation: '不应被采用' },
    );
    await expect(adapter.classifyRisk(question)).rejects.toThrow(/^RISK_CLASSIFICATION_INVALID/);
    expect(fetch).toHaveBeenCalledTimes(3);
    for (const [, init] of fetch.mock.calls) expect(init?.body).not.toContain('不应被采用');
  });

  it('retries malformed output and still returns the validated classification', async () => {
    const { adapter, fetch } = mockAdapter('not-json', { risk: 'UNKNOWN', blocked: false, explanation: '成分未收录，不能判断为安全。' });
    await expect(adapter.classifyRisk('这个中成药能和降压药一起吃吗？')).resolves.toEqual({
      risk: 'UNKNOWN', blocked: false, explanation: '成分未收录，不能判断为安全。',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
