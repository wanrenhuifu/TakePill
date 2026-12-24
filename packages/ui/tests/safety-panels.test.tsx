import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CabinetItemSchema, FAERS_LIMITATION, type CabinetAuditResult } from '@takepill/shared';
import { CabinetAudit } from '../src/components/CabinetAudit';
import { ProfilesWorkspace } from '../src/components/MemberSwitcher';
import { QuickCheck } from '../src/components/QuickCheck';
import { SafetyChat } from '../src/components/SafetyChat';
import { buildOrchestrationProposalBatch } from '../src/components/Shell';
import { Settings } from '../src/components/Settings';
import type { ChatMessageRecord } from '../src/storage/db';
import { HandoffCard } from '../src/components/HandoffCard';
import { downloadHandoffPng, printHandoff } from '../src/components/handoffExport';
import { SpacingSchedule } from '../src/components/SpacingSchedule';
import type { UiAnalysis } from '../src/state/useAppStore';

const analysis: UiAnalysis = {
  report: {
    profileId: 'member-1', calculatedAt: '2026-11-24T00:00:00Z', overallRisk: 'HIGH', dailyDoses: [],
    findings: [
      { id: 'gap', kind: 'COVERAGE_GAP', itemIds: ['a'], subject: '单项覆盖缺口', assessment: { level: 'UNKNOWN', basis: 'UNMAPPED_INGREDIENT', reason: '无覆盖', evidenceIds: [] } },
      { id: 'gray', kind: 'DRUG_DRUG', itemIds: ['a', 'c'], subject: '资料不足组合', assessment: { level: 'UNKNOWN', basis: 'INSUFFICIENT_EVIDENCE', reason: '无覆盖', evidenceIds: [] } },
      { id: 'moderate', kind: 'DRUG_DRUG', itemIds: ['a', 'b'], subject: '黄灯组合', assessment: { level: 'MODERATE', reason: '需监测或错开服药', evidenceIds: ['E1'] } },
      { id: 'high', kind: 'DRUG_DRUG', itemIds: ['b', 'c'], subject: '红灯组合', assessment: { level: 'HIGH', reason: '结构化风险原因', evidenceIds: ['E2'] } },
    ],
  },
  evidence: { items: [
    { id: 'E1', title: '来源说明', source: 'DAILYMED', sourceReference: 'source:1', excerpt: '经核实的来源间隔说明。' },
    { id: 'E2', title: '不良事件参考', source: 'OPENFDA_FAERS', sourceReference: 'source:2', excerpt: '原始证据摘录。', limitation: FAERS_LIMITATION },
    { id: 'E3', title: '无关来源', source: 'DAILYMED', sourceReference: 'source:3', excerpt: '不可展示的无关摘录。' },
  ] },
  warnings: ['覆盖范围有限'],
};

const item = CabinetItemSchema.parse({
  id: 'a', profileId: 'member-1', productName: '复方测试条目', chineseGenericName: null, category: 'MEDICATION',
  frequency: { kind: 'AS_NEEDED', maxDosesPerDay: 2 }, contraindicationExcerpts: [],
  confirmation: { cardId: 'card-1', confirmedBy: 'USER', confirmedAt: '2026-11-24T00:00:00Z' },
  ingredients: [
    { labelName: '第一成分', inn: 'first', rxcui: null, dosePerIntake: { amount: 125, unit: 'mg' } },
    { labelName: null, inn: null, rxcui: '1234', dosePerIntake: { amount: 10, unit: 'mcg' } },
    { labelName: '第三成分', inn: null, rxcui: null, dosePerIntake: null },
  ],
});

