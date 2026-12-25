import {
  ActionProposalBatchSchema,
  emptyModelSettings,
  ExplanationSchema,
  ExtractionBatchSchema,
  FAERS_LIMITATION,
  getProviderPreset,
  MedicationImageSchema,
  migrateModelSettings,
  resolveModelSlot,
  type ActionProposalBatch,
  type AnalysisResult,
  type Explanation,
  type ExtractionBatch,
  type ExtractionDraft,
  type HttpAdapter,
  type MedicationImage,
  type ModelSettings,
  type PersonaMode,
  type SourceEvidenceAdapter,
} from '@takepill/shared';
import {
  BoundedOrchestrator,
  CachedHttpJsonClient,
  createCompositeSourceEvidenceAdapter,
  createMcpSourceEvidenceAdapter,
  createPublicSourceEvidenceAdapter,
  probeMcpEndpoint,
  type BoundedOrchestrationOptions,
  type BoundedOrchestrationResult,
  type QueryRouteContext,
  type UserQueryRoute,
} from '@takepill/core/browser';
import type { ConnectionTestResult, TestProviderConnectionOptions } from '@takepill/core/factory';
import { BrowserHttpAdapter } from './adapters/browser';
import { repository } from './storage/repository';

export { emptyModelSettings, type Explanation, type ModelSettings };
export type { ConnectionTestResult };

const settingsKey = 'byok';

export interface ModelSettingsStore {
  read(): Promise<unknown>;
  write(value: ModelSettings): Promise<void>;
  readonly storageLabel?: string;
}

export interface ModelRuntimeOptions {
  readonly httpAdapter?: HttpAdapter;
  readonly allowProxy?: boolean;
}

export async function readModelSettings(store?: ModelSettingsStore): Promise<ModelSettings> {
  return migrateModelSettings(await (store ? store.read() : repository.config.read(settingsKey)));
}

function directEndpoint(value: string): URL {
  const url = new URL(value);
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const appOrigin = typeof location === 'undefined' ? undefined : location.origin;
  let decodedPath = url.pathname;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    throw new Error('请使用受信任的外部 HTTPS 或本机模型地址，不要使用本站或代理地址');
  }
  if (
    (url.protocol !== 'https:' && !(isLoopback && url.protocol === 'http:')) ||
    url.origin === appOrigin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /(?:^|\/)api\/proxy(?:\/|$)/i.test(decodedPath)
  ) {
    throw new Error('请使用受信任的外部 HTTPS 或本机模型地址，不要使用本站或代理地址');
  }
  return url;
}

function isValidDirectEndpoint(value: string): boolean {
  if (!value.trim()) return false;
  try {
    directEndpoint(value);
    return true;
  } catch {
    return false;
  }
}

export async function saveModelSettings(value: ModelSettings, store?: ModelSettingsStore): Promise<ModelSettings> {
  const migrated = migrateModelSettings(value);
  const settings: ModelSettings = {
    ...migrated,
    baseUrl: migrated.baseUrl.replace(/\/+$/, ''),
    visionBaseUrl: migrated.visionBaseUrl.replace(/\/+$/, ''),
  };
  if ((settings.baseUrl || settings.model || settings.apiKey) && (!isValidDirectEndpoint(settings.baseUrl) || !settings.model)) {
    throw new Error('主模型需要有效的服务地址与模型名。云端请用 HTTPS，本机可用 localhost。');
  }
  if (!settings.reuseMainForVision && (settings.visionBaseUrl || settings.visionModel || settings.visionApiKey)) {
    const visionPreset = getProviderPreset(settings.visionProviderId);
    const sameProvider = settings.visionProviderId === settings.providerId;
    const effectiveVisionUrl = settings.visionBaseUrl || (sameProvider ? settings.baseUrl : visionPreset.defaultBaseUrl);
    if (!isValidDirectEndpoint(effectiveVisionUrl) || !settings.visionModel) {
      throw new Error('独立视觉模型需要有效的服务地址与模型名，或留空以切换回手动输入。');
    }
  }
  if (settings.mcpUrl) directEndpoint(settings.mcpUrl);
  if (store) await store.write(settings);
  else await repository.config.write(settingsKey, settings);
  return settings;
}

