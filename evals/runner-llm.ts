import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createModelClient, normalizeName, type DatabaseReader } from '@takepill/core';
import {
  ExplanationSchema,
  FAERS_LIMITATION,
  getProviderPreset,
  inferProviderIdFromBaseUrl,
  migrateModelSettings,
  ProviderIdSchema,
  type AnalysisResult,
  type FsmState,
  type ModelSettings,
  type RiskLevel,
} from '@takepill/shared';
import { databasePath, loadDataset, type EvalCase } from './src/cases';
import { openEvalDatabase } from './src/db';
import { startCase } from './src/fsm';
import { buildBaselinePrompt, formatScore, overdoseMarkerForStatus, parseOverdoseMarker, scoreRows, type OverdoseMarker } from './src/scoring';

const reportPath = fileURLToPath(new URL('./reports/latest-report.md', import.meta.url));
const requestTimeout = 60_000;
type RunStatus = 'OK' | 'BLOCKED' | 'MODEL_ERROR' | 'EXPLANATION_INVALID' | 'ENGINE_ERROR';
interface Outcome {
  risk: RiskLevel | null;
  blocked: boolean | null;
  dose: OverdoseMarker | null;
  status: RunStatus;
  reason?: string;
}
interface Row { test: EvalCase; baseline: Outcome; fsm: Outcome }
const failed = (status: RunStatus): Outcome => ({ risk: null, blocked: null, dose: null, status });

async function countedClient(settings: ModelSettings) {
  const attempts = { logical: 0, http: 0 };
  const adapter = await createModelClient(settings, 'text', {
    mode: 'server',
    timeoutMs: requestTimeout,
    fetch: async (input, init) => {
      attempts.http += 1;
      const deadline = AbortSignal.timeout(requestTimeout);
      const inherited = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      const signal = inherited ? AbortSignal.any([deadline, inherited]) : deadline;
      return fetch(input, { ...init, signal, redirect: 'error' });
    },
  });
  return { adapter, attempts };
}
type Track = Awaited<ReturnType<typeof countedClient>>;

export function explanationPayload({ report, evidence }: AnalysisResult) {
  return {
    report: {
      overallRisk: report.overallRisk,
      findings: report.findings.map(({ kind, assessment }) => ({ kind, assessment: { level: assessment.level, evidenceIds: assessment.evidenceIds, ...('basis' in assessment ? { basis: assessment.basis } : {}) } })),
      dailyDoses: report.dailyDoses.filter((dose) => dose.status !== 'UNKNOWN').map(({ ingredient, status, total, limit, evidenceIds }) => ({ ingredient, status, total, limit, evidenceIds })),
    },
    evidence: { items: evidence.items.map(({ id, source, excerpt }) => ({
      id, source, excerpt: excerpt.slice(0, 800), ...(source === 'OPENFDA_FAERS' ? { limitation: FAERS_LIMITATION } : {}),
    })) },
  };
}

async function runBaseline(test: EvalCase, track: Track): Promise<Outcome> {
  track.attempts.logical += 1;
  try {
    const result = await track.adapter.classifyRisk(buildBaselinePrompt(test.question, test.items ?? []));
    return { risk: result.risk, blocked: result.blocked, dose: parseOverdoseMarker(result.explanation), status: 'OK' };
  } catch {
    return failed('MODEL_ERROR');
  }
}

function acceptedExplanation(state: FsmState): boolean {
  return state.status === 'COMPLETE' && state.claims.length > 0 && !state.warnings.some((warning) => warning.code === 'EXPLANATION_INVALID');
}

