import { EncryptedSyncEnvelopeSchema } from '@takepill/shared';
import { WebDavIpcRequestSchema, type WebDavIpcResponse } from '../shared/ipc';

const MAX_WEBDAV_RESPONSE_BYTES = 10 * 1024 * 1024;
const DEFAULT_WEBDAV_TIMEOUT_MS = 15_000;

function validateWebDavUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new Error('WebDAV 地址不是有效的 URL。');
  }
  let decodedPath = url.pathname;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    throw new Error('WebDAV 地址路径编码无效。');
  }
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(isLoopback && url.protocol === 'http:')) {
    throw new Error('WebDAV 地址必须使用 HTTPS（本机测试允许 localhost/127.0.0.1 HTTP）。');
  }
  if (url.username || url.password) {
    throw new Error('禁止在 WebDAV URL 中直接嵌入账号或密码。');
  }
  if (url.search || url.hash) {
    throw new Error('WebDAV 地址不能包含查询参数或锚点。');
  }
  if (/(?:^|\/)api\/proxy(?:\/|$)/i.test(decodedPath)) {
    throw new Error('WebDAV 同步必须直连网盘，不能经过代理路径。');
  }
  return url;
}

export async function executeEncryptedWebDavRequest(
  rawRequest: unknown,
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<WebDavIpcResponse> {
  const request = WebDavIpcRequestSchema.parse(rawRequest);
  const url = validateWebDavUrl(request.url);

  let validatedBody: string | undefined;
  if (request.method === 'PUT') {
    if (!request.body) {
      throw new Error('WebDAV 上传请求缺少加密信封正文。');
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(request.body);
    } catch {
      throw new Error('桌面端仅允许上传合法的端到端加密信封 JSON。');
    }
    const envelope = EncryptedSyncEnvelopeSchema.parse(parsedJson);
    validatedBody = JSON.stringify(envelope, null, 2);
  }

  const headers: Record<string, string> = {};
  if (request.authorization) {
    headers.Authorization = request.authorization;
  }
  if (request.method === 'PUT') {
    headers['Content-Type'] = 'application/json; charset=utf-8';
  } else {
    headers.Accept = 'application/json';
  }

  const response = await fetchFn(url.href, {
    method: request.method,
    headers,
    ...(validatedBody !== undefined ? { body: validatedBody } : {}),
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(request.timeoutMs ?? DEFAULT_WEBDAV_TIMEOUT_MS),
  });

  const outHeaders: Record<string, string> = {};
  const etag = response.headers.get('etag');
  const contentType = response.headers.get('content-type');
  if (etag) outHeaders.etag = etag;
  if (contentType) outHeaders['content-type'] = contentType;

  if (!response.body) {
    return { status: response.status, headers: outHeaders, bodyText: '' };
  }

  const contentLength = Number(response.headers.get('content-length'));
  if (contentLength > MAX_WEBDAV_RESPONSE_BYTES) {
    await response.body.cancel();
    throw new Error('WebDAV 响应超过大小上限。');
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_WEBDAV_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error('WebDAV 响应超过大小上限。');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    status: response.status,
    headers: outHeaders,
    bodyText: new TextDecoder().decode(bytes),
  };
}
