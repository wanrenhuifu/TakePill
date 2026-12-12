import type { HttpAdapter, HttpResponse } from '@takepill/shared';

export const DEFAULT_API_TIMEOUT_MS = 8000;
export const MAX_EXTERNAL_RESPONSE_BYTES = 2_000_000;

export class ExternalApiError extends Error {
  public constructor(public readonly code: 'TIMEOUT' | 'HTTP' | 'INVALID_JSON' | 'OVERSIZE' | 'TRANSPORT', message: string) { super(message); }
}

export class CachedHttpJsonClient {
  private readonly cache = new Map<string, unknown>();
  public constructor(
    private readonly http: HttpAdapter,
    private readonly now: () => number = Date.now,
    private readonly ttlMs = 300_000,
    private readonly maxBytes = MAX_EXTERNAL_RESPONSE_BYTES,
  ) {}

  public async getJson<T>(url: string, source: string, timeoutMs = DEFAULT_API_TIMEOUT_MS): Promise<T> {
    const cached = this.cache.get(url);
    if (cached && typeof cached === 'object' && (cached as { expiresAt?: number }).expiresAt && (cached as { expiresAt: number }).expiresAt > this.now()) return (cached as { value: T }).value;
    let response: HttpResponse;
    try {
      response = await this.http.request({ url, method: 'GET', timeoutMs });
    } catch (error) {
      const name = error && typeof error === 'object' && 'name' in error ? String((error as { name?: unknown }).name) : '';
      const msg = error instanceof Error ? error.message : '未知传输错误';
      const isTimeout = name === 'AbortError' || name === 'TimeoutError' || /timeout|timed out/i.test(msg);
      throw new ExternalApiError(isTimeout ? 'TIMEOUT' : 'TRANSPORT', `${source} 请求失败：${msg}`);
    }
    if (response.status < 200 || response.status >= 300) throw new ExternalApiError('HTTP', `${source} 返回 HTTP ${response.status}`);
    if (response.body.byteLength > this.maxBytes) {
      throw new ExternalApiError('OVERSIZE', `${source} 响应超过 ${this.maxBytes} 字节上限`);
    }
    try {
      const value = JSON.parse(new TextDecoder().decode(response.body)) as T;
      this.cache.set(url, { value, expiresAt: this.now() + this.ttlMs });
      return value;
    } catch {
      throw new ExternalApiError('INVALID_JSON', `${source} 返回的不是有效 JSON`);
    }
  }
}