export async function testProviderConnection(
  config: ModelSettings,
  options?: TestProviderConnectionOptions,
): Promise<ConnectionTestResult> {
  const { testProviderConnection: runProbe } = await import('@takepill/core/factory');
  return runProbe(migrateModelSettings(config), { mode: 'browser', ...options });
}

/** Explicit vision probe: sends one 1×1 PNG; never includes member or saved data. */
export async function testVisionCapability(
  config: ModelSettings,
  options?: TestProviderConnectionOptions,
): Promise<ConnectionTestResult> {
  const { testVisionCapability: runProbe } = await import('@takepill/core/factory');
  return runProbe(migrateModelSettings(config), { mode: 'browser', ...options });
}

function explanationPayload({ report, evidence }: AnalysisResult) {
  const findings = report.findings.filter(({ assessment, kind }) =>
    (assessment.level === 'HIGH' || assessment.level === 'MODERATE') &&
    !['ALLERGY', 'PREGNANCY', 'BREASTFEEDING', 'DRUG_CONDITION'].includes(kind),
  ).slice(0, 12).map(({ kind, assessment }) => ({ kind, level: assessment.level, evidenceIds: assessment.evidenceIds }));
  const dailyDoses = report.dailyDoses.filter(({ status }) => status === 'ABOVE_LIMIT').slice(0, 8)
    .map(({ status, total, limit, evidenceIds }) => ({ status, total, limit, evidenceIds }));
  const used = new Set([...findings.flatMap(({ evidenceIds }) => evidenceIds), ...dailyDoses.flatMap(({ evidenceIds }) => evidenceIds)]);
  const items = evidence.items.filter(({ id, source }) => used.has(id) && source !== 'EXTERNAL_MCP')
    .slice(0, 24).map((item) => ({
      id: item.id,
      source: item.source,
      // Local rules can contain user-provided labels, doses, and names. Keep the numbered reference only.
      ...(item.source === 'LOCAL_RULE' ? {} : { excerpt: item.excerpt.slice(0, 800) }),
      ...(item.source === 'OPENFDA_FAERS' ? { limitation: FAERS_LIMITATION } : {}),
    }));
  const included = new Set(items.map(({ id }) => id));
  const withIncludedRefs = <T extends { evidenceIds: string[] }>(rows: T[]) => rows.map((row) => ({
    ...row,
    evidenceIds: row.evidenceIds.filter((id) => included.has(id)),
  })).filter(({ evidenceIds }) => evidenceIds.length > 0);
  return { report: { findings: withIncludedRefs(findings), dailyDoses: withIncludedRefs(dailyDoses) }, evidence: { items } };
}

function richExplanationPayload({ report, evidence }: AnalysisResult) {
  return {
    overallRisk: report.overallRisk,
    findings: report.findings.slice(0, 20).map((f) => ({
      kind: f.kind,
      subject: f.subject,
      level: f.assessment.level,
      reason: f.assessment.reason,
      evidenceIds: f.assessment.evidenceIds,
      ...(f.spacing ? { spacingHours: f.spacing.minimumGapHours } : {}),
    })),
    dailyDoses: report.dailyDoses.slice(0, 12).map((d) => ({
      ingredient: d.ingredient,
      status: d.status,
      total: d.total,
      limit: d.limit,
      evidenceIds: d.evidenceIds,
    })),
    evidence: evidence.items.slice(0, 30).map((item) => ({
      id: item.id,
      source: item.source,
      title: item.title,
      excerpt: item.excerpt.slice(0, 500),
    })),
  };
}

