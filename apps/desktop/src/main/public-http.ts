import { assertApprovedPublicSourceRequest, MAX_EXTERNAL_RESPONSE_BYTES } from '@takepill/core';
import { PublicHttpIpcRequestSchema, type PublicHttpIpcResponse } from '../shared/ipc';

export async function executeApprovedPublicHttp(
  rawRequest: unknown,
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<PublicHttpIpcResponse> {
  const request = PublicHttpIpcRequestSchema.parse(rawRequest);
  const url = assertApprovedPublicSourceRequest(request);

  const response = await fetchFn(url.href, {
    method: request.method,
    headers: { Accept: 'application/json' },
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(request.timeoutMs),
  });

  const headers = Object.fromEntries(response.headers.entries());
  if (!response.ok || request.method === 'HEAD' || !response.body) {
    await response.body?.cancel();
    return { status: response.status, headers, body: new Uint8Array() };
  }

  const contentType = headers['content-type'] ?? '';
  const contentLength = Number(headers['content-length']);
  if (!/^application\/json(?:\s*;|$)/i.test(contentType) || contentLength > MAX_EXTERNAL_RESPONSE_BYTES) {
    await response.body.cancel();
    throw new Error('公共资料响应不是 JSON 或超出大小限制。');
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_EXTERNAL_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error('公共资料响应超出大小限制。');
      }
      chunks.push(value);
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
  return { status: response.status, headers, body };
}