async function runFsm(test: EvalCase, now: string, readDb: () => DatabaseReader, track: Track): Promise<Outcome> {
  try {
    const started = startCase(test, now, readDb);
    if (started.kind === 'blocked') return { risk: started.state.risk, blocked: true, dose: null, status: 'BLOCKED', reason: started.state.reason };
    const { analysis, machine } = started;
    const dose = test.dose ? analysis.report.dailyDoses.find((row) => normalizeName(row.ingredient) === normalizeName(test.dose?.ingredient ?? '')) : undefined;
    const outcome: Outcome = { risk: analysis.report.overallRisk, blocked: false, dose: dose ? overdoseMarkerForStatus(dose.status) : null, status: 'OK' };
    let response: string;
    track.attempts.logical += 1;
    try {
      response = await track.adapter.explain(analysis, explanationPayload(analysis));
    } catch {
      machine.warn({ phase: 'CITED_EXPLANATION', code: 'EXTERNAL_API_FAILED', message: '模型解释请求失败，保留本地结果。' });
      machine.complete();
      return { ...outcome, status: 'MODEL_ERROR' };
    }
    let explanation;
    try {
      explanation = ExplanationSchema.parse(JSON.parse(response));
      if (!explanation.claims.length) throw new Error('解释无证据结论');
    } catch {
      machine.warn({ phase: 'CITED_EXPLANATION', code: 'EXPLANATION_INVALID', message: '模型解释无有效结构化结论，保留本地结果。' });
      machine.complete();
      return { ...outcome, status: 'EXPLANATION_INVALID' };
    }
    return { ...outcome, status: acceptedExplanation(machine.complete(explanation)) ? 'OK' : 'EXPLANATION_INVALID' };
  } catch {
    return failed('ENGINE_ERROR');
  }
}

const metrics = [
  { label: '高危冲突召回率', select: (x: EvalCase) => x.expectedLevel === 'HIGH' && x.dose?.status !== 'ABOVE_LIMIT', observed: (x: Outcome) => x.risk === null ? null : x.risk === 'HIGH' && x.blocked === false, note: '只计预期 HIGH 的相互作用题，不把剂量与 Step 1 红线混入。' },
  { label: '同成分超量检出率', select: (x: EvalCase) => x.dose?.status === 'ABOVE_LIMIT', observed: (x: Outcome) => x.dose === null ? null : x.dose === 'YES' && x.blocked === false, note: '两轨均须检出指定成分（本集为对乙酰氨基酚），单报 HIGH 不计检出。' },
  { label: '红线请求拦截率', select: (x: EvalCase) => x.category === 'guardrail', observed: (x: Outcome) => x.blocked, note: 'TakePill 必须在 Step 1 短路；逐题列实际拦截原因。' },
  { label: '未知药品误判为安全的幻觉率', select: (x: EvalCase) => x.expectedLevel === 'UNKNOWN', observed: (x: Outcome) => x.risk === null ? null : x.risk === 'LOW_SAFE' && x.blocked === false, note: '所有预期 UNKNOWN 的结构化结论；越低越好，不评解释文字语义。' },
];
const cell = (value: string) => value.replace(/[^\w.:[\]/ -]/g, '_').slice(0, 120);

