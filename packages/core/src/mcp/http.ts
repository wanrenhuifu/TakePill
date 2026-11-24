import type { HttpAdapter, HttpResponse } from '@pillclear/shared';

export const DEFAULT_API_TIMEOUT_MS = 8000;

export class ExternalApiError extends Error {
  public constructor(public readonly code: 'TIMEOUT' | 'HTTP' | 'INVALID_JSON' | 'TRANSPORT', message: string) { super(message); }
}

export class CachedHttpJsonClient {
  private readonly cache = new Map<string, unknown>();
  public constructor(private readonly http: HttpAdapter, private readonly now: () => number = Date.now, private readonly ttlMs = 300_000) {}

  public async getJson<T>(url: string, source: string, timeoutMs = DEFAULT_API_TIMEOUT_MS): Promise<T> {
    const cached = this.cache.get(url);
    if (cached && typeof cached === 'object' && (cached as { expiresAt?: number }).expiresAt && (cached as { expiresAt: number }).expiresAt > this.now()) return (cached as { value: T }).value;
    let response: HttpResponse;
    try {
      response = await this.http.request({ url, method: 'GET', timeoutMs });
    } catch (error) {
      throw new ExternalApiError('TRANSPORT', `${source} 请求失败：${error instanceof Error ? error.message : '未知传输错误'}`);
    }
    if (response.status < 200 || response.status >= 300) throw new ExternalApiError('HTTP', `${source} 返回 HTTP ${response.status}`);
    try {
      const value = JSON.parse(new TextDecoder().decode(response.body)) as T;
      this.cache.set(url, { value, expiresAt: this.now() + this.ttlMs });
      return value;
    } catch {
      throw new ExternalApiError('INVALID_JSON', `${source} 返回的不是有效 JSON`);
    }
  }
}
