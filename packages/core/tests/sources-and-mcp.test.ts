import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { FAERS_LIMITATION, type HttpAdapter, type HttpRequest } from '@takepill/shared';
import {
  CachedHttpJsonClient,
  createCompositeSourceEvidenceAdapter,
  createEvidenceAssembler,
  createMcpSourceEvidenceAdapter,
  createPublicSourceEvidenceAdapter,
  probeMcpEndpoint,
  readBoundedJsonRpcResponse,
  sanitizeUntrustedText,
} from '../src/index';

const encoder = new TextEncoder();
const fixture = async (name: string) => readFile(new URL(`../../../fixtures/api-samples/${name}`, import.meta.url), 'utf8');

function jsonResponse(payload: unknown, status = 200) {
  return { status, headers: { 'content-type': 'application/json' }, body: encoder.encode(typeof payload === 'string' ? payload : JSON.stringify(payload)) };
}

describe('C1 public source evidence & MCP adapter', () => {
  it('parses real public API fixtures into validated evidence and assigns unique sequential IDs', async () => {
    const [rxnormJson, labelJson, recallJson, dailymedJson] = await Promise.all([
      fixture('rxnorm-acetaminophen.json'),
      fixture('openfda-acetaminophen-label.json'),
      fixture('openfda-latest-drug-recall.json'),
      fixture('dailymed-spls.json'),
    ]);

    const requests: HttpRequest[] = [];
    const http: HttpAdapter = {
      async request(req) {
        requests.push(req);
        if (req.url.includes('rxnav.nlm.nih.gov')) return jsonResponse(rxnormJson);
        if (req.url.includes('api.fda.gov/drug/label.json')) return jsonResponse(labelJson);
        if (req.url.includes('api.fda.gov/drug/enforcement.json')) return jsonResponse(recallJson);
        if (req.url.includes('api.fda.gov/drug/event.json')) {
          return jsonResponse({ meta: { results: { total: 42 } }, results: [{ safetyreportid: '1001', patient: { reaction: [{ reactionmeddrapt: 'Nausea' }] } }] });
        }
        if (req.url.includes('dailymed.nlm.nih.gov')) return jsonResponse(dailymedJson);
        if (req.url.includes('api.ods.od.nih.gov/dsld/v9')) {
          return jsonResponse({ hits: { total: { value: 1 }, hits: [{ _id: 'dsld-1', _source: { fullName: 'Sample Supplement', productType: 'Dietary Supplement', allIngredients: 'Acetaminophen 0mg <script>alert(1)</script>', offMarket: false } }] } });
        }
        if (req.url.includes('connect.medlineplus.gov')) {
          return jsonResponse({ feed: { entry: [{ title: { _value: 'Acetaminophen' }, link: [{ href: 'https://medlineplus.gov/druginfo/meds/a681004.html' }], summary: { _value: '<b>Pain reliever</b> summary.' } }] } });
        }
        if (req.url.includes('esearch.fcgi')) return jsonResponse({ esearchresult: { idlist: ['501922'] } });
        if (req.url.includes('esummary.fcgi')) return jsonResponse({ result: { '501922': { title: 'Acetaminophen LactMed Monograph' } } });
        throw new Error('unexpected URL');
      },
    };

    const adapter = createPublicSourceEvidenceAdapter(new CachedHttpJsonClient(http), { now: () => '2026-12-04T00:00:00Z' });
    const result = await adapter.query({ ingredient: 'acetaminophen', includeLactation: true, authorized: true });

    expect(requests.every((req) => !req.url.includes('member-'))).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(result.sourceStatuses.every((row) => row.status === 'OK' || row.status === 'NO_MATCH')).toBe(true);
    const faers = result.evidence.find((item) => item.source === 'OPENFDA_FAERS');
    expect(faers && 'limitation' in faers ? faers.limitation : undefined).toBe(FAERS_LIMITATION);
    const dsld = result.evidence.find((item) => item.source === 'NIH_DSLD');
    expect(dsld?.excerpt).not.toContain('<script>');

    const assembler = createEvidenceAssembler({
      items: [{ id: 'E1', source: 'LOCAL_RULE', title: '本地规则', excerpt: '本地摘录', sourceReference: 'local:1' }],
    });
    const ids = assembler.addMany(result.evidence);
    expect(ids[0]).toBe('E2');
    const pack = assembler.pack();
    expect(new Set(pack.items.map((item) => item.id)).size).toBe(pack.items.length);
  });

  it('degrades gracefully with explicit warnings on timeouts, invalid JSON, oversize payloads, and unavailable sources', async () => {
    const http: HttpAdapter = {
      async request(req) {
        if (req.url.includes('rxnav.nlm.nih.gov')) {
          const timeout = new Error('The operation timed out');
          timeout.name = 'TimeoutError';
          throw timeout;
        }
        if (req.url.includes('api.fda.gov/drug/label.json')) return jsonResponse('not-json');
        if (req.url.includes('api.fda.gov/drug/event.json')) return { status: 200, headers: {}, body: new Uint8Array(2_000_001) };
        if (req.url.includes('dailymed.nlm.nih.gov')) throw new Error('仅支持已知公共药学数据源的只读请求');
        return jsonResponse({}, 503);
      },
    };
    const adapter = createPublicSourceEvidenceAdapter(new CachedHttpJsonClient(http));
    const result = await adapter.query({
      ingredient: 'warfarin',
      sources: ['RXNORM', 'OPENFDA_LABEL', 'OPENFDA_FAERS', 'DAILYMED', 'MEDLINEPLUS', 'LACTMED'],
      includeLactation: false,
      authorized: true,
    });
    expect(result.sourceStatuses).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'RXNORM', status: 'FAILED' }),
      expect.objectContaining({ source: 'OPENFDA_LABEL', status: 'FAILED' }),
      expect.objectContaining({ source: 'OPENFDA_FAERS', status: 'FAILED' }),
      expect.objectContaining({ source: 'DAILYMED', status: 'UNAVAILABLE' }),
      expect.objectContaining({ source: 'MEDLINEPLUS', status: 'UNAVAILABLE' }),
      expect.objectContaining({ source: 'LACTMED', status: 'SKIPPED' }),
    ]));
    expect(result.warnings.some((w) => w.includes('TIMEOUT'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('INVALID_JSON'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('OVERSIZE'))).toBe(true);
  });

  it('queries Streamable HTTP MCP with minimal ingredient payload only and isolates disconnects', async () => {
    const calls: { method: string; body: string; headers: Headers }[] = [];
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body)) as { id?: number; method: string };
      calls.push({ method: parsed.method, body: String(init?.body), headers: new Headers(init?.headers) });
      if (parsed.method === 'initialize') {
        return new Response(JSON.stringify({
          jsonrpc: '2.0', id: parsed.id,
          result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'drug-mcp', version: '1.0' } },
        }), { headers: { 'Content-Type': 'application/json', 'mcp-session-id': 'sess-42' } });
      }
      if (parsed.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (parsed.method === 'tools/list') {
        return Response.json({
          jsonrpc: '2.0', id: parsed.id,
          result: { tools: [{ name: 'lookup_drug_evidence', inputSchema: { type: 'object' } }] },
        });
      }
      if (parsed.method === 'tools/call') {
        return new Response(
          `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: { content: [{ type: 'text', text: '<p>肝毒性监测参考</p>' }] } })}\n\n`,
          { headers: { 'Content-Type': 'text/event-stream' } },
        );
      }
      throw new Error('unexpected method');
    });

    const mcp = createMcpSourceEvidenceAdapter({ endpoint: 'https://mcp.example/mcp', fetch: fetchMock, now: () => '2026-12-04T00:00:00Z' });
    const okResult = await mcp.query({ ingredient: 'warfarin', rxcui: '11289', authorized: true, includeLactation: false });
    expect(okResult.evidence).toHaveLength(1);
    expect(okResult.evidence[0]).toMatchObject({ source: 'EXTERNAL_MCP', excerpt: '肝毒性监测参考' });
    expect(calls.map((c) => c.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
    expect(calls[3]!.headers.get('mcp-session-id')).toBe('sess-42');
    expect(calls.every((c) => !/profileId|cabinet|apiKey/i.test(c.body))).toBe(true);

    const disconnected = createMcpSourceEvidenceAdapter({
      endpoint: 'https://mcp.example/mcp',
      fetch: vi.fn(async () => { throw new Error('ECONNREFUSED'); }),
    });
    const failedResult = await disconnected.query({ ingredient: 'warfarin', authorized: true, includeLactation: false });
    expect(failedResult.evidence).toEqual([]);
    expect(failedResult.sourceStatuses).toEqual([expect.objectContaining({ source: 'EXTERNAL_MCP', status: 'FAILED' })]);
    expect(failedResult.warnings[0]).toContain('MCP_DISCONNECTED');

    const composite = createCompositeSourceEvidenceAdapter([disconnected]);
    const compositeResult = await composite.query({ ingredient: 'warfarin', authorized: true, includeLactation: false });
    expect(compositeResult.warnings[0]).toContain('MCP_DISCONNECTED');
  });

  it('sanitizes untrusted HTML and control bytes cleanly', () => {
    expect(sanitizeUntrustedText('  <b>hello</b>\u0007\nworld  ')).toBe('hello world');
  });

  it('streams bounded SSE JSON-RPC responses, skips notifications/unmatched IDs, cancels on match or overflow, and probes SSE MCP endpoints', async () => {
    let cancelledOnMatch = false;
    const sseStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`event: notification\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress' })}\n\n`));
        controller.enqueue(encoder.encode(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 99, result: { wrong: true } })}\n\n`));
        controller.enqueue(encoder.encode(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-11-25' } })}\n\n`));
      },
      cancel() {
        cancelledOnMatch = true;
      },
    });
    const probeFetch = vi.fn<typeof globalThis.fetch>(async () => new Response(sseStream, {
      headers: { 'Content-Type': 'text/event-stream', 'mcp-session-id': 's-1' },
    }));
    const probed = await probeMcpEndpoint('https://mcp.example/mcp', { fetch: probeFetch, timeoutMs: 2000 });
    expect(probed).toEqual({ protocolVersion: '2025-11-25', sessionId: 's-1' });
    expect(cancelledOnMatch).toBe(true);

    let cancelledOnOverflow = false;
    const bigStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(64));
      },
      cancel() {
        cancelledOnOverflow = true;
      },
    });
    const bigResponse = new Response(bigStream, { headers: { 'Content-Type': 'application/json' } });
    await expect(readBoundedJsonRpcResponse(bigResponse, 100, 1)).rejects.toThrow('超出上限');
    expect(cancelledOnOverflow).toBe(true);
  });

  it('queries independent public sources in parallel while forwarding AbortSignal', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    let active = 0;
    let peakActive = 0;
    const http: HttpAdapter = {
      async request(req) {
        signals.push(req.signal);
        active += 1;
        peakActive = Math.max(peakActive, active);
        await new Promise((r) => setTimeout(r, 15));
        active -= 1;
        if (req.url.includes('rxnav.nlm.nih.gov')) return jsonResponse({ idGroup: { rxnormId: ['161'] } });
        if (req.url.includes('dailymed.nlm.nih.gov')) return jsonResponse({ data: [] });
        if (req.url.includes('connect.medlineplus.gov')) return jsonResponse({ feed: { entry: [] } });
        return jsonResponse({});
      },
    };
    const controller = new AbortController();
    const adapter = createPublicSourceEvidenceAdapter(new CachedHttpJsonClient(http));
    await adapter.query(
      { ingredient: 'acetaminophen', sources: ['RXNORM', 'DAILYMED', 'MEDLINEPLUS'], includeLactation: false, authorized: true },
      { signal: controller.signal },
    );
    expect(peakActive).toBeGreaterThanOrEqual(2);
    expect(signals.every((s) => s === controller.signal)).toBe(true);
  });
});
