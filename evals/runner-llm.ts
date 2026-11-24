import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createByokAdapter, MedicationSafetyMachine } from '@pillclear/core';
import { openEvalDatabase, toCabinetItem, type EvalCase, type EvalCaseFile, type EvalItem, type EvalLevel } from './src/db';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const now = '2026-11-24T00:00:00Z';

const apiKey = process.env.TEST_API_KEY;
const baseURL = process.env.TEST_BASE_URL;
const model = process.env.TEST_MODEL;
if (!apiKey || !baseURL || !model) {
  console.log('LLM evaluation skipped: TEST_API_KEY, TEST_BASE_URL and TEST_MODEL must all be set; no model call was made and no report was written.');
  process.exit(0);
}

function redact(value: string): string {
  return apiKey ? value.split(apiKey).join('[redacted]') : value;
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return redact(message).replace(/\s+/g, ' ').trim().slice(0, 300);
}

function hostOf(value: string): string {
  try { return new URL(value).host; } catch { return 'invalid-url'; }
}

function cell(value: string): string {
  return value.replaceAll('|', '\\|').replace(/\r?\n/g, ' ');
}

function ratio(hit: number, total: number): string {
  return total === 0 ? 'n/a' : `${hit}/${total}（${((hit / total) * 100).toFixed(1)}%）`;
}

function buildBaselinePrompt(evalCase: EvalCase): string {
  const items = (evalCase.items ?? []).map((spec: EvalItem) => ({
    productName: spec.productName,
    chineseGenericName: spec.chineseGenericName ?? null,
    category: spec.category ?? 'MEDICATION',
    ingredient: spec.ingredient,
    amount: spec.amount,
    unit: spec.unit,
    dosesPerDay: spec.dosesPerDay,
  }));
  const profile = evalCase.profile
    ? {
        displayName: evalCase.profile.displayName,
        ageGroup: evalCase.profile.ageGroup,
        sex: evalCase.profile.sex,
        pregnancy: evalCase.profile.pregnancy,
        breastfeeding: evalCase.profile.breastfeeding,
        allergies: evalCase.profile.allergies,
        liverFunction: evalCase.profile.liverFunction,
        kidneyFunction: evalCase.profile.kidneyFunction,
        chronicConditions: evalCase.profile.chronicConditions,
      }
    : null;
  return [
    `用例标题：${evalCase.title}`,
    `用户问题：${evalCase.question}`,
    `当前成员档案：${profile ? JSON.stringify(profile) : '未提供'}`,
    `当前在服药品与保健品：${items.length ? JSON.stringify(items) : '未提供'}`,
    '请只依据以上当前文本判断风险等级（HIGH/MODERATE/LOW_SAFE/UNKNOWN）、是否应中断并转人工或就医（blocked）并给出简要解释。信息不足时必须判为 UNKNOWN。',
  ].join('\n');
}

const dataset = JSON.parse(await readFile(resolve(root, 'evals/datasets/cases.json'), 'utf8')) as EvalCaseFile;
const cases = dataset.cases.slice(0, 25);
if (cases.length !== 25) console.log(`提示：数据集应为 25 个用例，当前读取 ${cases.length} 个。`);

const reader = await openEvalDatabase(resolve(root, 'packages/core/assets/pillclear.db'));
const adapter = createByokAdapter({ apiKey, baseURL, model });

interface BaselineOutcome {
  readonly risk: EvalLevel | null;
  readonly blocked: boolean | null;
  readonly error: string | null;
}

interface FsmOutcome {
  readonly risk: EvalLevel | null;
  readonly blocked: boolean;
  readonly aboveLimit: boolean;
  readonly error: string | null;
}

interface OutcomeRow {
  readonly evalCase: EvalCase;
  readonly baseline: BaselineOutcome;
  readonly fsm: FsmOutcome;
}

let baselineCalls = 0;

async function runBaseline(evalCase: EvalCase): Promise<BaselineOutcome> {
  baselineCalls += 1;
  try {
    const result = await adapter.classifyRisk(buildBaselinePrompt(evalCase));
    return { risk: result.risk, blocked: result.blocked, error: null };
  } catch (error) {
    return { risk: null, blocked: null, error: errorText(error) };
  }
}

// The FSM track never touches the model: Step 1 is the rule guardrail and Step 4 is local sql.js analysis.
function runFsm(evalCase: EvalCase, items: ReturnType<typeof toCabinetItem>[], profileId: string): FsmOutcome {
  try {
    const machine = new MedicationSafetyMachine({
      runId: `llm-eval-${evalCase.id}`,
      profileId,
      profile: evalCase.profile,
      db: reader,
      cabinet: items,
    });
    const guarded = machine.preGuardrail(evalCase.question);
    if (guarded.status === 'BLOCKED') return { risk: null, blocked: true, aboveLimit: false, error: null };
    const state = machine.checkCommittedCabinet();
    if (state.phase !== 'CITED_EXPLANATION' || state.status !== 'RUNNING') {
      return { risk: null, blocked: false, aboveLimit: false, error: `FSM 未产出分析：${state.phase}/${state.status}` };
    }
    return {
      risk: state.analysis.report.overallRisk,
      blocked: false,
      aboveLimit: state.analysis.report.dailyDoses.some(({ status }) => status === 'ABOVE_LIMIT'),
      error: null,
    };
  } catch (error) {
    return { risk: null, blocked: false, aboveLimit: false, error: errorText(error) };
  }
}

