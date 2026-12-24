import { Fragment, useEffect, useId, useState, type ReactNode } from 'react';
import { ArrowUp, FileText, ImagePlus } from 'lucide-react';
import { buildUncertaintyFallbackGuidance, type GuardrailReason } from '@takepill/core/browser';
import { FsmPhaseSchema, type AnalysisResult, type CabinetItem, type EmergencyActionAdapter, type FamilyProfile, type FsmState } from '@takepill/shared';
import type { ChatMessageRecord, ChatOrchestrationBlock } from '../storage/db';
import type { UiAnalysis } from '../state/useAppStore';
import { AiSupplementaryPanel } from './AiSupplementaryPanel';
import { ReportEvidence } from './CabinetAudit';
import { EmergencyBanner } from './EmergencyBanner';
import { RiskBadge } from './RiskBadge';
import { UncertaintyGuidanceCard } from './UncertaintyGuidanceCard';

export interface HandoffOpenOptions {
  mode?: 'clinic' | 'emergency';
  suggestedQuestions?: readonly string[];
  analysisOverride?: UiAnalysis | null;
  emergencyReason?: GuardrailReason;
  emergencyTriggerSummary?: string;
}

export interface AutoHandoffSuggestion {
  mode: 'clinic' | 'emergency';
  reason: string;
  suggestedQuestions?: readonly string[];
  emergencyReason?: GuardrailReason;
  emergencyTriggerSummary?: string;
}

export function deriveAutoHandoffSuggestion(
  state?: FsmState,
  analysis?: AnalysisResult | null,
): AutoHandoffSuggestion | null {
  if (state?.status === 'BLOCKED') {
    if (state.reason === 'ACUTE_SYMPTOMS' || state.reason === 'SUSPECTED_OVERDOSE') {
      return {
        mode: 'emergency',
        reason: '检测到需紧急线下处置的信号，建议立即携带精简急诊速览卡就医。',
        emergencyReason: state.reason,
        emergencyTriggerSummary: state.guidance,
      };
    }
    return {
      mode: 'clinic',
      reason: '涉及处方药调整或开药，需要医生面诊评估，建议带一份就医一页纸去门诊。',
      emergencyReason: state.reason,
      emergencyTriggerSummary: state.guidance,
    };
  }
  if (!analysis) return null;
  const effectiveRisk = analysis.effectiveOverallRisk ?? analysis.report.overallRisk;
  if (effectiveRisk === 'HIGH') {
    return {
      mode: 'clinic',
      reason: '本次核对检出高危风险，建议把药箱清单、风险依据和待确认问题整理成一页纸带给医生或药师。',
    };
  }
  if (effectiveRisk === 'MODERATE') {
    return {
      mode: 'clinic',
      reason: '本次核对发现需要监测或错开服药的中危提醒，复诊或买药咨询时可出示就医一页纸。',
    };
  }
  const hasUnknown =
    analysis.report.findings.some((finding) => finding.assessment.level === 'UNKNOWN') ||
    analysis.report.dailyDoses.some((dose) => dose.status === 'UNKNOWN');
  if (effectiveRisk === 'UNKNOWN' && hasUnknown) {
    const guidance = buildUncertaintyFallbackGuidance(analysis);
    return {
      mode: 'clinic',
      reason: '本次核对存在未核实成分或资料缺口，可一键生成就医一页纸并附带问药师问题清单。',
      suggestedQuestions: guidance.pharmacistQuestions,
    };
  }
  return null;
}

function HandoffSuggestionCard({
  mode = 'clinic',
  reason,
  suggestedQuestions,
  onOpen,
}: {
  mode?: 'clinic' | 'emergency';
  reason: string;
  suggestedQuestions?: readonly string[];
  onOpen: () => void;
}) {
  const isEmergency = mode === 'emergency';
  return (
    <aside className={`handoff-suggestion-card${isEmergency ? ' handoff-suggestion-emergency' : ''}`} aria-label={isEmergency ? '急诊速览卡建议' : '就医一页纸建议'}>
      <div className="handoff-suggestion-head">
        <FileText size={18} aria-hidden="true" />
        <strong>{isEmergency ? '建议携带「急诊速览卡」' : '需要整理一份「就医一页纸」吗？'}</strong>
      </div>
      <p>{reason}</p>
      {suggestedQuestions && suggestedQuestions.length > 0 && (
        <div className="handoff-suggestion-questions">
          <span>可顺手带去问医生/药师：</span>
          <ul>
            {suggestedQuestions.map((question, index) => <li key={index}>{question}</li>)}
          </ul>
        </div>
      )}
      <div className="handoff-suggestion-actions">
        <button type="button" className={`button ${isEmergency ? 'button-secondary' : 'button-primary'}`} onClick={onOpen}>
          {isEmergency ? '预览急诊速览卡' : '预览并导出就医一页纸'}
        </button>
      </div>
    </aside>
  );
}

