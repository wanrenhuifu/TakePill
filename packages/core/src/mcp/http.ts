import type { HttpAdapter, HttpRequest, HttpResponse } from '@takepill/shared';

export const DEFAULT_API_TIMEOUT_MS = 8000;
export const MAX_EXTERNAL_RESPONSE_BYTES = 2_000_000;

export const PUBLIC_SOURCE_QUERY_ALLOWLIST: ReadonlyMap<string, readonly string[]> = new Map([
  ['https://rxnav.nlm.nih.gov/REST/rxcui.json', ['name']],
  ['https://api.fda.gov/drug/label.json', ['search', 'limit']],
  ['https://api.fda.gov/drug/event.json', ['search', 'limit']],
  ['https://api.fda.gov/drug/enforcement.json', ['sort', 'limit']],
  ['https://dailymed.nlm.nih.gov/dailymed/services/v2/spls.json', ['drug_name', 'pagesize']],
  ['https://api.ods.od.nih.gov/dsld/v9/search-filter', ['q', 'size']],
  ['https://connect.medlineplus.gov/service', ['mainSearchCriteria.v.cs', 'mainSearchCriteria.v.c', 'knowledgeResponseType']],
  ['https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi', ['db', 'term', 'retmode']],
  ['https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi', ['db', 'id', 'retmode']],
]);

/** Validates that an outbound HTTP request targets only approved read-only public pharmacology endpoints. */
export function assertApprovedPublicSourceRequest(request: HttpRequest): URL {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    throw new Error('仅支持已知公共药学数据源的只读请求');
  }
  const allowedQuery = PUBLIC_SOURCE_QUERY_ALLOWLIST.get(`${url.origin}${url.pathname}`);
  if (
    !allowedQuery ||
    url.username ||
    url.password ||
    url.hash ||
    [...url.searchParams].some(([key, value]) => !allowedQuery.includes(key) || value.length > 512 || url.searchParams.getAll(key).length > 1) ||
    (request.method !== 'GET' && request.method !== 'HEAD') ||
    request.body !== undefined
  ) {
    throw new Error('仅支持已知公共药学数据源的只读请求');
  }
  return url;
}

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

  public async getJson<T>(url: string, source: string, timeoutMs = DEFAULT_API_TIMEOUT_MS, signal?: AbortSignal): Promise<T> {
    const cached = this.cache.get(url);
    if (cached && typeof cached === 'object' && (cached as { expiresAt?: number }).expiresAt && (cached as { expiresAt: number }).expiresAt > this.now()) return (cached as { value: T }).value;
    let response: HttpResponse;
    try {
      response = await this.http.request({ url, method: 'GET', timeoutMs, ...(signal ? { signal } : {}) });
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
