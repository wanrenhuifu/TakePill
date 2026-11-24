import { afterEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/server';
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
      expect(await response.json()).toEqual({ ok: true, service: 'pillclear-web-edge' });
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

describe('stateless model proxy', () => {
  const target = 'https://api.deepseek.com/v1/chat/completions';
  const requestBody = { model: 'deepseek-chat', messages: [{ role: 'user', content: 'hello' }] };

  function proxyRequest(options: { target?: string; headers?: Record<string, string>; body?: string } = {}) {
    return app.request('/api/proxy', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-pillclear-target': options.target ?? target,
        ...options.headers,
      },
      body: options.body ?? JSON.stringify(requestBody),
    });
  }

  it('forwards an allowlisted request once and passes the upstream body through', async () => {
    const result = { id: 'chatcmpl-test', choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }] };
    const upstream = vi.fn<typeof fetch>(async () => Response.json(result, { headers: { 'Set-Cookie': 'leak=1' } }));
    vi.stubGlobal('fetch', upstream);
    const response = await proxyRequest({ headers: {
      Authorization: 'Bearer test-key', Accept: 'application/json', Cookie: 'leak=1', 'X-Client-Test': 'example',
    } });

    expect(upstream).toHaveBeenCalledOnce();
    const [url, init] = upstream.mock.calls[0]!;
    expect(String(url)).toBe(target);
    expect(init).toMatchObject({
      method: 'POST', credentials: 'omit', redirect: 'error', signal: expect.any(AbortSignal),
    });
    const forwarded = new Headers(init?.headers);
    expect([...forwarded.keys()].filter((name) => name === 'authorization')).toHaveLength(1);
    expect(forwarded.get('authorization')).toBe('Bearer test-key');
    expect(forwarded.get('content-type')).toBe('application/json');
    expect(forwarded.get('accept')).toBe('application/json');
    expect(forwarded.has('cookie')).toBe(false);
    expect(forwarded.has('x-client-test')).toBe(false);
    expect(forwarded.has('x-pillclear-target')).toBe(false);
    expect(JSON.parse(new TextDecoder().decode(init?.body as Uint8Array))).toEqual(requestBody);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.has('set-cookie')).toBe(false);
    expect(await response.json()).toEqual(result);
  });

  it('rejects a non-allowlisted host with 403 before contacting upstream', async () => {
    const upstream = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', upstream);
    expect((await proxyRequest({ target: 'https://evil.example/v1/chat/completions' })).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('rejects credentials, plain HTTP, and non-chat paths before contacting upstream', async () => {
    const upstream = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', upstream);
    for (const [invalidTarget, status] of [
      ['http://api.deepseek.com/v1/chat/completions', 403],
      ['https://user:pass@api.deepseek.com/v1/chat/completions', 403],
      ['https://api.deepseek.com/v1/models', 400],
      ['https://api.deepseek.com/v1/chat/completions/', 400],
      ['not-a-url', 400],
    ] as const) {
      expect((await proxyRequest({ target: invalidTarget })).status).toBe(status);
    }
    const missing = await app.request('/api/proxy', { method: 'POST', body: JSON.stringify(requestBody) });
    expect(missing.status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('allows POST alone', async () => {
    const upstream = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', upstream);
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      const response = await app.request('/api/proxy', { method });
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it('rejects an oversized request body with 413 before contacting upstream', async () => {
    const upstream = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', upstream);
    expect((await proxyRequest({ body: 'a'.repeat(2_000_001) })).status).toBe(413);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('allows an HTTP loopback target only with the explicit local opt-in and allowlist', async () => {
    const localTarget = 'http://localhost:1234/v1/chat/completions';
    const upstream = vi.fn<typeof fetch>(async () => Response.json({ ok: true }));
    vi.stubGlobal('fetch', upstream);
    vi.stubEnv('PILLCLEAR_PROXY_HOSTS', 'localhost');
    expect((await proxyRequest({ target: localTarget })).status).toBe(403);
    vi.stubEnv('PILLCLEAR_PROXY_ALLOW_LOCAL', '1');
    expect((await proxyRequest({ target: localTarget })).status).toBe(200);
    expect(upstream).toHaveBeenCalledOnce();
  });

  it('accepts additional HTTPS hosts from PILLCLEAR_PROXY_HOSTS', async () => {
    const upstream = vi.fn<typeof fetch>(async () => Response.json({ ok: true }));
    vi.stubGlobal('fetch', upstream);
    vi.stubEnv('PILLCLEAR_PROXY_HOSTS', 'models.example.test, second.example.test');
    expect((await proxyRequest({ target: 'https://models.example.test/v1/chat/completions' })).status).toBe(200);
    expect(upstream).toHaveBeenCalledOnce();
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
});