export interface BrowserModel {
  readonly hasReasoning: boolean;
  readonly hasVision: boolean;
  readonly hasOrchestration: boolean;
  readonly hasMcpEndpoint: boolean;
  readonly visionDisabledReason?: string;
  createEvidenceAdapter(): SourceEvidenceAdapter;
  orchestrate?(options: Omit<BoundedOrchestrationOptions, 'model'> & { readonly model?: BoundedOrchestrationOptions['model'] }): Promise<BoundedOrchestrationResult>;
  extractMedication(image: MedicationImage): Promise<ExtractionDraft>;
  extractMedications(images: readonly MedicationImage[], userHint?: string): Promise<ExtractionBatch>;
  parseUserMedicationQuery(input: string, context?: QueryRouteContext): Promise<UserQueryRoute>;
  streamExplain(analysis: AnalysisResult, options?: { personaMode?: PersonaMode; userQuestion?: string; abortSignal?: AbortSignal }): AsyncIterable<string>;
  streamChatReply(messages: readonly { role: 'user' | 'assistant'; content: string }[], options?: { personaMode?: PersonaMode; cabinetContext?: string; abortSignal?: AbortSignal }): AsyncIterable<string>;
  explain(analysis: AnalysisResult): Promise<Explanation>;
  proposeActions(text: string): Promise<ActionProposalBatch>;
}

function validSlot(settings: ModelSettings, capability: 'text' | 'vision') {
  const slot = resolveModelSlot(settings, capability);
  if (!slot) return null;
  return isValidDirectEndpoint(slot.baseUrl) ? slot : null;
}

function visionCapabilityReason(): string {
  return '尚未配置识图模型：请在「模型与 MCP 设置」中填写支持多模态的主模型（默认自动用于识图），也可先手动输入。';
}

