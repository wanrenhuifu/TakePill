import {
  EvidenceDraftItemSchema,
  EvidencePackSchema,
  FAERS_LIMITATION,
  SourceEvidenceRequestSchema,
  SourceEvidenceResultSchema,
  type EvidenceDraftItem,
  type EvidenceId,
  type EvidenceItem,
  type EvidencePack,
  type ExternalEvidenceSource,
  type SourceEvidenceAdapter,
  type SourceEvidenceRequest,
  type SourceEvidenceResult,
  type SourceQueryStatus,
} from '@takepill/shared';
import {
  CallToolResultSchema,
  InitializeResultSchema,
  LATEST_PROTOCOL_VERSION,
  ListToolsResultSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { CachedHttpJsonClient, DEFAULT_API_TIMEOUT_MS, ExternalApiError, MAX_EXTERNAL_RESPONSE_BYTES } from './http';

function encode(value: string): string { return encodeURIComponent(value); }
function evidence(source: EvidenceItem['source'], title: string, excerpt: string, sourceReference: string): EvidenceItem {
  if (source === 'OPENFDA_FAERS') return { id: 'E1', source, title, excerpt, sourceReference, limitation: FAERS_LIMITATION };
  return { id: 'E1', source, title, excerpt, sourceReference };
}

/** Strips HTML, control chars, and oversized payloads from untrusted external text. */
export function sanitizeUntrustedText(raw: string, maxLength = 500): string {
  const cleaned = raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 1)}…` : cleaned;
}

export interface EvidenceAssembler {
  seed(pack: EvidencePack): void;
  add(draft: EvidenceDraftItem): EvidenceId;
  addMany(drafts: readonly EvidenceDraftItem[]): readonly EvidenceId[];
  pack(): EvidencePack;
}

function evidenceDedupeKey(item: Omit<EvidenceItem, 'id'>): string {
  return JSON.stringify([item.source, item.sourceReference, item.title, item.excerpt]);
}

export function createEvidenceAssembler(initial?: EvidencePack): EvidenceAssembler {
  const items: EvidenceItem[] = [];
  const keyToId = new Map<string, EvidenceId>();
  let nextNumber = 1;

  const seed = (pack: EvidencePack) => {
    const validated = EvidencePackSchema.parse(pack);
    for (const item of validated.items) {
      const numeric = Number(item.id.slice(1));
      if (Number.isInteger(numeric) && numeric >= nextNumber) nextNumber = numeric + 1;
      if (!items.some((existing) => existing.id === item.id)) {
        items.push(item);
        const key = evidenceDedupeKey(item);
        if (!keyToId.has(key)) keyToId.set(key, item.id);
      }
    }
  };

  if (initial) seed(initial);

  const add = (draft: EvidenceDraftItem): EvidenceId => {
    const parsedDraft = EvidenceDraftItemSchema.parse(draft);
    const key = evidenceDedupeKey(parsedDraft);
    const existing = keyToId.get(key);
    if (existing) return existing;
    const id = `E${nextNumber}` as EvidenceId;
    nextNumber += 1;
    const item = { ...parsedDraft, id } as EvidenceItem;
    items.push(item);
    keyToId.set(key, id);
    return id;
  };

  return {
    seed,
    add,
    addMany(drafts) { return drafts.map(add); },
    pack() { return EvidencePackSchema.parse({ items: [...items] }); },
  };
}

export const RxNormResponseSchema = z.object({
  idGroup: z.object({
    rxnormId: z.array(z.string()).optional(),
  }).optional(),
});

export const OpenFdaLabelResponseSchema = z.object({
  results: z.array(z.object({
    set_id: z.string().optional(),
    effective_time: z.string().optional(),
    active_ingredient: z.array(z.string()).optional(),
    warnings: z.array(z.string()).optional(),
    do_not_use: z.array(z.string()).optional(),
    ask_doctor: z.array(z.string()).optional(),
    pregnancy_or_breast_feeding: z.array(z.string()).optional(),
    openfda: z.object({
      brand_name: z.array(z.string()).optional(),
      generic_name: z.array(z.string()).optional(),
      substance_name: z.array(z.string()).optional(),
      rxcui: z.array(z.string()).optional(),
    }).optional(),
  })).optional(),
});

export const OpenFdaEnforcementResponseSchema = z.object({
  results: z.array(z.object({
    recall_number: z.string().optional(),
    status: z.string().optional(),
    classification: z.string().optional(),
    product_description: z.string().optional(),
    reason_for_recall: z.string().optional(),
    report_date: z.string().optional(),
  })).optional(),
});

export const OpenFdaFaersResponseSchema = z.object({
  meta: z.object({
    results: z.object({ total: z.number().optional() }).optional(),
  }).optional(),
  results: z.array(z.object({
    safetyreportid: z.string().optional(),
    patient: z.object({
      reaction: z.array(z.object({ reactionmeddrapt: z.string().optional() })).optional(),
    }).optional(),
  })).optional(),
});

export const DailyMedSplsResponseSchema = z.object({
  data: z.array(z.object({
    setid: z.string().optional(),
    title: z.string().optional(),
    published_date: z.string().optional(),
    spl_version: z.number().optional(),
  })).optional(),
});

export const NihDsldSearchResponseSchema = z.object({
  hits: z.object({
    total: z.object({ value: z.number().optional() }).optional(),
    hits: z.array(z.object({
      _id: z.string().optional(),
      _source: z.object({
        brandName: z.string().optional(),
        fullName: z.string().optional(),
        productType: z.string().optional(),
        allIngredients: z.string().optional(),
        offMarket: z.boolean().optional(),
      }).optional(),
    })).optional(),
  }).optional(),
});

export const MedlinePlusConnectResponseSchema = z.object({
  feed: z.object({
    entry: z.array(z.object({
      title: z.object({ _value: z.string().optional() }).optional(),
      link: z.array(z.object({ href: z.string().optional() })).optional(),
      summary: z.object({ _value: z.string().optional() }).optional(),
    })).optional(),
  }).optional(),
});

export const LactMedEsearchResponseSchema = z.object({
  esearchresult: z.object({
    idlist: z.array(z.string()).optional(),
  }).optional(),
});

export const LactMedEsummaryResponseSchema = z.object({
  result: z.record(z.string(), z.unknown()).optional(),
});

export class PublicSourceTools {
  public constructor(private readonly client: CachedHttpJsonClient) {}

  public async rxNorm(name: string, signal?: AbortSignal): Promise<unknown> {
    return this.client.getJson(`https://rxnav.nlm.nih.gov/REST/rxcui.json?name=${encode(name)}`, 'RxNorm', DEFAULT_API_TIMEOUT_MS, signal);
  }
  public async openFdaLabel(query: string, signal?: AbortSignal): Promise<unknown> {
    return this.client.getJson(`https://api.fda.gov/drug/label.json?search=${encode(query)}&limit=1`, 'openFDA label', DEFAULT_API_TIMEOUT_MS, signal);
  }
  public async openFdaEvents(query: string, signal?: AbortSignal): Promise<unknown> {
    return this.client.getJson(`https://api.fda.gov/drug/event.json?search=${encode(query)}&limit=1`, 'openFDA event', DEFAULT_API_TIMEOUT_MS, signal);
  }
  public async openFdaEnforcement(signal?: AbortSignal): Promise<unknown> {
    return this.client.getJson('https://api.fda.gov/drug/enforcement.json?sort=report_date:desc&limit=1', 'openFDA enforcement', DEFAULT_API_TIMEOUT_MS, signal);
  }
  public async dailyMed(query: string, signal?: AbortSignal): Promise<unknown> {
    return this.client.getJson(`https://dailymed.nlm.nih.gov/dailymed/services/v2/spls.json?drug_name=${encode(query)}&pagesize=1`, 'DailyMed', DEFAULT_API_TIMEOUT_MS, signal);
  }
  public async dsld(name: string, signal?: AbortSignal): Promise<unknown> {
    return this.client.getJson(`https://api.ods.od.nih.gov/dsld/v9/search-filter?q=${encode(name)}&size=1`, 'NIH DSLD', DEFAULT_API_TIMEOUT_MS, signal);
  }
  public async medlinePlus(rxcui: string, signal?: AbortSignal): Promise<unknown> {
    return this.client.getJson(
      `https://connect.medlineplus.gov/service?mainSearchCriteria.v.cs=2.16.840.1.113883.6.88&mainSearchCriteria.v.c=${encode(rxcui)}&knowledgeResponseType=application/json`,
      'MedlinePlus',
      DEFAULT_API_TIMEOUT_MS,
      signal,
    );
  }
  public async lactMedSearch(name: string, signal?: AbortSignal): Promise<unknown> {
    return this.client.getJson(
      `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=books&term=${encode(`${name}[book] AND lactmed[source]`)}&retmode=json`,
      'LactMed',
      DEFAULT_API_TIMEOUT_MS,
      signal,
    );
  }
  public async lactMedSummary(ids: readonly string[], signal?: AbortSignal): Promise<unknown> {
    return this.client.getJson(
      `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=books&id=${encode(ids.slice(0, 2).join(','))}&retmode=json`,
      'LactMed',
      DEFAULT_API_TIMEOUT_MS,
      signal,
    );
  }

  public static faersEvidence(excerpt: string): EvidenceItem {
    return evidence('OPENFDA_FAERS', 'openFDA 不良事件频次', excerpt, 'openfda:drug/event');
  }
}