const phaseLabels = ['安全前置检查', '提取与人工确认', '补充关键信息', '检索冲突库', '生成循证解释', '核对解释'];
const traceLabel = (phase: string) => ({
  PRE_GUARDRAIL: '安全前置检查', EXTRACTION_AND_CONFIRMATION: '提取与人工确认', SLOT_FILLING: '补充关键信息',
  DETERMINISTIC_ANALYSIS: '检索冲突库', CITED_EXPLANATION: '生成循证解释', POST_VALIDATION: '核对解释',
}[phase] ?? phase);

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : true;
}

function Reply({ text, replay }: { text: string; replay: boolean }) {
  const [length, setLength] = useState(0);
  const reduced = prefersReducedMotion();
  useEffect(() => {
    setLength(0);
    if (!replay || reduced) return;
    const timer = window.setInterval(() => setLength(value => {
      if (value + 3 >= text.length) window.clearInterval(timer);
      return value + 3;
    }), 28);
    return () => window.clearInterval(timer);
  }, [text, replay, reduced]);
  return <p className="assistant-bubble">{replay && !reduced ? text.slice(0, length) : text}</p>;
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
  const effectiveRisk = analysis.effectiveOverallRisk ?? report.overallRisk;
  return <section className="quick-result" aria-label="本地冲突结果">
    <div className="panel-heading"><h3>本地冲突结果</h3><RiskBadge level={effectiveRisk} /></div>
    {report.findings.map(finding => <div className="finding-row" key={finding.id}><RiskBadge level={finding.assessment.level} /><div><strong>{finding.subject}</strong><p>{finding.assessment.reason}</p><small>{finding.assessment.evidenceIds.map(id => `[${id}]`).join(' ') || '暂无证据编号'}</small></div></div>)}
    <AiSupplementaryPanel analysis={analysis} />
    <UncertaintyGuidanceCard analysis={analysis} />
    <ReportEvidence evidence={evidence} disclaimers={disclaimers} />
    {children}
  </section>;
}

function toUiAnalysis(analysis: AnalysisResult, warnings: readonly string[]): UiAnalysis {
  return {
    report: analysis.report,
    evidence: analysis.evidence,
    warnings: [...warnings],
    ...(analysis.aiSupplementaryFindings !== undefined ? { aiSupplementaryFindings: analysis.aiSupplementaryFindings } : {}),
    ...(analysis.effectiveOverallRisk !== undefined ? { effectiveOverallRisk: analysis.effectiveOverallRisk } : {}),
  };
}

