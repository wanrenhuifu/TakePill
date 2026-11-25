import { useEffect, useId, useState, type ReactNode } from 'react';
import { FsmPhaseSchema, type FsmState } from '@pillclear/shared';
import type { ChatMessageRecord } from '../storage/db';
import { RiskBadge } from './RiskBadge';

const phaseLabels = ['安全前置检查', '提取与人工确认', '补充关键信息', '检索冲突库', '生成循证解释', '核对解释'];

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

function RunResult({ state, demo = false, busy, onClarify, onExplain }: {
  state: FsmState; demo?: boolean; busy?: boolean; onClarify?: (option: string) => void; onExplain?: () => void;
}) {
  const analysis = 'analysis' in state ? state.analysis : null;
  return <>
    {state.status === 'BLOCKED' && <div className="critical-banner" role="alert"><RiskBadge level={state.risk} /><strong>安全规则已拦截</strong><span>{state.guidance}</span></div>}
    {state.status === 'AWAITING_CONFIRMATION' && <p role="status">等待你核对药名、成分和剂量。</p>}
    {state.status === 'AWAITING_CLARIFICATION' && onClarify && state.questions.map(question => <div className="warning-card" key={question.id}><strong>{question.prompt}</strong><div className="empty-actions">{question.options.map(option => <button type="button" className="button button-secondary" key={option} onClick={() => onClarify(option)}>{option}</button>)}</div></div>)}
    {analysis && <section className="quick-result" aria-label="本地冲突结果"><div className="panel-heading"><h3>本地冲突结果</h3><RiskBadge level={analysis.report.overallRisk} /></div>
      {analysis.report.findings.map(finding => <div className="finding-row" key={finding.id}><RiskBadge level={finding.assessment.level} /><div><strong>{finding.subject}</strong><p>{finding.assessment.reason}</p><small>{finding.assessment.evidenceIds.map(id => `[${id}]`).join(' ')}</small></div></div>)}
      <p className="muted">本结果只用于风险排查，不替代医生或药师诊疗。未知不是安全。</p>
      {state.status === 'COMPLETE' && state.claims.length > 0 && <Reply key={`${state.runId}:${state.claims.length}`} replay={demo} text={state.claims.map(claim => `${claim.text} ${claim.evidenceIds.map(id => `[${id}]`).join(' ')}`).join('\n')} />}
      {state.phase === 'CITED_EXPLANATION' && onExplain && <button type="button" className="button button-secondary" disabled={busy} onClick={onExplain}>发送最少信息，生成解释</button>}
    </section>}
    {state.warnings.length > 0 && <div className="warning-card" role="status">{state.warnings.map((warning, index) => <p key={`${warning.code}-${index}`}>{warning.message}</p>)}</div>}
  </>;
}

export function SafetyChat({ input, setInput, onSend, onImage, state, messages, demo, busy, canUseImage, onClarify, onExplain, proposals, shortcuts, feedback, heading, summary, hasSession }: {
  input: string; setInput: (value: string) => void; onSend: () => void; onImage: (image: Blob) => void;
  state: FsmState | null; messages: readonly ChatMessageRecord[]; demo: boolean; busy: boolean; canUseImage: boolean;
  onClarify: (option: string) => void; onExplain?: () => void;
  proposals: readonly { id: string; createdAt: string; card: ReactNode }[];
  shortcuts?: ReactNode; feedback?: ReactNode; heading: string; summary: ReactNode; hasSession: boolean;
}) {
  const inputId = useId();
  const current = state ? FsmPhaseSchema.options.indexOf(state.phase) : -1;
  const welcome = !hasSession && !messages.length && !state && !proposals.length;
  const latestResults = new Map(messages.flatMap(message => message.state ? [[message.state.runId, message] as const] : []));
  const timeline = [
    ...messages.flatMap((message, index) => {
      if (message.state && (message.state.runId === state?.runId || latestResults.get(message.state.runId) !== message)) return [];
      return [{ id: `message-${message.id ?? index}`, createdAt: message.createdAt,
        content: message.state ? <RunResult state={message.state} /> : <p className={`assistant-bubble ${message.role === 'user' ? 'user-bubble' : ''}`}><strong>{message.role === 'user' ? '你：' : 'PillClear：'}</strong>{message.content}</p> }];
    }),
    ...proposals.map(proposal => ({ id: `proposal-${proposal.id}`, createdAt: proposal.createdAt, content: proposal.card })),
  ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return <section className={`chat-panel pc-chat${welcome ? ' pc-chat-welcome' : ''}`} onPaste={event => {
    const image = Array.from(event.clipboardData.files).find(file => file.type.startsWith('image/'));
    if (image && !busy) { event.preventDefault(); onImage(image); }
  }}>
    {welcome ? <div className="pc-chat-heading"><h1>{heading}</h1><p>{demo ? '用模拟药箱体验本地检查，不写入正式药箱。' : '查药物冲突、核对药盒，或管理家人的药箱。'}</p>{summary}</div> : <>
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
      <textarea id={inputId} value={input} onChange={event => setInput(event.target.value)} placeholder="例如：这两种药的成分会重复吗？" />
      <div className="compose-actions">{canUseImage ? <label className="button button-secondary file-button">添加图片<input type="file" accept="image/*" disabled={busy} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) onImage(file); }} /></label> : <small className="muted">识图未启用，可手动输入。</small>}<button className="button button-primary" disabled={!input.trim() || busy}>发送</button></div>
    </form>
    {welcome && shortcuts}
  </section>;
}