export interface McpEvidencePlugin {
  readonly name: string;
  query(input: { readonly ingredient: string; readonly profileId: string }): Promise<readonly EvidenceItem[]>;
}

export async function queryMcpPlugins(plugins: readonly McpEvidencePlugin[], input: { readonly ingredient: string; readonly profileId: string }): Promise<{ evidence: readonly EvidenceItem[]; warnings: readonly string[] }> {
  const evidenceItems: EvidenceItem[] = [];
  const warnings: string[] = [];
  for (const plugin of plugins) {
    try { evidenceItems.push(...await plugin.query(input)); }
    catch (error) { warnings.push(`MCP ${plugin.name} 已断开：${error instanceof Error ? error.message : '未知错误'}`); }
  }
  return { evidence: evidenceItems, warnings };
}

const DEFAULT_PUBLIC_SOURCES: readonly ExternalEvidenceSource[] = [
  'RXNORM', 'OPENFDA_LABEL', 'OPENFDA_ENFORCEMENT', 'OPENFDA_FAERS', 'DAILYMED', 'NIH_DSLD', 'MEDLINEPLUS', 'LACTMED',
];

function classifySourceError(source: ExternalEvidenceSource, error: unknown): { status: SourceQueryStatus; warning: string } {
  const message = error instanceof Error ? error.message : '外部来源请求失败';
  if (/仅支持已知公共药学数据源/.test(message)) {
    return {
      status: { source, status: 'UNAVAILABLE', detail: '当前运行环境适配器未开放该来源域名' },
      warning: `${source} 不可用：当前环境未开放该外部来源访问`,
    };
  }
  if (error instanceof ExternalApiError) {
    const label = `${source} 查询失败（${error.code}）：${error.message}`;
    return { status: { source, status: 'FAILED', detail: sanitizeUntrustedText(error.message, 160) || error.code }, warning: label };
  }
  return {
    status: { source, status: 'FAILED', detail: sanitizeUntrustedText(message, 160) || '请求失败' },
    warning: `${source} 查询失败：${sanitizeUntrustedText(message, 160) || '未知错误'}`,
  };
}