function OrchestrationBlocks({ blocks, state, demo, proposalCards, profile, cabinet, emergencyAdapter, onOpenHandoff }: {
  blocks: readonly ChatOrchestrationBlock[]; state?: FsmState; demo?: boolean; proposalCards?: ReadonlyMap<string, ReactNode>;
  profile?: FamilyProfile; cabinet?: readonly CabinetItem[]; emergencyAdapter?: EmergencyActionAdapter;
  onOpenHandoff?: (options: HandoffOpenOptions) => void;
}) {
  const isBlocked = state?.status === 'BLOCKED';
  const hasExplicitHandoff = blocks.some(block => block.type === 'handoff_suggestion');
  const lastResultBlock = [...blocks].reverse().find(
    (block): block is Extract<ChatOrchestrationBlock, { type: 'deterministic_result' }> => block.type === 'deterministic_result',
  );
  const lastAnalysisOverride = lastResultBlock
    ? toUiAnalysis(lastResultBlock.analysis, lastResultBlock.warnings ?? state?.warnings.map(w => w.message) ?? [])
    : undefined;
  const autoSuggestion = !hasExplicitHandoff && onOpenHandoff
    ? deriveAutoHandoffSuggestion(state, lastResultBlock?.analysis ?? null)
    : null;
  return <>
    {isBlocked && <EmergencyBanner state={state} profile={profile} cabinet={cabinet} emergencyAdapter={emergencyAdapter} />}
    {blocks.map((block, index) => {
      if (block.type === 'trace') return <p className={`chat-trace chat-trace-${block.status.toLowerCase()}`} role="status" key={`trace-${index}`}><span>{traceLabel(block.phase)}</span>：{block.label}</p>;
      if (block.type === 'assistant_text') return isBlocked ? null : <Reply key={`assistant-${index}`} text={block.text} replay={Boolean(demo)} />;
      if (block.type === 'deterministic_result') return <Fragment key={`result-${index}`}>
        <AnalysisPanel analysis={block.analysis} disclaimers={state?.status === 'COMPLETE' ? state.disclaimers : undefined} />
        <ResultWarnings state={state} warnings={block.warnings} />
      </Fragment>;
      if (block.type === 'proposal_refs') return <Fragment key={`proposals-${index}`}>{block.batchIds.map(batchId => <Fragment key={batchId}>{proposalCards?.get(batchId) ?? <p className="warning-card">操作提案已归档，无法在当前空间显示。</p>}</Fragment>)}</Fragment>;
      if (block.type === 'handoff_suggestion' && onOpenHandoff) {
        return (
          <HandoffSuggestionCard
            key={`handoff-${index}`}
            mode={block.mode ?? 'clinic'}
            reason={block.reason}
            suggestedQuestions={block.suggestedQuestions}
            onOpen={() => onOpenHandoff({
              mode: block.mode ?? 'clinic',
              ...(block.suggestedQuestions?.length ? { suggestedQuestions: block.suggestedQuestions } : {}),
              ...(lastAnalysisOverride ? { analysisOverride: lastAnalysisOverride } : {}),
            })}
          />
        );
      }
      return null;
    })}
    {autoSuggestion && onOpenHandoff && (
      <HandoffSuggestionCard
        mode={autoSuggestion.mode}
        reason={autoSuggestion.reason}
        suggestedQuestions={autoSuggestion.suggestedQuestions}
        onOpen={() => onOpenHandoff({
          mode: autoSuggestion.mode,
          ...(autoSuggestion.suggestedQuestions?.length ? { suggestedQuestions: autoSuggestion.suggestedQuestions } : {}),
          ...(lastAnalysisOverride ? { analysisOverride: lastAnalysisOverride } : {}),
          ...(autoSuggestion.emergencyReason ? { emergencyReason: autoSuggestion.emergencyReason } : {}),
          ...(autoSuggestion.emergencyTriggerSummary ? { emergencyTriggerSummary: autoSuggestion.emergencyTriggerSummary } : {}),
        })}
      />
    )}
  </>;
}

function RunResult({ state, demo = false, busy, onClarify, onExplain, onOpenHandoff, canAddCandidate, onAddCandidate, profile, cabinet, emergencyAdapter }: {
  state: FsmState; demo?: boolean; busy?: boolean; onClarify?: (option: string) => void; onExplain?: () => void;
  onOpenHandoff?: (options: HandoffOpenOptions) => void;
  canAddCandidate?: boolean; onAddCandidate?: () => void;
  profile?: FamilyProfile; cabinet?: readonly CabinetItem[]; emergencyAdapter?: EmergencyActionAdapter;
}) {
  const analysis = 'analysis' in state ? state.analysis : null;
  const autoSuggestion = onOpenHandoff ? deriveAutoHandoffSuggestion(state, analysis) : null;
  const analysisOverride = analysis ? toUiAnalysis(analysis, state.warnings.map(w => w.message)) : undefined;
  return <>
    {state.status === 'BLOCKED' && <EmergencyBanner state={state} profile={profile} cabinet={cabinet} emergencyAdapter={emergencyAdapter} />}
    {state.status === 'AWAITING_CONFIRMATION' && <p role="status">等待你核对药名、成分和剂量。</p>}
    {state.status === 'AWAITING_CLARIFICATION' && onClarify && state.questions.map(question => <div className="warning-card" key={question.id}><strong>{question.prompt}</strong><div className="empty-actions">{question.options.map(option => <button type="button" className="button button-secondary" key={option} onClick={() => onClarify(option)}>{option}</button>)}</div></div>)}
    {analysis && <AnalysisPanel analysis={analysis} disclaimers={state.status === 'COMPLETE' ? state.disclaimers : undefined}>
      {state.status === 'COMPLETE' && state.claims.length > 0 && <Reply key={`${state.runId}:${state.claims.length}`} replay={demo} text={state.claims.map(claim => `${claim.text} ${claim.evidenceIds.map(id => `[${id}]`).join(' ')}`).join('\n')} />}
      {state.phase === 'CITED_EXPLANATION' && onExplain && <button type="button" className="button button-secondary" disabled={busy} onClick={onExplain}>发送最少信息，生成解释</button>}
      {canAddCandidate && onAddCandidate && (
        <div className="chat-candidate-bar">
          <span className="muted">本次仅临时核对，未写入正式药箱。</span>
          <button type="button" className="button button-primary" disabled={busy} onClick={onAddCandidate}>已买/在用，加入当前药箱</button>
        </div>
      )}
    </AnalysisPanel>}
    <ResultWarnings state={state} />
    {autoSuggestion && onOpenHandoff && (
      <HandoffSuggestionCard
        mode={autoSuggestion.mode}
        reason={autoSuggestion.reason}
        suggestedQuestions={autoSuggestion.suggestedQuestions}
        onOpen={() => onOpenHandoff({
          mode: autoSuggestion.mode,
          ...(autoSuggestion.suggestedQuestions?.length ? { suggestedQuestions: autoSuggestion.suggestedQuestions } : {}),
          ...(analysisOverride ? { analysisOverride } : {}),
          ...(autoSuggestion.emergencyReason ? { emergencyReason: autoSuggestion.emergencyReason } : {}),
          ...(autoSuggestion.emergencyTriggerSummary ? { emergencyTriggerSummary: autoSuggestion.emergencyTriggerSummary } : {}),
        })}
      />
    )}
  </>;
}

