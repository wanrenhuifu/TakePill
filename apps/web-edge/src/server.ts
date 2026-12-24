import { Hono } from 'hono';

const labelUrl = 'https://api.fda.gov/drug/label.json';
const publicIngredients = new Set(['acetaminophen', 'atorvastatin', 'ibuprofen', 'levothyroxine']);
const maxResponseBytes = 5_000_000;
const responseHeaders = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

// Hardcoded official API hostname allowlist and permitted endpoint paths.
// Never accept arbitrary proxy hosts or local/private targets from headers or env.
export const officialProxyEndpoints: ReadonlyMap<string, RegExp> = new Map([
  ['api.openai.com', /^\/v1\/(?:chat\/completions|responses)$/],
  ['api.anthropic.com', /^\/v1\/messages$/],
  ['generativelanguage.googleapis.com', /^\/v1(?:beta)?\/models\/[A-Za-z0-9._-]+:(?:generateContent|streamGenerateContent)$/],
  ['api.deepseek.com', /^\/(?:v1\/)?chat\/completions$/],
  ['dashscope.aliyuncs.com', /^\/compatible-mode\/v1\/chat\/completions$/],
  ['open.bigmodel.cn', /^\/api\/paas\/v4\/chat\/completions$/],
  ['api.moonshot.cn', /^\/v1\/chat\/completions$/],
  ['api.siliconflow.cn', /^\/v1\/chat\/completions$/],
]);

const allowedProxyRequestHeaders = [
  'authorization',
  'x-api-key',
  'anthropic-version',
  'x-goog-api-key',
  'content-type',
  'accept',
] as const;

const maxProxyRequestBytes = 2_000_000;
const maxProxyResponseBytes = 5_000_000;

function hostKey(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
}

function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

function isIpLiteral(host: string): boolean {
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return true;
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return true;
  return host.includes(':');
}

function ipv6Groups(host: string): number[] | null {
  const halves = host.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = 8 - left.length - right.length;
  if (halves.length === 1 ? left.length !== 8 : fill < 1) return null;
  const groups = [...left, ...Array<string>(Math.max(0, fill)).fill('0'), ...right];
  const values = groups.map((group) => (/^[0-9a-f]{1,4}$/i.test(group) ? Number.parseInt(group, 16) : Number.NaN));
  return values.every((value) => !Number.isNaN(value)) ? values : null;
}

function isPrivateIpv4(first: number, second: number): boolean {
  return first === 0 || first === 10 || first === 127 || (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168);
}

function isPrivateOrLocalHost(host: string): boolean {
  if (isLoopbackHost(host) || host === 'local' || host.endsWith('.local') || host.endsWith('.internal')) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) return isPrivateIpv4(Number(ipv4[1]), Number(ipv4[2]));
  if (!host.includes(':')) return false;

  const groups = ipv6Groups(host);
  if (!groups) return true;
  const first = groups[0]!;
  const allZero = groups.every((value) => value === 0);
  const loopback = groups.slice(0, 7).every((value) => value === 0) && groups[7] === 1;
  const uniqueLocal = (first & 0xfe00) === 0xfc00;
  const linkLocal = (first & 0xffc0) === 0xfe80;
  if (allZero || loopback || uniqueLocal || linkLocal) return true;

  if (groups.slice(0, 5).every((value) => value === 0) && groups[5] === 0xffff) {
    return isPrivateIpv4(groups[6]! >> 8, groups[6]! & 0xff);
  }
  return false;
}

function hasKeyQueryParam(url: URL): boolean {
  for (const key of url.searchParams.keys()) {
    if (/^(?:key|api[_-]?key|apikey|access[_-]?token|token)$/i.test(key.trim())) {
      return true;
    }
  }
  return false;
}

function hasAllowedProxyQuery(host: string, url: URL): boolean {
  if (!url.search) return true;
  if (host === 'generativelanguage.googleapis.com' && url.pathname.endsWith(':streamGenerateContent')) {
    const entries = [...url.searchParams.entries()];
    return entries.length === 1 && entries[0]![0] === 'alt' && entries[0]![1] === 'sse';
  }
  return false;
}

function isSameOrLocalOrigin(originHeader: string, requestUrl: string): string | null {
  try {
    const origin = new URL(originHeader);
    const req = new URL(requestUrl);
    if (origin.origin === req.origin) return origin.origin;
    if (isLoopbackHost(hostKey(origin.hostname)) && isLoopbackHost(hostKey(req.hostname))) {
      return origin.origin;
    }
  } catch {
    return null;
  }
  return null;
}

function declaresOversize(value: string | null, limit: number): boolean {
  if (value === null) return false;
  const length = Number(value);
  return Number.isFinite(length) && length > limit;
}