export interface PublicSourceAdapterOptions {
  readonly now?: () => string;
}

export function createPublicSourceEvidenceAdapter(
  client: CachedHttpJsonClient,
  options: PublicSourceAdapterOptions = {},
): SourceEvidenceAdapter {
  const tools = new PublicSourceTools(client);
  const now = options.now ?? (() => new Date().toISOString());

  return {
    async query(rawRequest: SourceEvidenceRequest, queryOptions?: { readonly signal?: AbortSignal }): Promise<SourceEvidenceResult> {
      const request = SourceEvidenceRequestSchema.parse(rawRequest);
      const signal = queryOptions?.signal;
      const requested = new Set<ExternalEvidenceSource>(request.sources ?? DEFAULT_PUBLIC_SOURCES);
      const retrievedAt = now();
      const escapedQuery = request.ingredient.replaceAll('"', '');

      type SourceOutcome = {
        readonly source: ExternalEvidenceSource;
        readonly evidence: EvidenceDraftItem[];
        readonly status: SourceQueryStatus;
        readonly warnings: string[];
        readonly rxcui?: string | undefined;
      };

      const tasks: Promise<SourceOutcome>[] = [];

      if (requested.has('RXNORM')) {
        tasks.push((async (): Promise<SourceOutcome> => {
          try {
            const raw = await tools.rxNorm(request.ingredient, signal);
            const parsed = RxNormResponseSchema.parse(raw);
            const rxIds = (parsed.idGroup?.rxnormId ?? []).filter((id) => /^[1-9]\d*$/.test(id));
            if (rxIds.length > 0) {
              return {
                source: 'RXNORM',
                rxcui: rxIds[0],
                evidence: [{
                  source: 'RXNORM',
                  title: `RxNorm 成分编码：${request.ingredient}`,
                  excerpt: sanitizeUntrustedText(`RxNorm 返回标准编码 RxCUI: ${rxIds.join(', ')}`),
                  sourceReference: `rxnorm:${rxIds[0]}`,
                  url: `https://rxnav.nlm.nih.gov/REST/rxcui.json?name=${encode(request.ingredient)}`,
                  retrievedAt,
                }],
                status: { source: 'RXNORM', status: 'OK', detail: `RxCUI ${rxIds[0]}` },
                warnings: [],
              };
            }
            return { source: 'RXNORM', evidence: [], status: { source: 'RXNORM', status: 'NO_MATCH', detail: 'RxNorm 未返回 RxCUI' }, warnings: [] };
          } catch (error) {
            const classified = classifySourceError('RXNORM', error);
            return { source: 'RXNORM', evidence: [], status: classified.status, warnings: [classified.warning] };
          }
        })());
      }

      if (requested.has('OPENFDA_LABEL')) {
        tasks.push((async (): Promise<SourceOutcome> => {
          try {
            const raw = await tools.openFdaLabel(`openfda.substance_name:"${escapedQuery}"`, signal);
            const parsed = OpenFdaLabelResponseSchema.parse(raw);
            const hit = parsed.results?.[0];
            if (hit) {
              const labelRxcui = hit.openfda?.rxcui?.find((id) => /^[1-9]\d*$/.test(id));
              const parts = [
                hit.do_not_use?.[0],
                hit.warnings?.[0],
                hit.ask_doctor?.[0],
                hit.pregnancy_or_breast_feeding?.[0],
                hit.active_ingredient?.[0],
              ].filter((part): part is string => Boolean(part));
              const excerpt = sanitizeUntrustedText(parts.join(' · ') || '已命中 openFDA 药品说明书条目');
              return {
                source: 'OPENFDA_LABEL',
                rxcui: labelRxcui,
                evidence: [{
                  source: 'OPENFDA_LABEL',
                  title: `openFDA 说明书摘要：${sanitizeUntrustedText(hit.openfda?.brand_name?.[0] ?? hit.openfda?.generic_name?.[0] ?? request.ingredient, 80)}`,
                  excerpt,
                  sourceReference: `openfda:label:${hit.set_id ?? hit.effective_time ?? request.ingredient}`,
                  retrievedAt,
                }],
                status: { source: 'OPENFDA_LABEL', status: 'OK' },
                warnings: [],
              };
            }
            return { source: 'OPENFDA_LABEL', evidence: [], status: { source: 'OPENFDA_LABEL', status: 'NO_MATCH' }, warnings: [] };
          } catch (error) {
            const classified = classifySourceError('OPENFDA_LABEL', error);
            return { source: 'OPENFDA_LABEL', evidence: [], status: classified.status, warnings: [classified.warning] };
          }
        })());
      }

      if (requested.has('OPENFDA_ENFORCEMENT')) {
        tasks.push((async (): Promise<SourceOutcome> => {
          try {
            const raw = await tools.openFdaEnforcement(signal);
            const parsed = OpenFdaEnforcementResponseSchema.parse(raw);
            const hit = parsed.results?.[0];
            const normalizedQuery = request.ingredient.trim().toLowerCase();
            const matchesQuery = Boolean(hit?.product_description && hit.product_description.toLowerCase().includes(normalizedQuery));
            if (hit && matchesQuery) {
              const excerpt = sanitizeUntrustedText(
                `召回编号 ${hit.recall_number ?? '未知'}（${hit.classification ?? '未分级'} · ${hit.status ?? '未知状态'}）：${hit.product_description ?? ''} · 原因：${hit.reason_for_recall ?? '未说明'}`,
              );
              return {
                source: 'OPENFDA_ENFORCEMENT',
                evidence: [{
                  source: 'OPENFDA_ENFORCEMENT',
                  title: `openFDA 召回通报：${hit.recall_number ?? request.ingredient}`,
                  excerpt,
                  sourceReference: `openfda:enforcement:${hit.recall_number ?? hit.report_date ?? 'latest'}`,
                  retrievedAt,
                }],
                status: { source: 'OPENFDA_ENFORCEMENT', status: 'OK' },
                warnings: [],
              };
            }
            return { source: 'OPENFDA_ENFORCEMENT', evidence: [], status: { source: 'OPENFDA_ENFORCEMENT', status: 'NO_MATCH', detail: '近期召回样本未匹配该成分名称' }, warnings: [] };
          } catch (error) {
            const classified = classifySourceError('OPENFDA_ENFORCEMENT', error);
            return { source: 'OPENFDA_ENFORCEMENT', evidence: [], status: classified.status, warnings: [classified.warning] };
          }
        })());
      }

      if (requested.has('OPENFDA_FAERS')) {
        tasks.push((async (): Promise<SourceOutcome> => {
          try {
            const raw = await tools.openFdaEvents(`patient.drug.medicinalproduct:"${escapedQuery}"`, signal);
            const parsed = OpenFdaFaersResponseSchema.parse(raw);
            const total = parsed.meta?.results?.total;
            const first = parsed.results?.[0];
            if (first || (typeof total === 'number' && total > 0)) {
              const reactions = (first?.patient?.reaction ?? [])
                .map((entry) => entry.reactionmeddrapt)
                .filter((name): name is string => Boolean(name))
                .slice(0, 3);
              const excerpt = sanitizeUntrustedText(
                `openFDA FAERS 检索到 ${total ?? parsed.results?.length ?? 1} 条自愿上报记录${reactions.length ? `（样本不良事件词条：${reactions.join('、')}）` : ''}。${FAERS_LIMITATION}`,
              );
              return {
                source: 'OPENFDA_FAERS',
                evidence: [{
                  source: 'OPENFDA_FAERS',
                  title: `openFDA 不良事件频次：${request.ingredient}`,
                  excerpt,
                  sourceReference: `openfda:faers:${first?.safetyreportid ?? request.ingredient}`,
                  limitation: FAERS_LIMITATION,
                  retrievedAt,
                }],
                status: { source: 'OPENFDA_FAERS', status: 'OK' },
                warnings: [],
              };
            }
            return { source: 'OPENFDA_FAERS', evidence: [], status: { source: 'OPENFDA_FAERS', status: 'NO_MATCH' }, warnings: [] };
          } catch (error) {
            const classified = classifySourceError('OPENFDA_FAERS', error);
            return { source: 'OPENFDA_FAERS', evidence: [], status: classified.status, warnings: [classified.warning] };
          }
        })());
      }

      if (requested.has('DAILYMED')) {
        tasks.push((async (): Promise<SourceOutcome> => {
          try {
            const raw = await tools.dailyMed(request.ingredient, signal);
            const parsed = DailyMedSplsResponseSchema.parse(raw);
            const hit = parsed.data?.[0];
            if (hit?.setid && hit.title) {
              return {
                source: 'DAILYMED',
                evidence: [{
                  source: 'DAILYMED',
                  title: `DailyMed 说明书：${sanitizeUntrustedText(hit.title, 100)}`,
                  excerpt: sanitizeUntrustedText(`DailyMed SPL ${hit.setid}（发布日期：${hit.published_date ?? '未知'}，版本 ${hit.spl_version ?? '未知'}）：${hit.title}`),
                  sourceReference: `dailymed:spl:${hit.setid}`,
                  url: `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=${encode(hit.setid)}`,
                  retrievedAt,
                }],
                status: { source: 'DAILYMED', status: 'OK' },
                warnings: [],
              };
            }
            return { source: 'DAILYMED', evidence: [], status: { source: 'DAILYMED', status: 'NO_MATCH' }, warnings: [] };
          } catch (error) {
            const classified = classifySourceError('DAILYMED', error);
            return { source: 'DAILYMED', evidence: [], status: classified.status, warnings: [classified.warning] };
          }
        })());
      }

      if (requested.has('NIH_DSLD')) {
        tasks.push((async (): Promise<SourceOutcome> => {
          try {
            const raw = await tools.dsld(request.ingredient, signal);
            const parsed = NihDsldSearchResponseSchema.parse(raw);
            const hit = parsed.hits?.hits?.[0];
            const src = hit?._source;
            if (hit && src) {
              const label = src.fullName ?? src.brandName ?? request.ingredient;
              const excerpt = sanitizeUntrustedText(
                `NIH DSLD 产品「${label}」（${src.productType ?? '膳食补充剂'}${src.offMarket ? '，已退市' : ''}），标示成分：${src.allIngredients ?? '未列出'}`,
              );
              return {
                source: 'NIH_DSLD',
                evidence: [{
                  source: 'NIH_DSLD',
                  title: `NIH DSLD 补充剂标签：${sanitizeUntrustedText(label, 90)}`,
                  excerpt,
                  sourceReference: `dsld:${hit._id ?? request.ingredient}`,
                  retrievedAt,
                }],
                status: { source: 'NIH_DSLD', status: 'OK' },
                warnings: [],
              };
            }
            return { source: 'NIH_DSLD', evidence: [], status: { source: 'NIH_DSLD', status: 'NO_MATCH' }, warnings: [] };
          } catch (error) {
            const classified = classifySourceError('NIH_DSLD', error);
            return { source: 'NIH_DSLD', evidence: [], status: classified.status, warnings: [classified.warning] };
          }
        })());
      }

      if (requested.has('LACTMED')) {
        if (!request.includeLactation) {
          tasks.push(Promise.resolve({
            source: 'LACTMED',
            evidence: [],
            status: { source: 'LACTMED', status: 'SKIPPED', detail: '当前未标记哺乳期核对需求' },
            warnings: [],
          }));
        } else {
          tasks.push((async (): Promise<SourceOutcome> => {
            try {
              const searchRaw = await tools.lactMedSearch(request.ingredient, signal);
              const searchParsed = LactMedEsearchResponseSchema.parse(searchRaw);
              const ids = (searchParsed.esearchresult?.idlist ?? []).filter((id) => /^\d+$/.test(id));
              if (ids.length === 0) {
                return { source: 'LACTMED', evidence: [], status: { source: 'LACTMED', status: 'NO_MATCH' }, warnings: [] };
              }
              const summaryRaw = await tools.lactMedSummary(ids, signal);
              const summaryParsed = LactMedEsummaryResponseSchema.parse(summaryRaw);
              const firstEntry = summaryParsed.result?.[ids[0]!] as { title?: unknown } | undefined;
              const titleText = typeof firstEntry?.title === 'string' ? sanitizeUntrustedText(firstEntry.title, 120) : request.ingredient;
              return {
                source: 'LACTMED',
                evidence: [{
                  source: 'LACTMED',
                  title: `LactMed 收录条目：${titleText}`,
                  excerpt: sanitizeUntrustedText(`NCBI Bookshelf LactMed 检索命中记录 UID ${ids[0]}（${titleText}）；完整哺乳期临床评估请查看原文并咨询医生。`),
                  sourceReference: `lactmed:books:${ids[0]}`,
                  url: `https://www.ncbi.nlm.nih.gov/books/?term=${encode(`${request.ingredient} AND lactmed`)}`,
                  retrievedAt,
                }],
                status: { source: 'LACTMED', status: 'OK' },
                warnings: [],
              };
            } catch (error) {
              const classified = classifySourceError('LACTMED', error);
              return { source: 'LACTMED', evidence: [], status: classified.status, warnings: [classified.warning] };
            }
          })());
        }
      }

      const parallelOutcomes = await Promise.all(tasks);
      const bySource = new Map<ExternalEvidenceSource, SourceOutcome>(parallelOutcomes.map((outcome) => [outcome.source, outcome]));
      const resolvedRxcui = request.rxcui ?? bySource.get('RXNORM')?.rxcui ?? bySource.get('OPENFDA_LABEL')?.rxcui;

      if (requested.has('MEDLINEPLUS')) {
        if (!resolvedRxcui) {
          bySource.set('MEDLINEPLUS', {
            source: 'MEDLINEPLUS',
            evidence: [],
            status: { source: 'MEDLINEPLUS', status: 'UNAVAILABLE', detail: '缺少可用于查询 MedlinePlus Connect 的 RxCUI' },
            warnings: ['MEDLINEPLUS 暂不可用：未取得标准 RxCUI 编码'],
          });
        } else {
          try {
            const raw = await tools.medlinePlus(resolvedRxcui, signal);
            const parsed = MedlinePlusConnectResponseSchema.parse(raw);
            const entry = parsed.feed?.entry?.[0];
            const summary = sanitizeUntrustedText(entry?.summary?._value ?? entry?.title?._value ?? '');
            if (entry && summary) {
              const link = entry.link?.find((candidate) => typeof candidate.href === 'string' && /^https?:\/\//i.test(candidate.href))?.href;
              bySource.set('MEDLINEPLUS', {
                source: 'MEDLINEPLUS',
                evidence: [{
                  source: 'MEDLINEPLUS',
                  title: `MedlinePlus：${sanitizeUntrustedText(entry.title?._value ?? request.ingredient, 100)}`,
                  excerpt: summary,
                  sourceReference: `medlineplus:rxcui:${resolvedRxcui}`,
                  ...(link ? { url: link } : {}),
                  retrievedAt,
                }],
                status: { source: 'MEDLINEPLUS', status: 'OK' },
                warnings: [],
              });
            } else {
              bySource.set('MEDLINEPLUS', { source: 'MEDLINEPLUS', evidence: [], status: { source: 'MEDLINEPLUS', status: 'NO_MATCH' }, warnings: [] });
            }
          } catch (error) {
            const classified = classifySourceError('MEDLINEPLUS', error);
            bySource.set('MEDLINEPLUS', { source: 'MEDLINEPLUS', evidence: [], status: classified.status, warnings: [classified.warning] });
          }
        }
      }

      const evidenceItems: EvidenceDraftItem[] = [];
      const sourceStatuses: SourceQueryStatus[] = [];
      const warnings: string[] = [];
      for (const source of DEFAULT_PUBLIC_SOURCES) {
        const outcome = bySource.get(source);
        if (!outcome) continue;
        evidenceItems.push(...outcome.evidence);
        sourceStatuses.push(outcome.status);
        warnings.push(...outcome.warnings);
      }

      return SourceEvidenceResultSchema.parse({
        query: request.ingredient,
        evidence: evidenceItems,
        sourceStatuses,
        warnings,
      });
    },
  };
}

export interface McpAdapterOptions {
  readonly endpoint: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
  readonly allowedToolNames?: readonly string[];
  readonly now?: () => string;
}

const DEFAULT_MCP_TOOL_ALLOWLIST = [
  'lookup_drug_evidence',
  'search_drug_info',
  'query_medication_evidence',
  'drug_lookup',
] as const;

const JsonRpcResponseSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]).optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

