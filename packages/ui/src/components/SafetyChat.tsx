import { Fragment, useEffect, useId, useState, type ReactNode } from 'react';
import { ArrowUp, ImagePlus } from 'lucide-react';
import { FsmPhaseSchema, type AnalysisResult, type FsmState } from '@takepill/shared';
import type { ChatMessageRecord, ChatOrchestrationBlock } from '../storage/db';
import { ReportEvidence } from './CabinetAudit';
import { RiskBadge } from './RiskBadge';

const phaseLabels = ['安全前置检查', '提取与人工确认', '补充关键信息', '检索冲突库', '生成循证解释', '核对解释'];
const traceLabel = (phase: string) => ({
  PRE_GUARDRAIL: '安全前置检查', EXTRACTION_AND_CONFIRMATION: '提取与人工确认', SLOT_FILLING: '补充关键信息',
  DETERMINISTIC_ANALYSIS: '检索冲突库', CITED_EXPLANATION: '生成循证解释', POST_VALIDATION: '核对解释',
}[phase] ?? phase);

function Reply({ text, replay }: { text: string; replay: boolean }) {
  const [length, setLength] = useState(0);
  useEffect(() => {
    if (!replay || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setInterval(() => setLength(value => {
      if (value + 3 >= text.length) window.clearInterval(timer);
      return value + 3;
    }), 28);
    return () => window.clearInterval(timer);
  }, [text, replay]);
  return <p className="assistant-bubble">{replay && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? text.slice(0, length) : text}</p>;
}

function ResultWarnings({ state, warnings = [] }: { state?: FsmState; warnings?: readonly string[] }) {
  const messages = new Set(state?.warnings.map(({ source, message }) => source ? `${source}：${message}` : message));
  for (const text of warnings) {
    if (!state?.warnings.some(warning => warning.message === text)) messages.add(text);
  }
  return messages.size > 0 ? <div className="warning-card" role="status">
    <strong>检查与来源警告</strong>
    {[...messages].map(text => <p key={text}>{text}</p>)}
  </div> : null;
}

function AnalysisPanel({ analysis, disclaimers, children }: {
  analysis: AnalysisResult; disclaimers?: readonly string[]; children?: ReactNode;
}) {
  const { report, evidence } = analysis;
  return <section className="quick-result" aria-label="本地冲突结果">
    <div className="panel-heading"><h3>本地冲突结果</h3><RiskBadge level={report.overallRisk} /></div>
    {report.findings.map(finding => <div className="finding-row" key={finding.id}><RiskBadge level={finding.assessment.level} /><div><strong>{finding.subject}</strong><p>{finding.assessment.reason}</p><small>{finding.assessment.evidenceIds.map(id => `[${id}]`).join(' ') || '暂无证据编号'}</small></div></div>)}
    <ReportEvidence evidence={evidence} disclaimers={disclaimers} />
    {children}
  </section>;
}

function OrchestrationBlocks({ blocks, state, demo, proposalCards }: {
  blocks: readonly ChatOrchestrationBlock[]; state?: FsmState; demo?: boolean; proposalCards?: ReadonlyMap<string, ReactNode>;
}) {
  return <>{blocks.map((block, index) => {
    if (block.type === 'trace') return <p className={`chat-trace chat-trace-${block.status.toLowerCase()}`} role="status" key={`trace-${index}`}><span>{traceLabel(block.phase)}</span>：{block.label}</p>;
    if (block.type === 'assistant_text') return <Reply key={`assistant-${index}`} text={block.text} replay={Boolean(demo)} />;
    if (block.type === 'deterministic_result') return <Fragment key={`result-${index}`}>
      <AnalysisPanel analysis={block.analysis} disclaimers={state?.status === 'COMPLETE' ? state.disclaimers : undefined} />
      <ResultWarnings state={state} warnings={block.warnings} />
    </Fragment>;
    if (block.type === 'proposal_refs') return <Fragment key={`proposals-${index}`}>{block.batchIds.map(batchId => <Fragment key={batchId}>{proposalCards?.get(batchId) ?? <p className="warning-card">操作提案已归档，无法在当前空间显示。</p>}</Fragment>)}</Fragment>;
    return null;
  })}</>;
}

function RunResult({ state, demo = false, busy, onClarify, onExplain }: {
  state: FsmState; demo?: boolean; busy?: boolean; onClarify?: (option: string) => void; onExplain?: () => void;
}) {
  const analysis = 'analysis' in state ? state.analysis : null;
  return <>
    {state.status === 'BLOCKED' && <div className="critical-banner" role="alert"><RiskBadge level={state.risk} /><strong>安全规则已拦截</strong><span>{state.guidance}</span></div>}
    {state.status === 'AWAITING_CONFIRMATION' && <p role="status">等待你核对药名、成分和剂量。</p>}
    {state.status === 'AWAITING_CLARIFICATION' && onClarify && state.questions.map(question => <div className="warning-card" key={question.id}><strong>{question.prompt}</strong><div className="empty-actions">{question.options.map(option => <button type="button" className="button button-secondary" key={option} onClick={() => onClarify(option)}>{option}</button>)}</div></div>)}
    {analysis && <AnalysisPanel analysis={analysis} disclaimers={state.status === 'COMPLETE' ? state.disclaimers : undefined}>
      {state.status === 'COMPLETE' && state.claims.length > 0 && <Reply key={`${state.runId}:${state.claims.length}`} replay={demo} text={state.claims.map(claim => `${claim.text} ${claim.evidenceIds.map(id => `[${id}]`).join(' ')}`).join('\n')} />}
      {state.phase === 'CITED_EXPLANATION' && onExplain && <button type="button" className="button button-secondary" disabled={busy} onClick={onExplain}>发送最少信息，生成解释</button>}
    </AnalysisPanel>}
    <ResultWarnings state={state} />
  </>;
}

export function SafetyChat({ input, setInput, onSend, onImage, state, messages, demo, busy, canUseImage, visionHint, onOpenSettings, onClarify, onExplain, proposals, shortcuts, feedback, heading, summary, hasSession }: {
  input: string; setInput: (value: string) => void; onSend: () => void; onImage: (image: Blob) => void;
  state: FsmState | null; messages: readonly ChatMessageRecord[]; demo: boolean; busy: boolean; canUseImage: boolean;
  visionHint?: string; onOpenSettings?: () => void;
  onClarify: (option: string) => void; onExplain?: () => void;
  proposals: readonly { id: string; createdAt: string; card: ReactNode }[];
  shortcuts?: ReactNode; feedback?: ReactNode; heading: string; summary: ReactNode; hasSession: boolean;
}) {
  const inputId = useId();
  const current = state ? FsmPhaseSchema.options.indexOf(state.phase) : -1;
  const welcome = !hasSession && !messages.length && !state && !proposals.length;
  const latestResults = new Map(messages.flatMap(message => message.state ? [[message.state.runId, message] as const] : []));
  const proposalCards = new Map(proposals.map(proposal => [proposal.id, proposal.card]));
  const referencedProposals = new Set(messages.flatMap(message => message.orchestration?.flatMap(block => block.type === 'proposal_refs' ? block.batchIds : []) ?? []));
  const timeline = [
    ...messages.flatMap((message, index) => {
      if (message.state && (message.state.runId === state?.runId || latestResults.get(message.state.runId) !== message)) return [];
      const content = message.orchestration?.length
        ? <OrchestrationBlocks blocks={message.orchestration} state={message.state} demo={demo} proposalCards={proposalCards} />
        : message.state ? <RunResult state={message.state} /> : <p className={`assistant-bubble ${message.role === 'user' ? 'user-bubble' : ''}`}>{message.content}</p>;
      return [{ id: `message-${message.id ?? index}`, createdAt: message.createdAt, content }];
    }),
    ...proposals.filter(proposal => !referencedProposals.has(proposal.id)).map(proposal => ({ id: `proposal-${proposal.id}`, createdAt: proposal.createdAt, content: proposal.card })),
  ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return <section className={`pc-chat${welcome ? ' pc-chat-welcome' : ''}`} onPaste={event => {
    const image = Array.from(event.clipboardData.files).find(file => file.type.startsWith('image/'));
    if (image && !busy) { event.preventDefault(); onImage(image); }
  }}>
    {welcome ? <header className="pc-chat-heading">
      <div className="welcome-copy">
        <h1>{heading}</h1>
        <p>{demo ? '用模拟药箱体验本地检查，不写入正式药箱。' : '核对药物搭配、重复成分，或整理家人的用药清单。'}</p>
        {summary}
      </div>
      <img className="medicine-kit" src="/medicine-kit.svg" width="320" height="198" alt="" />
    </header> : <>
      <h1 className="sr-only">{heading}</h1>
      {state && <ol className="phase-strip" aria-label="六步执行进度">{phaseLabels.map((label, index) => <li className={`phase ${index < current || state.status === 'COMPLETE' ? 'phase-done' : index === current ? 'phase-active' : ''}`} key={label} aria-current={index === current ? 'step' : undefined}><span>{index + 1}</span>{label}</li>)}</ol>}
      <div className="chat-stream">
        {timeline.map(entry => <div key={entry.id} className="pc-chat-entry">{entry.content}</div>)}
        {state && <RunResult state={state} demo={demo} busy={busy} onClarify={onClarify} onExplain={onExplain} />}
      </div>
    </>}
    {feedback}
    <form className="chat-compose" onSubmit={event => { event.preventDefault(); onSend(); }}>
      <label className="sr-only" htmlFor={inputId}>输入你的问题</label>
      <textarea id={inputId} value={input} onChange={event => setInput(event.target.value)} rows={3} placeholder="输入用药问题，例如：这两种感冒药的成分会重复吗？" />
      <div className="compose-actions">
        {canUseImage
          ? <label className="button button-secondary file-button"><ImagePlus size={18} aria-hidden="true" />添加图片<input type="file" accept="image/*" disabled={busy} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) onImage(file); }} /></label>
          : <div className="vision-hint-inline">
              {!demo && onOpenSettings ? <button type="button" className="button button-ghost" onClick={onOpenSettings}
                aria-label="去设置视觉模型" title={visionHint}><ImagePlus size={18} aria-hidden="true" />设置图片识别</button>
                : <small className="muted">{visionHint ?? '演示模式仅支持手动输入'}</small>}
            </div>}
        <button className="button button-primary" disabled={!input.trim() || busy}>发送<ArrowUp size={17} strokeWidth={2.2} aria-hidden="true" /></button>
      </div>
    </form>
    {welcome && shortcuts}
  </section>;
}