async function readLimited(stream: ReadableStream<Uint8Array<ArrayBuffer>>, limit: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(new Uint8Array(value));
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function createBoundedSseStream(
  source: ReadableStream<Uint8Array<ArrayBuffer>>,
  limit: number,
): ReadableStream<Uint8Array<ArrayBuffer>> {
  const reader = source.getReader();
  let total = 0;
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      let chunk: ReadableStreamReadResult<Uint8Array<ArrayBuffer>>;
      try {
        chunk = await reader.read();
      } catch (error) {
        reader.releaseLock();
        controller.error(error);
        return;
      }
      const { done, value } = chunk;
      if (done) {
        reader.releaseLock();
        controller.close();
        return;
      }
      total += value.byteLength;
      if (total > limit) {
        try {
          await reader.cancel();
        } finally {
          reader.releaseLock();
        }
        controller.error(new Error('模型服务响应过大'));
        return;
      }
      controller.enqueue(value);
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } finally {
        reader.releaseLock();
      }
    },
  });
}

export const app = new Hono();
app.onError((_error, context) => context.json({ error: '服务暂不可用' }, 500, responseHeaders));
app.on('GET', ['/health', '/api/health'], (context) => context.json({ ok: true, service: 'takepill-web-edge' }));

app.all('/api/knowledge/openfda/label', async (context) => {
  // Hono also dispatches HEAD to GET handlers, so inspect the original method.
  const { raw: request } = context.req;
  if (request.method !== 'GET') {
    return context.json({ error: '仅支持 GET' }, 405, { ...responseHeaders, Allow: 'GET' });
  }
  if (request.body !== null || ['authorization', 'proxy-authorization', 'cookie', 'x-api-key', 'transfer-encoding']
    .some((name) => request.headers.has(name)) || !['0', null].includes(request.headers.get('content-length'))) {
    return context.json({ error: '公开资料查询不接受请求正文或凭据' }, 400, responseHeaders);
  }

  const { search, searchParams } = new URL(request.url);
  const ingredient = searchParams.get('ingredient');
  const limit = searchParams.get('limit') ?? '1';
  if (search.length > 100 || [...searchParams.keys()].some((key) => key !== 'ingredient' && key !== 'limit')
    || searchParams.getAll('ingredient').length !== 1 || searchParams.getAll('limit').length > 1
    || !ingredient || !publicIngredients.has(ingredient) || !/^[1-3]$/.test(limit)) {
    return context.json({ error: '无效的公开成分或查询参数' }, 400, responseHeaders);
  }

  const upstreamUrl = new URL(labelUrl);
  upstreamUrl.searchParams.set('search', `openfda.substance_name:"${ingredient.toUpperCase()}"`);
  upstreamUrl.searchParams.set('limit', limit);
  try {
    const upstream = await fetch(upstreamUrl, {
      method: 'GET', headers: { Accept: 'application/json' }, credentials: 'omit',
      redirect: 'error', signal: AbortSignal.timeout(8_000),
    });
    if (!upstream.ok || !/^application\/json(?:\s*;|$)/i.test(upstream.headers.get('content-type') ?? '')
      || Number(upstream.headers.get('content-length')) > maxResponseBytes || !upstream.body) {
      await upstream.body?.cancel();
      return context.json({ error: '公开资料服务返回不可用响应' }, 502, responseHeaders);
    }

    const reader = upstream.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxResponseBytes) {
          await reader.cancel();
          return context.json({ error: '公开资料响应过大' }, 502, responseHeaders);
        }
        chunks.push(new Uint8Array(value));
      }
    } finally {
      reader.releaseLock();
    }
    return new Response(new Blob(chunks), { headers: { ...responseHeaders, 'Content-Type': 'application/json' } });
  } catch {
    return context.json({ error: '暂时无法获取公开资料' }, 502, responseHeaders);
  }
});