function validateMcpEndpoint(rawUrl: string): URL {
  const url = new URL(rawUrl.trim());
  const host = url.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  if ((url.protocol !== 'https:' && !(isLoopback && url.protocol === 'http:')) || url.username || url.password || url.hash) {
    throw new Error('MCP 地址必须是受信任的 HTTPS 或本机 HTTP 地址，且不能含凭据');
  }
  return url;
}

function combineAbortSignals(timeoutMs: number, externalSignal?: AbortSignal): {
  readonly signal: AbortSignal;
  cleanup(): void;
} {
  const controller = new AbortController();
  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new Error('请求已取消'));
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    const err = new Error('请求超时');
    err.name = 'TimeoutError';
    controller.abort(err);
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

function tryParseSseEvent(eventText: string, expectedId: number | string): z.infer<typeof JsonRpcResponseSchema> | null {
  const dataLines = eventText
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim());
  if (!dataLines.length) return null;
  const joined = dataLines.join('\n');
  if (!joined || joined === '[DONE]') return null;
  const raw = JSON.parse(joined) as unknown;
  const parsed = JsonRpcResponseSchema.parse(raw);
  if (parsed.id === undefined || parsed.id !== expectedId) return null;
  return parsed;
}

export async function readBoundedJsonRpcResponse(
  response: Response,
  maxBytes: number,
  expectedId: number | string,
): Promise<z.infer<typeof JsonRpcResponseSchema>> {
  const contentType = response.headers.get('content-type') ?? '';
  const isSse = /^text\/event-stream(?:\s*;|$)/i.test(contentType);
  const isJson = /^application\/json(?:\s*;|$)/i.test(contentType);
  if (!isSse && !isJson) {
    await response.body?.cancel();
    throw new Error('MCP 响应类型不受支持');
  }

  if (isSse) {
    if (!response.body) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > maxBytes) throw new Error('MCP 响应体积超出上限');
      const text = new TextDecoder().decode(bytes);
      for (const event of text.split(/\r?\n\r?\n/)) {
        const matched = tryParseSseEvent(event, expectedId);
        if (matched) return matched;
      }
      throw new Error('MCP SSE 流未包含匹配的 JSON-RPC 响应');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let totalBytes = 0;
    let buffer = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error('MCP 响应体积超出上限');
        }
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() ?? '';
        for (const event of parts) {
          const matched = tryParseSseEvent(event, expectedId);
          if (matched) {
            await reader.cancel().catch(() => undefined);
            return matched;
          }
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        const matched = tryParseSseEvent(buffer, expectedId);
        if (matched) return matched;
      }
      throw new Error('MCP SSE 流未包含匹配的 JSON-RPC 响应');
    } finally {
      reader.releaseLock();
    }
  }

  let bytes: Uint8Array;
  if (!response.body) {
    bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new Error('MCP 响应体积超出上限');
  } else {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error('MCP 响应体积超出上限');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  }
  const parsed = JsonRpcResponseSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
  if (parsed.id !== undefined && parsed.id !== expectedId) {
    throw new Error('MCP 响应 ID 不匹配');
  }
  return parsed;
}