// No request is started until a Shell action explicitly authorized by the user calls one of these methods.
export function createBrowserModel(config: ModelSettings, options?: ModelRuntimeOptions): BrowserModel {
  const migrated = migrateModelSettings(config);
  const settings: ModelSettings = options?.allowProxy === false ? { ...migrated, proxyEnabled: false } : migrated;
  const httpAdapter = options?.httpAdapter;
  const main = validSlot(settings, 'text');
  const vision = validSlot(settings, 'vision');
  const hasReasoning = Boolean(main);
  const hasVision = Boolean(vision);
  const hasMcpEndpoint = isValidDirectEndpoint(settings.mcpUrl);
  const visionDisabledReason = hasVision ? undefined : visionCapabilityReason();

  return {
    hasReasoning,
    hasVision,
    hasOrchestration: hasReasoning,
    hasMcpEndpoint,
    ...(visionDisabledReason ? { visionDisabledReason } : {}),
    createEvidenceAdapter() {
      const adapters: SourceEvidenceAdapter[] = [
        createPublicSourceEvidenceAdapter(new CachedHttpJsonClient(httpAdapter ?? new BrowserHttpAdapter())),
      ];
      if (hasMcpEndpoint) {
        adapters.push(createMcpSourceEvidenceAdapter({ endpoint: settings.mcpUrl }));
      }
      return createCompositeSourceEvidenceAdapter(adapters);
    },
    async orchestrate(options) {
      if (!main) throw new Error('尚未配置主模型');
      const { createModelClient } = await import('@takepill/core/factory');
      const client = await createModelClient(settings, 'text', { mode: 'browser' });
      const toolModel = client.createToolModel?.();
      if (!toolModel) throw new Error('当前模型没有受限工具编排能力');
      return new BoundedOrchestrator({ ...options, model: toolModel }).run();
    },
    async extractMedication(image) {
      const batch = await this.extractMedications([image]);
      return batch.items[0]!;
    },
    async extractMedications(images, userHint) {
      if (!vision) throw new Error(visionDisabledReason ?? '尚未配置视觉模型，请手动输入');
      const parsedImages = images.slice(0, 4).map((img) => MedicationImageSchema.parse(img));
      if (parsedImages.length === 0) throw new Error('至少需要 1 张图片');
      try {
        const { createModelClient } = await import('@takepill/core/factory');
        const client = await createModelClient(settings, 'vision', { mode: 'browser' });
        if (client.extractMedications) {
          const { batch } = await client.extractMedications(parsedImages, userHint);
          return ExtractionBatchSchema.parse(batch);
        }
        const { draft } = await client.extractMedication(parsedImages[0]!.bytes, parsedImages[0]!.mediaType);
        return ExtractionBatchSchema.parse({ items: [draft] });
      } catch (error) {
        if (error instanceof Error && error.message.includes('白名单')) {
          throw error;
        }
        throw new Error('视觉模型不可用。请检查视觉支持、API Key 和浏览器跨域（CORS）权限，或改用手动输入。');
      }
    },
    async parseUserMedicationQuery(input, context) {
      if (!main) throw new Error('尚未配置主模型');
      const { createModelClient } = await import('@takepill/core/factory');
      const client = await createModelClient(settings, 'text', { mode: 'browser' });
      if (!client.parseUserMedicationQuery) throw new Error('当前模型客户端不支持自然语言路由解析');
      return client.parseUserMedicationQuery(input, context);
    },
    async *streamExplain(analysis, streamOptions) {
      if (!main) throw new Error('尚未配置主模型');
      const { createModelClient } = await import('@takepill/core/factory');
      const client = await createModelClient(settings, 'text', { mode: 'browser' });
      if (!client.streamExplain) throw new Error('当前模型客户端不支持流式解释');
      yield* client.streamExplain(analysis, {
        payload: richExplanationPayload(analysis),
        ...(streamOptions?.personaMode ? { personaMode: streamOptions.personaMode } : {}),
        ...(streamOptions?.userQuestion ? { userQuestion: streamOptions.userQuestion } : {}),
        ...(streamOptions?.abortSignal ? { abortSignal: streamOptions.abortSignal } : {}),
      });
    },
    async *streamChatReply(messages, streamOptions) {
      if (!main) throw new Error('尚未配置主模型');
      const { createModelClient } = await import('@takepill/core/factory');
      const client = await createModelClient(settings, 'text', { mode: 'browser' });
      if (!client.streamChatReply) throw new Error('当前模型客户端不支持流式对话');
      yield* client.streamChatReply(messages, streamOptions);
    },
    async proposeActions(text) {
      if (!main) throw new Error('尚未配置主模型，可使用本地演示。');
      try {
        const { createModelClient } = await import('@takepill/core/factory');
        const client = await createModelClient(settings, 'text', { mode: 'browser' });
        return ActionProposalBatchSchema.parse(await client.proposeActions(text));
      } catch {
        throw new Error('未能提取可核对的操作草稿。未修改家庭档案或药箱。');
      }
    },
    async explain(analysis) {
      if (!main) throw new Error('尚未配置主模型，仍可查看本地药库结果');
      const payload = explanationPayload(analysis);
      if (payload.evidence.items.length === 0) throw new Error('本轮没有适合发送给模型的必要证据，请查看本地结果');
      try {
        const { createModelClient } = await import('@takepill/core/factory');
        const client = await createModelClient(settings, 'text', { mode: 'browser' });
        const response = await client.explain(analysis, payload);
        const explanation = ExplanationSchema.parse(typeof response === 'string' ? JSON.parse(response) : response);
        const validIds = new Set(payload.evidence.items.map(({ id }) => id));
        if (explanation.claims.some(({ evidenceIds }) => evidenceIds.some((id) => !validIds.has(id)))) {
          throw new Error('解释引用了未发送的证据');
        }
        return payload.evidence.items.some(({ source }) => source === 'OPENFDA_FAERS') && !explanation.disclaimers.includes(FAERS_LIMITATION)
          ? { ...explanation, disclaimers: [...explanation.disclaimers, FAERS_LIMITATION] }
          : explanation;
      } catch {
        throw new Error('没有取得可核对的模型解释。请检查 API Key 和浏览器跨域（CORS）权限；本地结果仍可用。');
      }
    },
  };
}

// A protocol initialization probe, not an evidence request or a call carrying member/model data.
export async function testMcpConnection(endpoint: string): Promise<void> {
  const url = directEndpoint(endpoint.trim());
  await probeMcpEndpoint(url.href, { timeoutMs: 5000 });
}