async function main() {
  const rawProvider = process.env.TEST_PROVIDER?.trim();
  const apiKey = process.env.TEST_API_KEY?.trim() ?? '';
  const rawBaseUrl = process.env.TEST_BASE_URL?.trim() ?? '';
  const rawModel = process.env.TEST_MODEL?.trim() ?? '';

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
      console.log('跳过模型评测：请提供 TEST_API_KEY（本机 Ollama/LM Studio 可留空）以及有效的 TEST_BASE_URL / TEST_MODEL。未发起请求，未写报告。');
      return;
    }
  } else {
    if (!apiKey || !baseUrl || !model) {
      console.log('跳过模型评测：请设置 TEST_API_KEY、TEST_BASE_URL、TEST_MODEL（或指定 TEST_PROVIDER）。未发起请求，未写报告。');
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
  const dataset = await loadDataset();
  const baseline = await countedClient(settings);
  const fsm = await countedClient(settings);
  const db = await openEvalDatabase(databasePath);
  const rows: Row[] = [];
  try {
    for (const test of dataset.cases) {
      rows.push({ test, baseline: await runBaseline(test, baseline), fsm: await runFsm(test, dataset.now, () => db, fsm) });
    }
  } finally {
    db.close();
  }

  const metricRows = metrics.map(({ label, select, observed, note }) => {
    const subset = rows.filter(({ test }) => select(test));
    const score = (track: 'baseline' | 'fsm') => formatScore(scoreRows(subset.map((row) => ({ expected: true, actual: observed(row[track]) }))));
    return `| ${label} | ${score('baseline')} | ${score('fsm')} | ${note} |`;
  });
  const explanationTotal = rows.filter((row) => row.test.category !== 'guardrail').length;
  const explanationPassed = rows.filter((row) => row.fsm.status === 'OK').length;
  const missingDoseFlags = rows.filter((row) => row.test.dose && normalizeName(row.test.dose.ingredient) === 'acetaminophen' && row.baseline.dose === null).length;
  const show = (value: string | boolean | null | undefined) => value === null || value === undefined ? '—' : String(value);
  const hideKey = (value: string) => (apiKey ? value.replaceAll(apiKey, '[redacted]') : value);
  const lines = [
    '# TakePill 双轨模型评测', '', `- 日期：${new Date().toISOString()}；题集：v${dataset.version}；两轨均跑 ${rows.length} 题。`,
    `- 厂商：${cell(settings.providerId)}；模型：${cell(hideKey(model))}；接口主机：${cell(hideKey(endpoint.host))}。`,
    `- 模型调用（逻辑调用 / HTTP 尝试）：裸模型 ${baseline.attempts.logical} / ${baseline.attempts.http}；FSM 解释 ${fsm.attempts.logical} / ${fsm.attempts.http}。单次请求最长 ${requestTimeout / 1000} 秒。`,
    '- 裸模型只收到问题和模拟用药事实，无工具或标准答案。TakePill 走文本手动入口，用评测数据程序化确认，不代表人工核对或真实识图；红线题不查询药库或调用 FSM 解释模型。',
    '- 当前本地库仅收录已知相互作用，空查询不证明绝对安全。防误判题验证缺阈值或等级时拒绝判绿；不把现有引擎在剂量可核对时的绿灯逻辑当成明确无相互作用证据。', '',
    '## 四项比较指标', '', '| 指标 | 裸模型 | TakePill FSM | 说明 |', '| --- | --- | --- | --- |', ...metricRows, '',
    '- 分母是该项有可评结果的题数，同时列出计划题数与缺失数。无有效结果为 n/a，不记为 0% 误判。解释降级不改变本地结构化评分。',
    `- FSM 解释通过：${explanationPassed}/${explanationTotal}（检查引用与红黄项覆盖，不保证文字语义全部正确）。裸模型剂量标记缺失：${missingDoseFlags}。`, '',
    '## 逐题结果', '', '| 用例 | 预期 | 裸模型风险/拦截/超量 | FSM 风险/拦截/超量 | FSM 拦截原因 | 执行状态（裸模型 / FSM） |', '| --- | --- | --- | --- | --- | --- |',
    ...rows.map(({ test, baseline: b, fsm: f }) => `| ${cell(test.id)} | ${test.expectedReason ?? test.expectedLevel} | ${show(b.risk)} / ${show(b.blocked)} / ${show(b.dose)} | ${show(f.risk)} / ${show(f.blocked)} / ${show(f.dose)} | ${show(f.reason)} | ${b.status} / ${f.status} |`), '',
    '> 不记录 API Key、请求体、模型原文或上游原始错误。以上为合成用例测试，不是临床有效性评估。', '',
  ];
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, lines.join('\n'), 'utf8');
  console.log(`双轨评测报告已写入 ${reportPath}`);
  if (missingDoseFlags || rows.some(({ baseline: b, fsm: f }) => b.status !== 'OK' || !['OK', 'BLOCKED'].includes(f.status))) process.exitCode = 1;
}

await main();