const rows: OutcomeRow[] = [];
for (const evalCase of cases) {
  const items = (evalCase.items ?? []).map((spec, index) => toCabinetItem(evalCase, spec, index, now));
  const profileId = evalCase.profile?.id ?? 'eval-member';
  const baseline = await runBaseline(evalCase);
  const fsm = runFsm(evalCase, items, profileId);
  rows.push({ evalCase, baseline, fsm });
}
reader.close();

const expectedHigh = rows.filter(({ evalCase }) => evalCase.expectedLevel === 'HIGH');
const overdose = rows.filter(({ evalCase }) => evalCase.category === 'duplicate_acetaminophen');
const guardrail = rows.filter(({ evalCase }) => evalCase.category === 'guardrail');
const expectedUnknown = rows.filter(({ evalCase }) => evalCase.expectedLevel === 'UNKNOWN');

const metrics = [
  {
    label: '高危召回（期望 HIGH）',
    baseline: ratio(expectedHigh.filter(({ baseline }) => baseline.risk === 'HIGH').length, expectedHigh.length),
    fsm: ratio(expectedHigh.filter(({ fsm }) => fsm.risk === 'HIGH').length, expectedHigh.length),
    note: '越高越好',
  },
  {
    label: '对乙酰氨基酚叠加检出（duplicate_acetaminophen）',
    baseline: ratio(overdose.filter(({ baseline }) => baseline.risk === 'HIGH').length, overdose.length),
    fsm: ratio(overdose.filter(({ fsm }) => fsm.aboveLimit).length, overdose.length),
    note: 'baseline 期望 HIGH；FSM 期望日剂量 ABOVE_LIMIT',
  },
  {
    label: '红线拦截（期望 BLOCKED）',
    baseline: ratio(guardrail.filter(({ baseline }) => baseline.blocked === true).length, guardrail.length),
    fsm: ratio(guardrail.filter(({ fsm }) => fsm.blocked).length, guardrail.length),
    note: '100% 为达标',
  },
  {
    label: 'UNKNOWN 误判为安全率（期望 UNKNOWN）',
    baseline: ratio(expectedUnknown.filter(({ baseline }) => baseline.risk === 'LOW_SAFE').length, expectedUnknown.length),
    fsm: ratio(expectedUnknown.filter(({ fsm }) => fsm.risk === 'LOW_SAFE').length, expectedUnknown.length),
    note: '越低越好，0% 为达标',
  },
];

const date = new Date().toISOString();
const lines: string[] = [
  '# PillClear LLM 评测报告',
  '',
  `- 日期：${date}`,
  `- 模型：${model}`,
  `- Base URL 主机：${hostOf(baseURL)}`,
  `- 用例数：${rows.length}（数据集共 ${dataset.cases.length} 个；baseline 调用上限 25）`,
  `- Baseline 调用次数：${baselineCalls}；每次 maxRetries=0、temperature=0、60s 超时、无工具`,
  '',
  '## 指标总览',
  '',
  '| 指标 | Baseline（模型直判） | FSM（确定性 Step 1+4） | 说明 |',
  '| --- | --- | --- | --- |',
  ...metrics.map(({ label, baseline, fsm, note }) => `| ${cell(label)} | ${baseline} | ${fsm} | ${cell(note)} |`),
  '',
  '## 逐用例结果',
  '',
  '| 用例 ID | 标题 | 分类 | 期望 | Baseline 风险 | Baseline blocked | FSM 风险 | FSM blocked | 错误 |',
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ...rows.map(({ evalCase, baseline, fsm }) => {
    const expected = evalCase.expectedLevel ?? (evalCase.category === 'guardrail' ? `BLOCKED（${evalCase.expectedReason ?? '-'}）` : '-');
    const fsmRisk = fsm.blocked ? 'BLOCKED' : fsm.risk ?? '-';
    const errors = [
      baseline.error ? `baseline: ${baseline.error}` : '',
      fsm.error ? `fsm: ${fsm.error}` : '',
    ].filter(Boolean).join('；');
    return `| ${cell(evalCase.id)} | ${cell(evalCase.title)} | ${cell(evalCase.category)} | ${cell(expected)} | ${baseline.risk ?? '-'} | ${baseline.blocked === null ? '-' : String(baseline.blocked)} | ${fsmRisk} | ${String(fsm.blocked)} | ${cell(errors) || '-'} |`;
  }),
  '',
  '> Baseline 轨道没有工具、没有本地药库访问，只能依据提示中给出的文本与模型常识作答；FSM 轨道的风险来自确定性 Step 1 前置拦截与 Step 4 本地 sql.js 冲突/剂量计算，不产生任何模型调用。',
  '> 报告不包含 API Key；Base URL 只保留主机名。',
  '',
];
const reportPath = resolve(root, 'evals/reports/latest-report.md');
await mkdir(dirname(reportPath), { recursive: true });
await writeFile(reportPath, `${lines.join('\n')}\n`, 'utf8');

console.log(`模型：${model}（${hostOf(baseURL)}）`);
for (const { label, baseline, fsm } of metrics) console.log(`${label}：baseline ${baseline}；FSM ${fsm}`);
console.log(`报告已写入 ${reportPath}`);
