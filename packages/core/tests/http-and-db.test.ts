import { gzipSync, gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  assertApprovedPublicSourceRequest,
  decodeDrugDatabase,
  hasGzipMagic,
  hasSqliteHeader,
} from '../src/index';

const sqliteSample = new Uint8Array(1024);
sqliteSample.set(new TextEncoder().encode('SQLite format 3\u0000'), 0);
for (let index = 16; index < sqliteSample.length; index += 1) sqliteSample[index] = (index * 13) % 256;

describe('assertApprovedPublicSourceRequest', () => {
  it('allows approved read-only public pharmacology endpoints across all 9 allowlist entries', () => {
    const approvedUrls = [
      'https://rxnav.nlm.nih.gov/REST/rxcui.json?name=acetaminophen',
      'https://api.fda.gov/drug/label.json?search=openfda.substance_name:ACETAMINOPHEN&limit=1',
      'https://api.fda.gov/drug/event.json?search=patient.drug.medicinalproduct:warfarin&limit=3',
      'https://api.fda.gov/drug/enforcement.json?sort=report_date:desc&limit=2',
      'https://dailymed.nlm.nih.gov/dailymed/services/v2/spls.json?drug_name=ibuprofen&pagesize=2',
      'https://api.ods.od.nih.gov/dsld/v9/search-filter?q=curcumin&size=2',
      'https://connect.medlineplus.gov/service?mainSearchCriteria.v.cs=2.16.840.1.113883.6.88&mainSearchCriteria.v.c=1191&knowledgeResponseType=application/json',
      'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=lactmed&term=ibuprofen&retmode=json',
      'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=lactmed&id=501922&retmode=json',
    ];

    for (const url of approvedUrls) {
      expect(assertApprovedPublicSourceRequest({ method: 'GET', url, timeoutMs: 500 }).href).toBe(url);
      expect(assertApprovedPublicSourceRequest({ method: 'HEAD', url, timeoutMs: 500 }).href).toBe(url);
    }
  });

  it('rejects mutating methods, bodies, credentials, hashes, unapproved hosts/paths, and invalid query params', () => {
    const valid = 'https://rxnav.nlm.nih.gov/REST/rxcui.json?name=aspirin';
    expect(() => assertApprovedPublicSourceRequest({ method: 'POST', url: valid, timeoutMs: 500 })).toThrow('只读请求');
    expect(() => assertApprovedPublicSourceRequest({ method: 'GET', url: valid, body: 'x', timeoutMs: 500 })).toThrow('只读请求');

    const badUrls = [
      'not-a-url',
      'https://user:pass@rxnav.nlm.nih.gov/REST/rxcui.json?name=aspirin',
      'https://rxnav.nlm.nih.gov/REST/rxcui.json?name=aspirin#frag',
      'https://unknown.invalid/REST/rxcui.json?name=aspirin',
      'https://api.fda.gov/drug/other.json?search=x',
      'https://rxnav.nlm.nih.gov/REST/rxcui.json?name=aspirin&extra=1',
      'https://rxnav.nlm.nih.gov/REST/rxcui.json?name=a&name=b',
      `https://rxnav.nlm.nih.gov/REST/rxcui.json?name=${'a'.repeat(513)}`,
    ];
    for (const url of badUrls) {
      expect(() => assertApprovedPublicSourceRequest({ method: 'GET', url, timeoutMs: 500 })).toThrow('只读请求');
    }
  });
});

describe('decodeDrugDatabase', () => {
  it('supports injected gunzip for Node/desktop hosts, DecompressionStream, and plain SQLite bytes', async () => {
    const gz = new Uint8Array(gzipSync(sqliteSample));
    expect(hasGzipMagic(gz)).toBe(true);
    expect(hasSqliteHeader(sqliteSample)).toBe(true);

    const viaInjected = await decodeDrugDatabase(gz, (input) => new Uint8Array(gunzipSync(input)));
    expect(viaInjected).toEqual(sqliteSample);

    const viaStream = await decodeDrugDatabase(gz);
    expect(viaStream).toEqual(sqliteSample);

    expect(await decodeDrugDatabase(sqliteSample)).toBe(sqliteSample);
  });

  it('rejects bad magic bytes, gunzip failures, and decompressed non-SQLite payloads', async () => {
    const gz = new Uint8Array(gzipSync(sqliteSample));
    await expect(decodeDrugDatabase(new TextEncoder().encode('invalid'))).rejects.toThrow('格式无法识别');
    await expect(decodeDrugDatabase(gz, () => { throw new Error('boom'); })).rejects.toThrow('解压失败');
    await expect(decodeDrugDatabase(gz, () => new TextEncoder().encode('not sqlite'))).rejects.toThrow('缺少 SQLite 文件头');
  });
});
