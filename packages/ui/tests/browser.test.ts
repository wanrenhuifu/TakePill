import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserHttpAdapter, BrowserStorageAdapter, compressMedicationImage, decodeDrugDatabase } from '../src/adapters/browser';

const sqliteSample = new Uint8Array(2048);
sqliteSample.set(new TextEncoder().encode('SQLite format 3\u0000'), 0);
for (let index = 16; index < sqliteSample.length; index += 1) sqliteSample[index] = (index * 7) % 256;

function setupCanvas(width: number, height: number, result: Blob | null = new Blob(['fresh raster'], { type: 'image/jpeg' })) {
  const bitmap = { width, height, close: vi.fn() };
  const decode = vi.fn().mockResolvedValue(bitmap);
  const context = { drawImage: vi.fn(), fillRect: vi.fn() };
  const canvas = { width: 0, height: 0, getContext: vi.fn(() => context), toBlob: vi.fn((callback: BlobCallback) => callback(result)) };
  vi.stubGlobal('createImageBitmap', decode);
  vi.stubGlobal('document', { createElement: vi.fn(() => canvas) });
  return { bitmap, decode, context, canvas };
}

afterEach(() => vi.unstubAllGlobals());

describe('browser medication image', () => {
  it.each([[2400, 1200, 1280, 640], [1200, 2400, 640, 1280], [400, 300, 400, 300]])(
    're-encodes %sx%s pixels as %sx%s without returning original bytes',
    async (width, height, scaledWidth, scaledHeight) => {
      const { bitmap, decode, context, canvas } = setupCanvas(width, height);
      const input = new Blob(['original with metadata'], { type: 'image/png' });
      const output = await compressMedicationImage(input);
      expect(decode).toHaveBeenCalledWith(input, { imageOrientation: 'from-image' });
      expect(context.drawImage).toHaveBeenCalledWith(bitmap, 0, 0, scaledWidth, scaledHeight);
      expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.9);
      expect(output).toMatchObject({ width: scaledWidth, height: scaledHeight, mediaType: 'image/jpeg' });
      expect(new TextDecoder().decode(output.bytes)).toBe('fresh raster');
      expect(bitmap.close).toHaveBeenCalledOnce();
    },
  );

  it('handles decode and encode failures without returning original image content', async () => {
    const input = new Blob(['not an image']);
    setupCanvas(5, 5).decode.mockRejectedValueOnce(new Error('decoder failed'));
    await expect(compressMedicationImage(input)).rejects.toThrow('无法解码图片');
    const { bitmap } = setupCanvas(5, 5, null);
    await expect(compressMedicationImage(input)).rejects.toThrow('图片重新编码失败');
    expect(bitmap.close).toHaveBeenCalledOnce();
  });
});

describe('browser drug database decoding', () => {
  it('inflates a gzip payload produced by node:zlib', async () => {
    const gz = new Uint8Array(gzipSync(sqliteSample));
    expect(await decodeDrugDatabase(gz)).toEqual(sqliteSample);
  });

  it('passes through an already transparently decompressed SQLite payload', async () => {
    expect(await decodeDrugDatabase(sqliteSample)).toBe(sqliteSample);
  });

  it('rejects payloads that are neither gzip nor SQLite', async () => {
    await expect(decodeDrugDatabase(new TextEncoder().encode('<html>not found</html>'))).rejects.toThrow('格式无法识别');
    await expect(decodeDrugDatabase(new Uint8Array([0x1f, 0x8b, 0x00]))).rejects.toThrow('解压失败');
  });

  it('fetches the gzip asset and tolerates a transparently decompressed response', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(new Uint8Array(gzipSync(sqliteSample)), { headers: { 'Content-Type': 'application/gzip' } }))
      // Simulates a host that set Content-Encoding: gzip yet handed fetch the decoded body.
      .mockResolvedValueOnce(new Response(sqliteSample, { headers: { 'Content-Encoding': 'gzip' } }));
    vi.stubGlobal('fetch', fetch);
    const adapter = new BrowserStorageAdapter();
    await expect(adapter.loadDrugDatabase()).resolves.toEqual(sqliteSample);
    await expect(adapter.loadDrugDatabase()).resolves.toEqual(sqliteSample);
    expect(fetch).toHaveBeenCalledWith('/assets/takepill.db.gz');
  });

  it('reports the server Content-Encoding when decoding fails', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('nope', { headers: { 'Content-Encoding': 'br' } })));
    await expect(new BrowserStorageAdapter().loadDrugDatabase()).rejects.toThrow('Content-Encoding: br');
  });
});

describe('browser public HTTP', () => {
  it('uses known public URLs directly, ignoring caller credentials and headers', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetch);
    const url = 'https://rxnav.nlm.nih.gov/REST/rxcui.json?name=aspirin';
    const result = await new BrowserHttpAdapter().request({ method: 'GET', url, timeoutMs: 500, headers: { Authorization: 'secret', Cookie: 'secret' } });
    expect(result.status).toBe(200);
    expect(fetch).toHaveBeenCalledWith(url, expect.objectContaining({ redirect: 'error', credentials: 'omit', headers: { Accept: 'application/json' } }));
  });

  it('rejects non-JSON and stops oversized streams even without a declared size', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(2_000_001)); }, cancel });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('<html>'))
      .mockResolvedValueOnce(new Response(stream, { headers: { 'Content-Type': 'application/json' } })));
    const adapter = new BrowserHttpAdapter();
    const request = { method: 'GET' as const, url: 'https://rxnav.nlm.nih.gov/REST/rxcui.json?name=aspirin', timeoutMs: 500 };
    await expect(adapter.request(request)).rejects.toThrow('JSON');
    await expect(adapter.request(request)).rejects.toThrow('大小限制');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('rejects same-origin proxy routes, arbitrary destinations and POSTs before fetching', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const adapter = new BrowserHttpAdapter();
    for (const url of ['/api/proxy/openai-compatible', 'https://unknown.invalid/v1', 'https://api.fda.gov/unrelated', 'https://api.fda.gov/drug/label.json?api_key=secret']) {
      await expect(adapter.request({ method: 'GET', url, timeoutMs: 500 })).rejects.toThrow();
    }
    await expect(adapter.request({ method: 'POST', url: 'https://api.fda.gov/drug/label.json', timeoutMs: 500 })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('allows approved MedlinePlus and LactMed read-only endpoints while blocking unapproved paths', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(Response.json({ ok: true })));
    vi.stubGlobal('fetch', fetch);
    const adapter = new BrowserHttpAdapter();
    await expect(adapter.request({
      method: 'GET',
      url: 'https://connect.medlineplus.gov/service?mainSearchCriteria.v.c=1191&knowledgeResponseType=application/json',
      timeoutMs: 500,
    })).resolves.toMatchObject({ status: 200 });
    await expect(adapter.request({
      method: 'GET',
      url: 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=books&term=ibuprofen&retmode=json',
      timeoutMs: 500,
    })).resolves.toMatchObject({ status: 200 });
    await expect(adapter.request({
      method: 'GET',
      url: 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=books&id=1',
      timeoutMs: 500,
    })).rejects.toThrow('仅支持已知公共药学数据源');
  });
});