export function SafetyChat({ input, setInput, onSend, onImage, state, messages, demo, busy, canUseImage, visionHint, onOpenSettings, onClarify, onExplain, onOpenHandoff, canAddCandidate, onAddCandidate, proposals, shortcuts, quickActions, feedback, heading, subtitle, summary, hasSession, profile, cabinet, emergencyAdapter }: {
  input: string; setInput: (value: string) => void; onSend: () => void; onImage: (image: Blob) => void;
  state: FsmState | null; messages: readonly ChatMessageRecord[]; demo: boolean; busy: boolean; canUseImage: boolean;
  visionHint?: string; onOpenSettings?: () => void;
  onClarify: (option: string) => void; onExplain?: () => void;
  onOpenHandoff?: (options: HandoffOpenOptions) => void;
  canAddCandidate?: boolean; onAddCandidate?: () => void;
  proposals: readonly { id: string; createdAt: string; card: ReactNode }[];
  shortcuts?: ReactNode; quickActions?: ReactNode; feedback?: ReactNode; heading: string; subtitle?: string; summary: ReactNode; hasSession: boolean;
  profile?: FamilyProfile; cabinet?: readonly CabinetItem[]; emergencyAdapter?: EmergencyActionAdapter;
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
        ? <OrchestrationBlocks blocks={message.orchestration} state={message.state} demo={demo} proposalCards={proposalCards} profile={profile} cabinet={cabinet} emergencyAdapter={emergencyAdapter} onOpenHandoff={onOpenHandoff} />
        : message.state ? <RunResult state={message.state} profile={profile} cabinet={cabinet} emergencyAdapter={emergencyAdapter} onOpenHandoff={onOpenHandoff} /> : <p className={`assistant-bubble ${message.role === 'user' ? 'user-bubble' : ''}`}>{message.content}</p>;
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
        <p>{subtitle ?? (demo ? '用模拟药箱体验本地检查，不写入正式药箱。' : '核对药物搭配、重复成分，或整理家人的用药清单。')}</p>
        {summary}
      </div>
      <img className="medicine-kit" src="./medicine-kit.svg" width="320" height="198" alt="" />
    </header> : <>
      <h1 className="sr-only">{heading}</h1>
      {state && <ol className="phase-strip" aria-label="六步执行进度">{phaseLabels.map((label, index) => <li className={`phase ${index < current || state.status === 'COMPLETE' ? 'phase-done' : index === current ? 'phase-active' : ''}`} key={label} aria-current={index === current ? 'step' : undefined}><span>{index + 1}</span>{label}</li>)}</ol>}
      <div className="chat-stream">
        {timeline.map(entry => <div key={entry.id} className="pc-chat-entry">{entry.content}</div>)}
        {state && <RunResult state={state} demo={demo} busy={busy} onClarify={onClarify} onExplain={onExplain} onOpenHandoff={onOpenHandoff} canAddCandidate={canAddCandidate} onAddCandidate={onAddCandidate} profile={profile} cabinet={cabinet} emergencyAdapter={emergencyAdapter} />}
      </div>
    </>}
    {welcome && quickActions}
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