export interface ProbeMcpEndpointOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly signal?: AbortSignal;
}

const MinimalInitializeResultSchema = z.object({
  protocolVersion: z.string().min(1),
});

export async function probeMcpEndpoint(
  endpoint: string,
  options: ProbeMcpEndpointOptions = {},
): Promise<{ readonly protocolVersion: string; readonly sessionId?: string }> {
  const url = validateMcpEndpoint(endpoint);
  const fetchImpl: typeof globalThis.fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const timeoutMs = options.timeoutMs ?? 5_000;
  const maxBytes = options.maxBytes ?? MAX_EXTERNAL_RESPONSE_BYTES;
  const { signal, cleanup } = combineAbortSignals(timeoutMs, options.signal);
  try {
    const response = await fetchImpl(url.href, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'TakePill', version: '1' } },
      }),
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`MCP 返回 HTTP ${response.status}`);
    }
    const sessionId = response.headers.get('mcp-session-id') ?? undefined;
    const parsed = await readBoundedJsonRpcResponse(response, maxBytes, 1);
    if (parsed.error) throw new Error(`MCP 错误 ${parsed.error.code}: ${parsed.error.message}`);
    const initResult = MinimalInitializeResultSchema.safeParse(parsed.result);
    if (!initResult.success) throw new Error('MCP 初始化响应不符合协议');
    return { protocolVersion: initResult.data.protocolVersion, ...(sessionId ? { sessionId } : {}) };
  } finally {
    cleanup();
  }
}