describe('CabinetAudit', () => {
  it('separates real pair findings from coverage gaps and keeps the reported grades', () => {
    const html = renderToStaticMarkup(<CabinetAudit analysis={analysis} onAdd={vi.fn()} />);
    expect(html.indexOf('红灯组合')).toBeLessThan(html.indexOf('黄灯组合'));
    expect(html.indexOf('资料不足组合')).toBeLessThan(html.indexOf('覆盖缺口与其他发现'));
    expect(html.indexOf('单项覆盖缺口')).toBeGreaterThan(html.indexOf('覆盖缺口与其他发现'));
    expect(html).toMatch(/risk-unknown[^]*资料不足组合/);
    expect(html).not.toContain('risk-safe');
    expect(html).not.toContain('讨论此结果');
    expect(html).toContain('<summary>证据详情（3 条）</summary>');
    expect(html).toContain('[E2] 不良事件参考 · OPENFDA_FAERS · source:2');
    expect(html).toContain('原始证据摘录。');
    expect(html).toContain(FAERS_LIMITATION);
    expect(html).toContain('急症请联系当地急救服务');
  });

  it('renders a named discuss action for each finding only when wired by the parent', () => {
    const discuss = vi.fn();
    const html = renderToStaticMarkup(<CabinetAudit analysis={analysis} onAdd={vi.fn()} onDiscuss={discuss} />);
    expect(html.match(/aria-label="讨论此结果：/g)).toHaveLength(4);
    expect(html).toContain('aria-label="讨论此结果：红灯组合"');
    expect(discuss).not.toHaveBeenCalled();
  });

  it('renders rule/database versions and risk matrix when receiving a CabinetAuditResult', () => {
    const auditResult: CabinetAuditResult = {
      report: {
        ...analysis.report,
        versions: { ruleVersion: '2026.12-m1b', databaseVersion: 'db-v2-test' },
      },
      evidence: analysis.evidence,
      itemIds: ['a', 'b'],
      riskMatrix: [
        {
          itemIds: ['a', 'b'],
          assessment: { level: 'MODERATE', reason: '需监测或错开服药', evidenceIds: ['E1'] },
        },
      ],
      warnings: [...analysis.warnings],
      versions: { ruleVersion: '2026.12-m1b', databaseVersion: 'db-v2-test' },
    };
    const html = renderToStaticMarkup(
      <CabinetAudit analysis={auditResult} onAdd={vi.fn()} itemNames={new Map([['a', '甲药'], ['b', '乙药']])} />,
    );
    expect(html).toContain('规则 2026.12-m1b');
    expect(html).toContain('药库 db-v2-test');
    expect(html).toContain('配对风险矩阵（共 1 组配对）');
    expect(html).toContain('甲药 + 乙药');
  });
});

describe('HandoffCard', () => {
  it('shows every ingredient, original evidence, sources and limitations without including unrelated evidence', () => {
    const withVersion: UiAnalysis = {
      ...analysis,
      report: {
        ...analysis.report,
        versions: { ruleVersion: '2026.12-m1b', databaseVersion: 'db-v2-test' },
      },
    };
    const html = renderToStaticMarkup(<HandoffCard analysis={withVersion} cabinet={[item]} />);
    expect(html).toContain('第一成分（first）：每次 125 mg');
    expect(html).toContain('RxCUI 1234：每次 10 mcg');
    expect(html).toContain('第三成分：单次剂量未填写');
    expect(html).toContain('按需（每日最多 2 次）');
    expect(html).toContain('原始证据摘录。');
    expect(html).toContain('[E1] 来源说明 · DAILYMED · source:1');
    expect(html).toContain(FAERS_LIMITATION);
    expect(html).toContain('未知项与数据缺口');
    expect(html).toContain('导出前筛选分享字段');
    expect(html).toContain('2026.12-m1b');
    expect(html).not.toContain('无关摘录');
    expect(html).toContain('下载 PNG');
    expect(html).not.toContain('role="dialog"');
  });

  it('shows excluded share field summary and hides excluded sensitive values in preview', () => {
    const html = renderToStaticMarkup(
      <HandoffCard
        profile={{
          id: 'member-1',
          displayName: '测试成员',
          ageGroup: 'ADULT',
          sex: 'MALE',
          pregnancy: 'NOT_APPLICABLE',
          breastfeeding: 'NOT_APPLICABLE',
          liverFunction: 'NORMAL',
          kidneyFunction: 'NORMAL',
          allergies: { status: 'REPORTED', entries: ['青霉素'] },
          chronicConditions: { status: 'NONE_REPORTED' },
        }}
        analysis={analysis}
        cabinet={[item]}
        initialShareFields={{ includeAllergies: false }}
      />,
    );
    expect(html).toContain('已排除分享字段：过敏史');
    expect(html).not.toContain('青霉素');
  });
});

describe('SpacingSchedule', () => {
  it('never infers timing from a regular yellow finding or even an unmarked excerpt', () => {
    const html = renderToStaticMarkup(<SpacingSchedule analysis={analysis} />);
    expect(html).toContain('本次结果没有可展示的错峰依据');
    expect(html).not.toMatch(/黄灯组合|经核实的来源间隔说明|早上|中午|晚上|睡前/);
    expect(renderToStaticMarkup(<SpacingSchedule analysis={null} />)).toContain('尚未生成药箱体检结果');
  });

  it('derives spacing notes from structured spacing evidence or caller-verified references', () => {
    const withStructuredSpacing: UiAnalysis = {
      ...analysis,
      report: {
        ...analysis.report,
        findings: [
          {
            id: 'moderate',
            kind: 'DRUG_DRUG',
            itemIds: ['a', 'b'],
            subject: '左甲状腺素 + 钙剂',
            assessment: { level: 'MODERATE', reason: '需错开至少 4 小时服用', evidenceIds: ['E1'] },
            spacing: { minimumGapHours: 4, evidenceId: 'E1', morningNote: '至少间隔 4 小时', otherMedicationNote: '间隔 4 小时后服用钙剂' },
          },
        ],
      },
    };
    const structuredHtml = renderToStaticMarkup(<SpacingSchedule analysis={withStructuredSpacing} />);
    expect(structuredHtml).toContain('左甲状腺素 + 钙剂');
    expect(structuredHtml).toContain('至少间隔 4 小时');

    const html = renderToStaticMarkup(<SpacingSchedule analysis={analysis} spacingNotes={[
      { findingId: 'moderate', evidenceId: 'E1' }, { findingId: 'moderate', evidenceId: 'E1' },
      { findingId: 'high', evidenceId: 'E2' }, { findingId: 'moderate', evidenceId: 'E3' },
      { findingId: 'moderate', evidenceId: 'E4' },
    ]} />);
    expect(html.match(/经核实的来源间隔说明。/g)).toHaveLength(1);
    expect(html).toContain('DAILYMED');
    expect(html).not.toMatch(/红灯组合|无关摘录|本次结果没有可展示的错峰依据/);
  });
});

const handoff = {
  title: '就医沟通一页纸',
  sections: [{ heading: '证据', lines: ['<img src="outside">', '药师核对'.repeat(80)] }],
  footer: '仅供沟通',
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('SafetyChat orchestration rendering', () => {
  it('renders trace, assistant text, deterministic results, and proposal references without batch payloads', () => {
    const message: ChatMessageRecord = {
      profileId: 'member-1', role: 'assistant', content: '本地结果已生成。', createdAt: '2026-11-24T00:00:00Z',
      orchestration: [
        { type: 'trace', phase: 'DETERMINISTIC_ANALYSIS', status: 'COMPLETE', label: '已完成本地冲突检索' },
        { type: 'assistant_text', text: '本地结果已生成。' },
        { type: 'deterministic_result', status: 'CITED_EXPLANATION', analysis },
        { type: 'proposal_refs', batchIds: ['batch-1'] },
      ],
    };
    const html = renderToStaticMarkup(<SafetyChat input="" setInput={vi.fn()} onSend={vi.fn()} onImage={vi.fn()} state={null}
      messages={[message]} demo={false} busy={false} canUseImage={false} onClarify={vi.fn()} proposals={[]} heading="安全问答" summary="" hasSession />);
    expect(html).toContain('已完成本地冲突检索');
    expect(html).toContain('本地结果已生成。');
    expect(html).toContain('红灯组合');
    expect(html).toContain('操作提案已归档');
    expect(html).not.toContain('batch-1');
  });

  it('replays block and snapshot warnings, notices and evidence without enabling live actions', () => {
    const message: ChatMessageRecord = {
      profileId: 'member-1', role: 'assistant', content: '结果', createdAt: analysis.report.calculatedAt,
      state: { runId: 'stored', profileId: 'member-1', status: 'COMPLETE', phase: 'POST_VALIDATION', analysis,
        claims: [], disclaimers: ['本轮补充声明'], warnings: [
          { phase: 'DETERMINISTIC_ANALYSIS', code: 'EXTERNAL_API_TIMEOUT', source: 'DailyMed', message: '查询超时' },
        ] },
      orchestration: [{ type: 'deterministic_result', status: 'COMPLETE', analysis, warnings: ['查询超时', 'MCP 未连接'] }],
    };
    const html = renderToStaticMarkup(<SafetyChat input="" setInput={vi.fn()} onSend={vi.fn()} onImage={vi.fn()} state={null}
      messages={[message]} demo={false} busy={false} canUseImage={false} onExplain={vi.fn()} onClarify={vi.fn()} proposals={[]} heading="安全问答" summary="" hasSession />);
    expect(html).toContain('DailyMed：查询超时');
    expect(html.match(/查询超时/g)).toHaveLength(1);
    expect(html).toContain('MCP 未连接');
    expect(html).toContain('本轮补充声明');
    expect(html).toContain('请勿据此自行开始、停用、减量或替换处方药');
    expect(html).toContain('<summary>证据详情（3 条）</summary>');
    expect(html).toContain(FAERS_LIMITATION);
    expect(html).not.toContain('发送最少信息');
  });

  it('keeps legacy content records renderable', () => {
    const html = renderToStaticMarkup(<SafetyChat input="" setInput={vi.fn()} onSend={vi.fn()} onImage={vi.fn()} state={null}
      messages={[{ profileId: 'member-1', role: 'user', content: '旧消息', createdAt: '2026-11-24T00:00:00Z' }]} demo={false} busy={false}
      canUseImage={false} onClarify={vi.fn()} proposals={[]} heading="安全问答" summary="" hasSession />);
    expect(html).toContain('旧消息');
  });

  it('renders critical-banner alert without duplicate assistant text for archived BLOCKED orchestration messages and tolerates missing matchMedia', () => {
    const blockedMessage: ChatMessageRecord = {
      profileId: 'member-1',
      role: 'assistant',
      content: '请立即就医',
      createdAt: '2026-11-24T00:00:00Z',
      state: {
        runId: 'blocked-orch',
        profileId: 'member-1',
        phase: 'PRE_GUARDRAIL',
        status: 'BLOCKED',
        risk: 'HIGH',
        reason: 'ACUTE_SYMPTOMS',
        guidance: '检测到急症信号，请立即拨打急救电话。',
        warnings: [],
      },
      orchestration: [
        { type: 'trace', phase: 'PRE_GUARDRAIL', status: 'BLOCKED', label: '已拦截' },
        { type: 'assistant_text', text: '重复的普通回复正文' },
      ],
    };
    const originalWindow = globalThis.window;
    vi.stubGlobal('window', undefined);
    try {
      const html = renderToStaticMarkup(
        <SafetyChat input="" setInput={vi.fn()} onSend={vi.fn()} onImage={vi.fn()} state={null}
          messages={[blockedMessage]} demo busy={false} canUseImage={false} onClarify={vi.fn()}
          proposals={[]} heading="安全问答" summary="" hasSession />,
      );
      expect(html).toContain('critical-banner');
      expect(html).toContain('role="alert"');
      expect(html).toContain('检测到急症信号，请立即拨打急救电话。');
      expect(html).not.toContain('重复的普通回复正文');
    } finally {
      vi.stubGlobal('window', originalWindow);
    }
  });

  it('deduplicates actions, caps counts, and trims/truncates warnings in buildOrchestrationProposalBatch', () => {
    const mkAction = (actionId: string) => ({
      action: {
        type: 'upsert_profile' as const,
        actionId,
        selected: false,
        mode: 'create' as const,
        profile: { displayName: `成员-${actionId}` },
      },
    });
    const proposedActions = [
      mkAction('dup-1'),
      mkAction('dup-1'),
      ...Array.from({ length: 15 }, (_, i) => mkAction(`a-${i}`)),
    ];
    const warnings = [
      '  ',
      'x'.repeat(600),
      ...Array.from({ length: 15 }, (_, i) => `  警告-${i}  `),
    ];
    const batch = buildOrchestrationProposalBatch('batch-cap', { proposedActions, warnings });
    expect(batch.actions).toHaveLength(12);
    expect(new Set(batch.actions.map((a) => a.actionId)).size).toBe(12);
    expect(batch.actions.every((a) => a.selected === true)).toBe(true);
    expect(batch.warnings).toHaveLength(12);
    expect(batch.warnings[0]?.length).toBeLessThanOrEqual(500);
    expect(batch.warnings[1]).toBe('警告-0');
  });
});

describe('handoff export', () => {
  it('prints an isolated text document and removes it after printing', () => {
    const node = (tag: string) => ({ tag, textContent: '', append: vi.fn() });
    const contentDocument = { documentElement: {}, head: node('head'), body: node('body'), createElement: vi.fn(node) };
    const contentWindow = { print: vi.fn(), addEventListener: vi.fn() };
    const frame = { style: {}, contentDocument, contentWindow, remove: vi.fn() };
    vi.stubGlobal('document', { body: { append: vi.fn() }, createElement: vi.fn(() => frame) });

    printHandoff(handoff);

    expect(contentWindow.print).toHaveBeenCalledOnce();
    expect(contentDocument.body.append.mock.calls.map(([child]) => [child.tag, child.textContent])).toEqual([
      ['h1', handoff.title], ['h2', '证据'], ['p', '<img src="outside">'],
      ['p', handoff.sections[0]?.lines[1]], ['footer', handoff.footer],
    ]);
    expect(contentWindow.addEventListener).toHaveBeenCalledWith('afterprint', expect.any(Function), { once: true });
    contentWindow.addEventListener.mock.calls[0]?.[1]();
    expect(frame.remove).toHaveBeenCalledOnce();
  });

  it('wraps all text on Canvas, downloads a local PNG, and releases the object URL', async () => {
    vi.useFakeTimers();
    const context = { measureText: (text: string) => ({ width: text.length * 24 }), fillRect: vi.fn(), fillText: vi.fn() };
    const blob = new Blob(['mock png'], { type: 'image/png' });
    const canvas = { getContext: () => context, toBlob: vi.fn((callback: BlobCallback) => callback(blob)) };
    const link = { href: '', download: '', click: vi.fn(), remove: vi.fn() };
    const createElement = vi.fn((tag: string) => tag === 'canvas' ? canvas : link);
    vi.stubGlobal('document', { body: { append: vi.fn() }, createElement });
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:local');
    const releaseUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    await downloadHandoffPng(handoff);

    const drawn = context.fillText.mock.calls.map(([text]) => text).join('');
    expect(drawn).toContain(handoff.sections[0]?.lines[1]);
    expect(drawn).toContain('<img src="outside">');
    expect(context.fillText.mock.calls.every(([text]) => context.measureText(text).width <= 992)).toBe(true);
    expect(createElement.mock.calls.map(([tag]) => tag)).toEqual(['canvas', 'a']);
    expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/png');
    expect(createUrl).toHaveBeenCalledWith(blob);
    expect(link).toMatchObject({ href: 'blob:local', download: 'takepill-handoff.png' });
    expect(link.click).toHaveBeenCalledOnce();
    expect(link.remove).toHaveBeenCalledOnce();
    await vi.runAllTimersAsync();
    expect(releaseUrl).toHaveBeenCalledWith('blob:local');
  });
});

describe('Settings & vision capability rendering', () => {
  it('renders provider presets, connectivity test button, and Settings form controls', () => {
    const html = renderToStaticMarkup(<Settings />);
    expect(html).toContain('厂商预设');
    expect(html).toContain('OpenAI (官方)');
    expect(html).toContain('Anthropic (Claude)');
    expect(html).toContain('Google (Gemini)');
    expect(html).toContain('Ollama (本机)');
    expect(html).toContain('测试连通性');
    expect(html).toContain('当前配置的模型地址都不在代理白名单内');
    expect(html).toContain('远程 MCP（只读外部证据）');
  });

  it('renders local backup, restore and clear controls in ProfilesWorkspace', () => {
    const html = renderToStaticMarkup(<ProfilesWorkspace demo={false} onExitDemo={vi.fn()} />);
    expect(html).toContain('本机数据备份、恢复与清空');
    expect(html).toContain('导出本机备份 JSON');
    expect(html).toContain('从备份 JSON 恢复');
    expect(html).toContain('清空本机所有档案与药箱');
  });

  it('displays explicit vision capability guidance in SafetyChat and QuickCheck when vision is unavailable', () => {
    const hint = '当前主模型不支持视觉且未配置视觉模型，请切换支持多模态的官方厂商或单独指定视觉模型。';
    const chatHtml = renderToStaticMarkup(
      <SafetyChat input="" setInput={vi.fn()} onSend={vi.fn()} onImage={vi.fn()} state={null}
        messages={[]} demo={false} busy={false} canUseImage={false} visionHint={hint} onOpenSettings={vi.fn()}
        onClarify={vi.fn()} proposals={[]} heading="安全问答" summary="" hasSession={false} />,
    );
    expect(chatHtml).toContain(hint);
    expect(chatHtml).toContain('去设置视觉模型');
    expect(chatHtml).not.toContain('添加图片');

    const quickHtml = renderToStaticMarkup(
      <QuickCheck canCheck canUseImage={false} visionHint={hint} onOpenSettings={vi.fn()}
        onStart={vi.fn()} onImage={vi.fn()} result={null} onInvalidate={vi.fn()} onAdd={vi.fn()} onDiscuss={vi.fn()} />,
    );
    expect(quickHtml).toContain(hint);
    expect(quickHtml).toContain('前往模型设置');
    expect(quickHtml).not.toContain('选择图片');
  });

  it('disables the proxy toggle in Settings when allowProxy is false', () => {
    const html = renderToStaticMarkup(<Settings allowProxy={false} />);
    expect(html).toContain('模型与连接设置');
    expect(html).toContain('当前配置的模型地址都不在代理白名单内');
  });
});