app.all('/api/proxy', async (context) => {
  const { raw: request } = context.req;
  const originHeader = request.headers.get('origin');
  const corsOrigin = originHeader ? isSameOrLocalOrigin(originHeader, request.url) : null;
  const corsHeaders: Record<string, string> = corsOrigin
    ? { 'Access-Control-Allow-Origin': corsOrigin, Vary: 'Origin' }
    : {};

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...responseHeaders,
        ...corsHeaders,
        Allow: 'POST, OPTIONS',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, x-api-key, anthropic-version, x-goog-api-key, x-takepill-target',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  if (request.method !== 'POST') {
    return context.json({ error: '仅支持 POST' }, 405, { ...responseHeaders, ...corsHeaders, Allow: 'POST, OPTIONS' });
  }

  const rawTarget = request.headers.get('x-takepill-target');
  if (!rawTarget) return context.json({ error: '缺少转发目标' }, 400, { ...responseHeaders, ...corsHeaders });
  let target: URL;
  try {
    target = new URL(rawTarget);
  } catch {
    return context.json({ error: '无效的转发目标' }, 400, { ...responseHeaders, ...corsHeaders });
  }
  if (target.hash) return context.json({ error: '无效的转发目标' }, 400, { ...responseHeaders, ...corsHeaders });
  if (target.username || target.password) {
    return context.json({ error: '转发目标不能包含凭据', code: 'PROXY_BLOCKED' }, 403, { ...responseHeaders, ...corsHeaders });
  }
  if (target.protocol !== 'https:') {
    return context.json({ error: '仅允许 HTTPS 转发目标', code: 'PROXY_BLOCKED' }, 403, { ...responseHeaders, ...corsHeaders });
  }
  if (target.port !== '') {
    return context.json({ error: '不允许指定非标准端口', code: 'PROXY_BLOCKED' }, 403, { ...responseHeaders, ...corsHeaders });
  }

  const host = hostKey(target.hostname);
  if (isIpLiteral(host) || isPrivateOrLocalHost(host)) {
    return context.json({ error: '不允许转发到 IP、内网或本机地址', code: 'PROXY_BLOCKED' }, 403, { ...responseHeaders, ...corsHeaders });
  }
  const pathPattern = officialProxyEndpoints.get(host);
  if (!pathPattern) {
    return context.json({ error: '转发目标不在允许列表', code: 'PROXY_BLOCKED' }, 403, { ...responseHeaders, ...corsHeaders });
  }
  if (hasKeyQueryParam(target) || !hasAllowedProxyQuery(host, target)) {
    return context.json({ error: '不允许在 URL 查询参数中携带密钥或未授权参数', code: 'PROXY_BLOCKED' }, 403, { ...responseHeaders, ...corsHeaders });
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(target.pathname);
  } catch {
    return context.json({ error: '转发目标路径无效' }, 400, { ...responseHeaders, ...corsHeaders });
  }
  if (decodedPath.includes('..') || decodedPath.includes('\\') || !pathPattern.test(target.pathname)) {
    return context.json({ error: '转发目标路径无效' }, 400, { ...responseHeaders, ...corsHeaders });
  }

  if (declaresOversize(request.headers.get('content-length'), maxProxyRequestBytes)) {
    return context.json({ error: '请求正文过大' }, 413, { ...responseHeaders, ...corsHeaders });
  }
  let body: Uint8Array<ArrayBuffer> | null;
  try {
    body = request.body ? await readLimited(request.body, maxProxyRequestBytes) : new Uint8Array(0);
  } catch {
    return context.json({ error: '无法读取请求正文' }, 400, { ...responseHeaders, ...corsHeaders });
  }
  if (!body) return context.json({ error: '请求正文过大' }, 413, { ...responseHeaders, ...corsHeaders });

  const headers = new Headers();
  for (const name of allowedProxyRequestHeaders) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }

  try {
    const upstream = await fetch(target, {
      method: 'POST',
      headers,
      body,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(60_000),
    });
    if (declaresOversize(upstream.headers.get('content-length'), maxProxyResponseBytes)) {
      await upstream.body?.cancel();
      return context.json({ error: '模型服务响应过大' }, 502, { ...responseHeaders, ...corsHeaders });
    }

    const contentType = upstream.headers.get('content-type');
    const status = upstream.status;
    const noBodyStatus = status === 204 || status === 205 || status === 304;
    const isEventStream = Boolean(contentType && /^text\/event-stream(?:\s*;|$)/i.test(contentType));

    if (isEventStream && !noBodyStatus && upstream.body) {
      return new Response(createBoundedSseStream(upstream.body, maxProxyResponseBytes), {
        status,
        headers: {
          ...responseHeaders,
          ...corsHeaders,
          'Content-Type': contentType!,
          'Cache-Control': 'no-cache, no-store',
        },
      });
    }

    const responseBody = upstream.body ? await readLimited(upstream.body, maxProxyResponseBytes) : new Uint8Array(0);
    if (!responseBody) return context.json({ error: '模型服务响应过大' }, 502, { ...responseHeaders, ...corsHeaders });
    return new Response(noBodyStatus || responseBody.byteLength === 0 ? null : responseBody, {
      status,
      headers: {
        ...responseHeaders,
        ...corsHeaders,
        ...(contentType ? { 'Content-Type': contentType } : {}),
      },
    });
  } catch {
    return context.json({ error: '暂时无法连接模型服务' }, 502, { ...responseHeaders, ...corsHeaders });
  }
});
