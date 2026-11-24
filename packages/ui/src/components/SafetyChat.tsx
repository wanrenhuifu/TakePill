import { useEffect, useId, useState, type ReactNode } from 'react';
import { FsmPhaseSchema, type FsmState } from '@pillclear/shared';
import type { ChatMessageRecord } from '../storage/db';
import { RiskBadge } from './RiskBadge';

const phaseLabels = ['安全前置检查', '提取与人工确认', '补充关键信息', '检索冲突库', '生成循证解释', '核对解释'];

function Reply({ text, replay }: { text: string; replay: boolean }) {
  const [length, setLength] = useState(0);
  useEffect(() => {
    if (!replay || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    setLength(0);
    const timer = window.setInterval(() => setLength(value => {
      if (value + 3 >= text.length) window.clearInterval(timer);
      return value + 3;
    }), 28);
    return () => window.clearInterval(timer);
  }, [text, replay]);
  return <p className="assistant-bubble">{replay && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? text.slice(0, length) : text}</p>;
}

export function SafetyChat({ input, setInput, onSend, onImage, state, messages, demo, busy, canUseImage, onClarify, onExplain, proposals, shortcuts }: {
  input: string; setInput: (value: string) => void; onSend: () => void; onImage: (image: Blob) => void;
  state: FsmState | null; messages: readonly ChatMessageRecord[]; demo: boolean; busy: boolean; canUseImage: boolean;
  onClarify: (option: string) => void; onExplain?: () => void;
  proposals?: ReactNode; shortcuts?: ReactNode;
}) {
  const inputId = useId();
  const current = state ? FsmPhaseSchema.options.indexOf(state.phase) : -1;
  const analysis = state && 'analysis' in state ? state.analysis : null;
  return <section className="panel chat-panel pc-chat" onPaste={event => {
    const image = Array.from(event.clipboardData.files).find(file => file.type.startsWith('image/'));
    if (image && !busy) { event.preventDefault(); onImage(image); }
  }}>
    <ol className="phase-strip" aria-label="六步执行进度">{phaseLabels.map((label, index) => <li className={`phase ${index < current || state?.status === 'COMPLETE' ? 'phase-done' : index === current ? 'phase-active' : ''}`} key={label} aria-current={index === current ? 'step' : undefined}><span>{index + 1}</span>{label}</li>)}</ol>
    <div className="chat-stream">
      {messages.length === 0 && <p className="muted">可以问两种药能否一起使用，或发一张药盒照片。用药风险由本地规则计算。</p>}
      {messages.map((message, index) => <p key={message.id ?? index} className={`assistant-bubble ${message.role === 'user' ? 'user-bubble' : ''}`}><strong>{message.role === 'user' ? '你：' : 'PillClear：'}</strong>{message.content}</p>)}
      {proposals}
      {state?.status === 'BLOCKED' && <div className="critical-banner" role="alert"><RiskBadge level={state.risk} /><strong>安全规则已拦截</strong><span>{state.guidance}</span></div>}
      {state?.status === 'AWAITING_CONFIRMATION' && <p role="status">等待你核对药名、成分和剂量。</p>}
      {state?.status === 'AWAITING_CLARIFICATION' && state.questions.map(question => <div className="warning-card" key={question.id}><strong>{question.prompt}</strong><div className="empty-actions">{question.options.map(option => <button type="button" className="button button-secondary" key={option} onClick={() => onClarify(option)}>{option}</button>)}</div></div>)}
      {analysis && <section className="quick-result" aria-label="本地冲突结果"><div className="panel-heading"><h3>本地冲突结果</h3><RiskBadge level={analysis.report.overallRisk} /></div>
        {analysis.report.findings.map(finding => <div className="finding-row" key={finding.id}><RiskBadge level={finding.assessment.level} /><div><strong>{finding.subject}</strong><p>{finding.assessment.reason}</p><small>{finding.assessment.evidenceIds.map(id => `[${id}]`).join(' ')}</small></div></div>)}
        <p className="muted">本结果只用于风险排查，不替代医生或药师诊疗。未知不是安全。</p>
        {state?.status === 'COMPLETE' && state.claims.length > 0 && <Reply key={`${state.runId}:${state.claims.length}`} replay={demo} text={state.claims.map(claim => `${claim.text} ${claim.evidenceIds.map(id => `[${id}]`).join(' ')}`).join('\n')} />}
        {state?.phase === 'CITED_EXPLANATION' && onExplain && <button type="button" className="button button-secondary" disabled={busy} onClick={onExplain}>发送最少信息，生成解释</button>}
      </section>}
      {state?.warnings.length ? <div className="warning-card" role="status">{state.warnings.map((warning, index) => <p key={`${warning.code}-${index}`}>{warning.message}</p>)}</div> : null}
    </div>
    <form className="chat-compose" onSubmit={event => { event.preventDefault(); onSend(); }}>
      {shortcuts}
      <label htmlFor={inputId}>输入你的问题</label><textarea id={inputId} value={input} onChange={event => setInput(event.target.value)} placeholder="例如：这两种药的成分会重复吗？" />
      <div className="compose-actions">{canUseImage ? <label className="button button-secondary file-button">添加图片<input type="file" accept="image/*" disabled={busy} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) onImage(file); }} /></label> : <small className="muted">识图未启用，可继续手动输入。</small>}<button className="button button-primary" disabled={!input.trim() || busy}>发送</button></div>
    </form>
  </section>;
}
