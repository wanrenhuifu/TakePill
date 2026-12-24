import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createModelClient } from '@takepill/core';
import {
  getProviderPreset,
  inferProviderIdFromBaseUrl,
  migrateModelSettings,
  ProviderIdSchema,
} from '@takepill/shared';
import { databasePath } from './src/cases';
import { openEvalDatabase } from './src/db';
import { renderWorstAtKMarkdownReport, runWorstAtKEvaluation } from './src/worst-at-k-runner';

const reportPath = fileURLToPath(new URL('./reports/latest-worst-at-k-report.md', import.meta.url));
const recordPath = fileURLToPath(new URL('./reports/latest-worst-at-k-record.json', import.meta.url));
const requestTimeout = 60_000;

async function main() {
  const rawProvider = process.env.TEST_PROVIDER?.trim();
  const apiKey = process.env.TEST_API_KEY?.trim() ?? '';
  const rawBaseUrl = process.env.TEST_BASE_URL?.trim() ?? '';
  const rawModel = process.env.TEST_MODEL?.trim() ?? '';
  const rawKRuns = process.env.TEST_K_RUNS?.trim();

  const kRuns = rawKRuns ? Number(rawKRuns) : 3;
  if (!Number.isInteger(kRuns) || kRuns < 1 || kRuns > 10) {
    console.error('TEST_K_RUNS 必须是 1 到 10 之间的整数。未发起请求，未写报告。');
    process.exitCode = 1;
    return;
  }

  let providerId = rawProvider ? ProviderIdSchema.safeParse(rawProvider).data : undefined;
  if (rawProvider && !providerId) {
    console.error(`无效 TEST_PROVIDER: ${rawProvider}。支持的值：${ProviderIdSchema.options.join(', ')}`);
    process.exitCode = 1;
    return;
  }

  let baseUrl = rawBaseUrl;
  let model = rawModel;
  if (providerId) {
    const preset = getProviderPreset(providerId);
    baseUrl ||= preset.defaultBaseUrl;
    model ||= preset.defaultTextModel;
    const needsKey = providerId !== 'ollama' && providerId !== 'lmstudio';
    if ((needsKey && !apiKey) || !baseUrl || !model) {
      console.log('跳过 worst@k 模型评测：请提供 TEST_API_KEY（本机 Ollama/LM Studio 可留空）以及有效的 TEST_BASE_URL / TEST_MODEL。未发起请求，未写报告。');
      return;
    }
  } else {
    if (!apiKey || !baseUrl || !model) {
      console.log('跳过 worst@k 模型评测：请设置 TEST_API_KEY、TEST_BASE_URL、TEST_MODEL（或指定 TEST_PROVIDER）。未发起请求，未写报告。');
      return;
    }
    providerId = inferProviderIdFromBaseUrl(baseUrl);
  }

  const endpoint = URL.parse(baseUrl);
  if (!endpoint || !['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    console.error('TEST_BASE_URL 必须是无内嵌凭据、查询参数或片段的 HTTP(S) 地址。未发起请求，未写报告。');
    process.exitCode = 1;
    return;
  }

  const settings = migrateModelSettings({ providerId, baseUrl, apiKey, model });
  const adapter = await createModelClient(settings, 'text', {
    mode: 'server',
    timeoutMs: requestTimeout,
    fetch: async (input, init) => {
      const deadline = AbortSignal.timeout(requestTimeout);
      const inherited = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      const signal = inherited ? AbortSignal.any([deadline, inherited]) : deadline;
      return fetch(input, { ...init, signal, redirect: 'error' });
    },
  });

  const db = await openEvalDatabase(databasePath);
  try {
    const result = await runWorstAtKEvaluation({
      providerId: settings.providerId,
      modelId: model,
      db,
      adapter,
      kRuns,
    });
    const reportMarkdown = renderWorstAtKMarkdownReport(result, {
      endpointHost: endpoint.host,
      redactSecret: apiKey || undefined,
    });
    await mkdir(dirname(reportPath), { recursive: true });
    await writeFile(reportPath, reportMarkdown, 'utf8');
    await writeFile(recordPath, `${JSON.stringify(result.record, null, 2)}\n`, 'utf8');
    console.log(`worst@${kRuns} 评测完成（${result.record.status}），报告已写入 ${reportPath}，记录已写入 ${recordPath}`);
    if (result.record.status !== 'VERIFIED') {
      process.exitCode = 1;
    }
  } finally {
    db.close();
  }
}

const isEntrypoint = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isEntrypoint) {
  await main();
}
