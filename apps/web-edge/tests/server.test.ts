import { afterEach, describe, expect, it, vi } from 'vitest';
import { OFFICIAL_PROXY_HOSTS } from '@takepill/shared';
import { app, officialProxyEndpoints } from '../src/server';
import worker from '../src/worker';
import vercelHealth from '../api/health';
import vercelLabel from '../api/knowledge/openfda/label';

const label = 'http://localhost/api/knowledge/openfda/label';
const valid = `${label}?ingredient=acetaminophen&limit=2`;
const jsonHeaders = { 'Content-Type': 'application/json' };
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('public OpenFDA label route', () => {
  it('serves the application and platform health entry points', async () => {
    for (const [handler, path] of [[worker, '/health'], [vercelHealth, '/api/health']] as const) {
      const response = await handler.fetch(new Request(`http://localhost${path}`));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, service: 'takepill-web-edge' });
    }
  });

  it('builds the fixed query without forwarding caller headers or upstream cookies', async () => {
    const result = { results: [{ active_ingredient: ['Acetaminophen'] }] };
    const upstream = vi.fn(async () => Response.json(result, { headers: { 'Set-Cookie': 'test=1' } }));
    vi.stubGlobal('fetch', upstream);
    const response = await vercelLabel.fetch(new Request(valid, { headers: { 'X-Client-Test': 'example' } }));
    expect(upstream).toHaveBeenCalledOnce();
    expect(upstream).toHaveBeenCalledWith(
      new URL('https://api.fda.gov/drug/label.json?search=openfda.substance_name%3A%22ACETAMINOPHEN%22&limit=2'),
      { method: 'GET', headers: { Accept: 'application/json' }, credentials: 'omit', redirect: 'error', signal: expect.any(AbortSignal) },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.has('Set-Cookie')).toBe(false);
    expect(await response.json()).toEqual(result);
  });

  it('validates public query options and rejects credentials before contacting the source', async () => {
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    for (const query of ['', '?ingredient=example', '?ingredient=acetaminophen&limit=4',
      '?ingredient=acetaminophen&limit=1&limit=2', '?ingredient=acetaminophen&unexpected=example']) {
      expect((await app.request(`${label}${query}`)).status).toBe(400);
    }
    for (const headers of [new Headers({ Authorization: 'Bearer test' }), new Headers({ Cookie: 'test=1' }),
      new Headers({ 'X-API-Key': 'test' }), new Headers({ 'Content-Length': '4' })]) {
      expect((await app.request(valid, { headers })).status).toBe(400);
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it('allows GET alone and does not expose the retired endpoint', async () => {
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    for (const method of ['HEAD', 'POST', 'OPTIONS']) {
      const response = await app.request(valid, { method });
      expect(response.status).toBe(405);
      expect(response.headers.get('Allow')).toBe('GET');
    }
    expect((await app.request('http://localhost/api/proxy/openai-compatible', { method: 'POST' })).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('fails closed on redirects, outages, and unsuitable response types', async () => {
    const upstream = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302 }))
      .mockRejectedValueOnce(new Error('upstream detail'))
      .mockResolvedValueOnce(new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }));
    vi.stubGlobal('fetch', upstream);
    for (let i = 0; i < 3; i++) {
      const response = await app.request(valid);
      expect(response.status).toBe(502);
      expect(await response.text()).not.toContain('upstream detail');
    }
    expect(upstream).toHaveBeenCalledTimes(3);
  });

  it('enforces the response size cap even without a length header', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(5_000_001)); }, cancel });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { headers: jsonHeaders })));
    expect((await app.request(valid)).status).toBe(502);
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe('stateless multi-provider model proxy', () => {
  const target = 'https://api.deepseek.com/v1/chat/completions';
  const requestBody = { model: 'deepseek-chat', messages: [{ role: 'user', content: 'hello' }] };

  function proxyRequest(options: { target?: string; headers?: Record<string, string>; body?: string } = {}) {
    return app.request('/api/proxy', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-takepill-target': options.target ?? target,
        ...options.headers,
      },
      body: options.body ?? JSON.stringify(requestBody),
    });
  }

  it.each([
    ['OpenAI chat', 'https://api.openai.com/v1/chat/completions', { Authorization: 'Bearer sk-openai' }],
    ['OpenAI responses', 'https://api.openai.com/v1/responses', { Authorization: 'Bearer sk-openai' }],
    ['Anthropic messages', 'https://api.anthropic.com/v1/messages', { 'x-api-key': 'sk-ant', 'anthropic-version': '2023-06-01' }],
    ['Google generateContent', 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', { 'x-goog-api-key': 'AIza-key' }],
    ['Google streamGenerateContent', 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse', { 'x-goog-api-key': 'AIza-key' }],
    ['DeepSeek', 'https://api.deepseek.com/v1/chat/completions', { Authorization: 'Bearer sk-ds' }],
    ['Qwen DashScope', 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', { Authorization: 'Bearer sk-qwen' }],
    ['Zhipu GLM', 'https://open.bigmodel.cn/api/paas/v4/chat/completions', { Authorization: 'Bearer sk-zhipu' }],
    ['Moonshot Kimi', 'https://api.moonshot.cn/v1/chat/completions', { Authorization: 'Bearer sk-moonshot' }],
    ['SiliconFlow', 'https://api.siliconflow.cn/v1/chat/completions', { Authorization: 'Bearer sk-sf' }],
  ] as const)('allows %s and forwards only allowlisted auth headers', async (_name, officialTarget, authHeaders) => {
    const result = { ok: true };
    const upstream = vi.fn<typeof fetch>(async () => Response.json(result, { headers: { 'Set-Cookie': 'leak=1' } }));
    vi.stubGlobal('fetch', upstream);

    const response = await proxyRequest({
      target: officialTarget,
      headers: {
        ...authHeaders,
        Accept: 'application/json',
        Cookie: 'leak=1',
        'X-Client-Test': 'example',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
    });

    expect(upstream).toHaveBeenCalledOnce();
    const [url, init] = upstream.mock.calls[0]!;
    expect(String(url)).toBe(officialTarget);
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error', signal: expect.any(AbortSignal) });

    const forwarded = new Headers(init?.headers);
    for (const [k, v] of Object.entries(authHeaders)) {
      expect(forwarded.get(k)).toBe(v);
    }
    expect(forwarded.get('content-type')).toBe('application/json');
    expect(forwarded.get('accept')).toBe('application/json');
    expect(forwarded.has('cookie')).toBe(false);
    expect(forwarded.has('x-client-test')).toBe(false);
    expect(forwarded.has('x-takepill-target')).toBe(false);
    expect(forwarded.has('anthropic-dangerous-direct-browser-access')).toBe(false);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.has('set-cookie')).toBe(false);
    expect(await response.json()).toEqual(result);
  });

  it('rejects non-allowlisted hosts, subdomains, IPs, localhost, plain HTTP, and URL query keys with 403', async () => {
    const upstream = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', upstream);

    const blockedTargets = [
      'https://evil.example/v1/chat/completions',
      'https://api.openai.com.evil.com/v1/chat/completions',
      'https://sub.api.openai.com/v1/chat/completions',
      'https://openrouter.ai/api/v1/chat/completions',
      'https://api.groq.com/openai/v1/chat/completions',
      'https://127.0.0.1/v1/chat/completions',
      'https://8.8.8.8/v1/chat/completions',
      'https://192.168.1.10/v1/chat/completions',
      'https://[::1]/v1/chat/completions',
      'https://localhost/v1/chat/completions',
      'http://localhost:11434/v1/chat/completions',
      'http://api.deepseek.com/v1/chat/completions',
      'http://api.openai.com/v1/chat/completions',
      'https://user:pass@api.deepseek.com/v1/chat/completions',
      'https://api.openai.com:8443/v1/chat/completions',
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=AIzaLeak',
      'https://api.openai.com/v1/chat/completions?api_key=sk-leak',
    ];

    for (const blockedTarget of blockedTargets) {
      const response = await proxyRequest({ target: blockedTarget });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'PROXY_BLOCKED' });
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it('rejects invalid paths and malformed targets with 400 before contacting upstream', async () => {
    const upstream = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', upstream);
    for (const invalidTarget of [
      'https://api.deepseek.com/v1/models',
      'https://api.deepseek.com/v1/chat/completions/',
      'https://api.openai.com/v1/../dashboard',
      'not-a-url',
      'https://api.openai.com/v1/chat/completions#frag',
    ]) {
      expect((await proxyRequest({ target: invalidTarget })).status).toBe(400);
    }
    const missing = await app.request('/api/proxy', { method: 'POST', body: JSON.stringify(requestBody) });
    expect(missing.status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('handles OPTIONS preflight and rejects GET/HEAD with 405', async () => {
    const upstream = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', upstream);

    const preflight = await app.request('http://localhost/api/proxy', {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost', 'Access-Control-Request-Method': 'POST' },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('allow')).toBe('POST, OPTIONS');
    expect(preflight.headers.get('access-control-allow-origin')).toBe('http://localhost');
    expect(preflight.headers.get('access-control-allow-methods')).toBe('POST, OPTIONS');
    expect(preflight.headers.get('access-control-allow-headers')).toContain('x-goog-api-key');
    expect(preflight.headers.get('access-control-allow-headers')).toContain('x-api-key');
    expect(preflight.headers.get('access-control-allow-headers')).toContain('anthropic-version');

    const crossSitePreflight = await app.request('https://takepill.pages.dev/api/proxy', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' },
    });
    expect(crossSitePreflight.status).toBe(204);
    expect(crossSitePreflight.headers.has('access-control-allow-origin')).toBe(false);

    for (const method of ['GET', 'HEAD']) {
      const response = await app.request('/api/proxy', { method });
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST, OPTIONS');
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it('streams SSE responses incrementally without full buffering', async () => {
    const encoder = new TextEncoder();
    let emitSecond!: () => void;
    const secondReady = new Promise<void>((resolve) => { emitSecond = resolve; });
    const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
      async start(controller) {
        controller.enqueue(encoder.encode('data: {"chunk":1}\n\n'));
        await secondReady;
        controller.enqueue(encoder.encode('data: {"chunk":2}\n\n'));
        controller.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Set-Cookie': 'leak=1' },
    })));

    const response = await proxyRequest();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.has('set-cookie')).toBe(false);

    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe('data: {"chunk":1}\n\n');
    emitSecond();
    const second = await reader.read();
    expect(new TextDecoder().decode(second.value)).toBe('data: {"chunk":2}\n\n');
    expect((await reader.read()).done).toBe(true);
  });

  it('rejects an oversized request body with 413 before contacting upstream', async () => {
    const upstream = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', upstream);
    expect((await proxyRequest({ body: 'a'.repeat(2_000_001) })).status).toBe(413);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('caps upstream response bodies without buffering beyond the limit', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(5_000_001)); }, cancel });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { headers: jsonHeaders })));
    expect((await proxyRequest()).status).toBe(502);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('fails closed without leaking upstream failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('upstream detail'); }));
    const response = await proxyRequest();
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('upstream detail');
  });

  it('does not log requests, responses, bodies, or keys', async () => {
    const spies = [
      vi.spyOn(console, 'log'), vi.spyOn(console, 'info'), vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'), vi.spyOn(console, 'debug'),
    ];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ ok: true })));
    await proxyRequest({ headers: { Authorization: 'Bearer super-secret-key' } });
    await proxyRequest({ target: 'https://evil.example/v1/chat/completions' });
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it('returns 400 with CORS headers on malformed percent-encoded target paths', async () => {
    const response = await app.request('http://localhost/api/proxy', {
      method: 'POST',
      headers: {
        Origin: 'http://localhost',
        'Content-Type': 'application/json',
        'x-takepill-target': 'https://api.openai.com/v1/%E0%A4%A',
      },
      body: JSON.stringify(requestBody),
    });
    expect(response.status).toBe(400);
    expect(response.headers.get('access-control-allow-origin')).toBe('http://localhost');
  });

  it('keeps officialProxyEndpoints hosts in parity with @takepill/shared OFFICIAL_PROXY_HOSTS', () => {
    expect([...officialProxyEndpoints.keys()].sort()).toEqual([...OFFICIAL_PROXY_HOSTS].sort());
  });
});