/**
 * Streamable HTTP MCP client adapter validated against @modelcontextprotocol/sdk schemas.
 * Sends only the drug/ingredient query (never profileId, member history, cabinet, or keys).
 */
export function createMcpSourceEvidenceAdapter(options: McpAdapterOptions): SourceEvidenceAdapter {
  const fetchImpl: typeof globalThis.fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const timeoutMs = options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  const allowedTools = new Set(options.allowedToolNames ?? DEFAULT_MCP_TOOL_ALLOWLIST);
  const now = options.now ?? (() => new Date().toISOString());

  async function rpc(
    url: URL,
    method: string,
    params: unknown,
    id: number | null,
    sessionId?: string,
    externalSignal?: AbortSignal,
  ): Promise<{ result?: unknown; sessionId?: string }> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
    };
    const body = id === null
      ? JSON.stringify({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) })
      : JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) });
    const { signal, cleanup } = combineAbortSignals(timeoutMs, externalSignal);
    try {
      const response = await fetchImpl(url.href, {
        method: 'POST',
        headers,
        body,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal,
      });
      const nextSessionId = response.headers.get('mcp-session-id') ?? sessionId;
      if (id === null) {
        await response.body?.cancel();
        return { sessionId: nextSessionId };
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`MCP 返回 HTTP ${response.status}`);
      }
      const parsed = await readBoundedJsonRpcResponse(response, MAX_EXTERNAL_RESPONSE_BYTES, id);
      if (parsed.error) throw new Error(`MCP 错误 ${parsed.error.code}: ${parsed.error.message}`);
      return { result: parsed.result, sessionId: nextSessionId };
    } finally {
      cleanup();
    }
  }

  return {
    async query(rawRequest: SourceEvidenceRequest, queryOptions?: { readonly signal?: AbortSignal }): Promise<SourceEvidenceResult> {
      const externalSignal = queryOptions?.signal;
      const request = SourceEvidenceRequestSchema.parse(rawRequest);
      if (request.sources && !request.sources.includes('EXTERNAL_MCP')) {
        return SourceEvidenceResultSchema.parse({
          query: request.ingredient,
          evidence: [],
          sourceStatuses: [{ source: 'EXTERNAL_MCP', status: 'SKIPPED', detail: '本轮未请求外部 MCP' }],
          warnings: [],
        });
      }

      let url: URL;
      try {
        url = validateMcpEndpoint(options.endpoint);
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'MCP 地址无效';
        return SourceEvidenceResultSchema.parse({
          query: request.ingredient,
          evidence: [],
          sourceStatuses: [{ source: 'EXTERNAL_MCP', status: 'UNAVAILABLE', detail: msg }],
          warnings: [`MCP_DISCONNECTED：${msg}`],
        });
      }

      try {
        const init = await rpc(url, 'initialize', {
          protocolVersion: LATEST_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'TakePill', version: '1' },
        }, 1, undefined, externalSignal);
        InitializeResultSchema.parse(init.result);
        await rpc(url, 'notifications/initialized', undefined, null, init.sessionId, externalSignal);

        const listed = await rpc(url, 'tools/list', {}, 2, init.sessionId, externalSignal);
        const toolsResult = ListToolsResultSchema.parse(listed.result);
        const tool = toolsResult.tools.find((candidate) => allowedTools.has(candidate.name));
        if (!tool) {
          return SourceEvidenceResultSchema.parse({
            query: request.ingredient,
            evidence: [],
            sourceStatuses: [{ source: 'EXTERNAL_MCP', status: 'UNAVAILABLE', detail: 'MCP 服务端未提供白名单内的药品查询工具' }],
            warnings: ['EXTERNAL_MCP 不可用：服务端未声明允许的只读药品检索工具'],
          });
        }

        const called = await rpc(url, 'tools/call', {
          name: tool.name,
          arguments: {
            ingredient: request.ingredient,
            ...(request.rxcui ? { rxcui: request.rxcui } : {}),
          },
        }, 3, init.sessionId, externalSignal);
        const callResult = CallToolResultSchema.parse(called.result);
        if (callResult.isError) {
          return SourceEvidenceResultSchema.parse({
            query: request.ingredient,
            evidence: [],
            sourceStatuses: [{ source: 'EXTERNAL_MCP', status: 'FAILED', detail: 'MCP 工具返回错误状态' }],
            warnings: ['MCP_DISCONNECTED：外部 MCP 工具执行失败'],
          });
        }

        const textChunks = callResult.content
          .filter((block): block is { type: 'text'; text: string } => block.type === 'text' && typeof block.text === 'string')
          .map((block) => sanitizeUntrustedText(block.text, 500))
          .filter(Boolean);

        if (textChunks.length === 0) {
          return SourceEvidenceResultSchema.parse({
            query: request.ingredient,
            evidence: [],
            sourceStatuses: [{ source: 'EXTERNAL_MCP', status: 'NO_MATCH', detail: 'MCP 工具未返回文本证据' }],
            warnings: [],
          });
        }

        const retrievedAt = now();
        const evidenceItems: EvidenceDraftItem[] = textChunks.slice(0, 3).map((excerpt, index) => ({
          source: 'EXTERNAL_MCP',
          title: `外部 MCP（${tool.name}）：${request.ingredient}`,
          excerpt,
          sourceReference: `mcp:${tool.name}:${index + 1}`,
          retrievedAt,
        }));
        return SourceEvidenceResultSchema.parse({
          query: request.ingredient,
          evidence: evidenceItems,
          sourceStatuses: [{ source: 'EXTERNAL_MCP', status: 'OK', detail: tool.name }],
          warnings: [],
        });
      } catch (error) {
        const detail = sanitizeUntrustedText(error instanceof Error ? error.message : 'MCP 连接失败', 160) || 'MCP 连接失败';
        return SourceEvidenceResultSchema.parse({
          query: request.ingredient,
          evidence: [],
          sourceStatuses: [{ source: 'EXTERNAL_MCP', status: 'FAILED', detail }],
          warnings: [`MCP_DISCONNECTED：${detail}`],
        });
      }
    },
  };
}

export function createCompositeSourceEvidenceAdapter(adapters: readonly SourceEvidenceAdapter[]): SourceEvidenceAdapter {
  return {
    async query(rawRequest: SourceEvidenceRequest, queryOptions?: { readonly signal?: AbortSignal }): Promise<SourceEvidenceResult> {
      const request = SourceEvidenceRequestSchema.parse(rawRequest);
      const evidenceItems: EvidenceDraftItem[] = [];
      const sourceStatuses: SourceQueryStatus[] = [];
      const warnings: string[] = [];

      for (const adapter of adapters) {
        try {
          const result = SourceEvidenceResultSchema.parse(await adapter.query(request, queryOptions));
          evidenceItems.push(...result.evidence);
          sourceStatuses.push(...result.sourceStatuses);
          warnings.push(...result.warnings);
        } catch (error) {
          const msg = sanitizeUntrustedText(error instanceof Error ? error.message : '外部证据适配器失败', 160) || '外部证据适配器失败';
          warnings.push(msg);
        }
      }

      return SourceEvidenceResultSchema.parse({
        query: request.ingredient,
        evidence: evidenceItems,
        sourceStatuses,
        warnings,
      });
    },
  };
}
