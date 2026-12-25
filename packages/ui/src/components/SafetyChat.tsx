import { Fragment, memo, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Camera, CheckCircle2, ChevronDown, FileText, ImagePlus, ShieldAlert, X } from 'lucide-react';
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
    const step = Math.max(8, Math.ceil(text.length / 18));
    const timer = window.setInterval(() => setLength(value => {
      if (value + step >= text.length) window.clearInterval(timer);
      return value + step;
    }), 60);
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

const AnalysisPanel = memo(function AnalysisPanel({ analysis, disclaimers, children }: {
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
});

function toUiAnalysis(analysis: AnalysisResult, warnings: readonly string[]): UiAnalysis {
  return {
    report: analysis.report,
    evidence: analysis.evidence,
    warnings: [...warnings],
    ...(analysis.aiSupplementaryFindings !== undefined ? { aiSupplementaryFindings: analysis.aiSupplementaryFindings } : {}),
    ...(analysis.effectiveOverallRisk !== undefined ? { effectiveOverallRisk: analysis.effectiveOverallRisk } : {}),
  };
}

const OrchestrationBlocks = memo(function OrchestrationBlocks({ blocks, state, demo, proposalCards, profile, cabinet, emergencyAdapter, onOpenHandoff }: {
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
});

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

type StagedImage = { id: string; blob: Blob; url: string };

const MAX_STAGED_IMAGES = 4;

const ChatComposer = memo(function ChatComposer({
  controlledInput,
  onControlledChange,
  prefill,
  onSend,
  onImage,
  onImages,
  onCaptureCamera,
  onCaptureGallery,
  demo,
  busy,
  canUseImage,
  visionHint,
  onOpenSettings,
  draftRef,
}: {
  controlledInput?: string | undefined;
  onControlledChange?: ((value: string) => void) | undefined;
  prefill?: { readonly token: number; readonly text: string } | null | undefined;
  onSend: (text?: string, images?: readonly Blob[]) => void;
  onImage: (image: Blob, draftText?: string) => void;
  onImages?: ((images: readonly Blob[], draftText?: string) => void) | undefined;
  onCaptureCamera?: (() => Promise<Blob | null>) | undefined;
  onCaptureGallery?: (() => Promise<Blob | null>) | undefined;
  demo: boolean;
  busy: boolean;
  canUseImage: boolean;
  visionHint?: string | undefined;
  onOpenSettings?: (() => void) | undefined;
  draftRef: { current: string };
}) {
  const inputId = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const isControlled = controlledInput !== undefined && onControlledChange !== undefined;
  const [localInput, setLocalInput] = useState('');
  const [staged, setStaged] = useState<StagedImage[]>([]);
  const stagedRef = useRef<StagedImage[]>([]);
  stagedRef.current = staged;
  const value = isControlled ? controlledInput : localInput;

  useEffect(() => {
    draftRef.current = value;
  }, [value, draftRef]);

  useEffect(() => () => {
    for (const item of stagedRef.current) URL.revokeObjectURL(item.url);
  }, []);

  useEffect(() => {
    if (!prefill || isControlled) return;
    setLocalInput(prefill.text);
    draftRef.current = prefill.text;
    if (prefill.text) {
      textareaRef.current?.focus({ preventScroll: true });
    }
  }, [prefill?.token, prefill?.text, isControlled, draftRef]);

  function updateValue(next: string) {
    draftRef.current = next;
    if (isControlled) onControlledChange(next);
    else setLocalInput(next);
  }

  function addStagedBlobs(blobs: readonly Blob[]) {
    if (!blobs.length) return;
    setStaged((prev) => {
      const room = Math.max(0, MAX_STAGED_IMAGES - prev.length);
      const next = blobs.slice(0, room).map((blob) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        blob,
        url: URL.createObjectURL(blob),
      }));
      return [...prev, ...next];
    });
  }

  function removeStaged(id: string) {
    setStaged((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target) URL.revokeObjectURL(target.url);
      return prev.filter((item) => item.id !== id);
    });
  }

  function clearStaged() {
    setStaged((prev) => {
      for (const item of prev) URL.revokeObjectURL(item.url);
      return [];
    });
  }

  function submitAll() {
    const submittedText = value.trim();
    const attached = staged.map((item) => item.blob);
    if ((!submittedText && attached.length === 0) || busy) return;
    if (!isControlled) {
      setLocalInput('');
      draftRef.current = '';
    }
    clearStaged();
    if (attached.length > 0 && onImages) {
      onImages(attached, submittedText);
    } else if (attached.length === 1 && !onImages) {
      onImage(attached[0]!, submittedText);
    } else {
      onSend(submittedText);
    }
  }

  return (
    <form className="chat-compose-shell" onSubmit={event => {
      event.preventDefault();
      submitAll();
    }}>
      {staged.length > 0 && (
        <div className="compose-staged-strip" aria-label={`已添加 ${staged.length} 张药盒照片`}>
          {staged.map((item, idx) => (
            <div key={item.id} className="compose-staged-thumb">
              <img src={item.url} alt={`待识别照片 ${idx + 1}`} />
              <button
                type="button"
                className="compose-staged-remove"
                aria-label={`移除第 ${idx + 1} 张照片`}
                onClick={() => removeStaged(item.id)}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          ))}
          <span className="compose-staged-hint">{staged.length}/{MAX_STAGED_IMAGES} 张 · 点发送识别</span>
        </div>
      )}
      <div className="chat-compose">
        <label className="sr-only" htmlFor={inputId}>输入你的问题</label>
        <textarea
          ref={textareaRef}
          id={inputId}
          value={value}
          onChange={event => updateValue(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submitAll();
            }
          }}
          rows={1}
          placeholder={staged.length > 0 ? '可补充说明（如：正反面同一盒），点发送识别…' : '拍药盒，或问两种药能不能一起吃…'}
        />
        <div className="compose-actions">
          {canUseImage ? (
            <>
              {onCaptureCamera && (
                <button
                  type="button"
                  className="button button-secondary compose-media-btn"
                  aria-label="拍照识药"
                  disabled={busy || staged.length >= MAX_STAGED_IMAGES}
                  onClick={() => void onCaptureCamera().then((blob) => { if (blob) addStagedBlobs([blob]); }).catch(() => undefined)}
                >
                  <Camera size={18} aria-hidden="true" />
                  <span className="compose-action-label">拍照</span>
                </button>
              )}
              {onCaptureGallery ? (
                <button
                  type="button"
                  className="button button-secondary compose-media-btn"
                  aria-label="从相册选图"
                  disabled={busy || staged.length >= MAX_STAGED_IMAGES}
                  onClick={() => void onCaptureGallery().then((blob) => { if (blob) addStagedBlobs([blob]); }).catch(() => undefined)}
                >
                  <ImagePlus size={18} aria-hidden="true" />
                  <span className="compose-action-label">选图</span>
                </button>
              ) : (
                <label className="button button-secondary file-button compose-media-btn" aria-label="添加图片（最多4张）">
                  <ImagePlus size={18} aria-hidden="true" />
                  <span className="compose-action-label">添加图片</span>
                  <input type="file" accept="image/*" multiple disabled={busy || staged.length >= MAX_STAGED_IMAGES} onChange={event => {
                    const files = Array.from(event.currentTarget.files ?? []);
                    event.currentTarget.value = '';
                    if (!files.length) return;
                    addStagedBlobs(files);
                  }} />
                </label>
              )}
            </>
          ) : (
            <div className="vision-hint-inline">
              {!demo && onOpenSettings ? (
                <button type="button" className="button button-ghost compose-media-btn" onClick={onOpenSettings}
                  aria-label="去设置视觉模型" title={visionHint}>
                  <ImagePlus size={18} aria-hidden="true" />
                  <span className="compose-action-label">设置图片识别</span>
                </button>
              ) : (
                <small className="muted">{visionHint ?? '演示模式仅支持手动输入'}</small>
              )}
            </div>
          )}
          <button type="submit" className="button button-primary compose-send-btn" disabled={(!value.trim() && staged.length === 0) || busy}>
            <span className="compose-send-label">发送</span>
            <ArrowUp size={18} strokeWidth={2.3} aria-hidden="true" />
          </button>
        </div>
      </div>
    </form>
  );
});

export function SafetyChat({ input, setInput, prefill, onSend, onImage, onImages, onCaptureCamera, onCaptureGallery, state, messages, demo, busy, canUseImage, visionHint, onOpenSettings, onClarify, onExplain, onOpenHandoff, canAddCandidate, onAddCandidate, inlineCheckCard, streamingReply, proposals, shortcuts, quickActions, feedback, footer, heading, subtitle, summary, hasSession, profile, cabinet, emergencyAdapter }: {
  input?: string; setInput?: (value: string) => void;
  prefill?: { readonly token: number; readonly text: string } | null;
  onSend: (text?: string) => void; onImage: (image: Blob, draftText?: string) => void;
  onImages?: (images: readonly Blob[], draftText?: string) => void;
  onCaptureCamera?: () => Promise<Blob | null>;
  onCaptureGallery?: () => Promise<Blob | null>;
  state: FsmState | null; messages: readonly ChatMessageRecord[]; demo: boolean; busy: boolean; canUseImage: boolean;
  visionHint?: string; onOpenSettings?: () => void;
  onClarify: (option: string) => void; onExplain?: () => void;
  onOpenHandoff?: (options: HandoffOpenOptions) => void;
  canAddCandidate?: boolean; onAddCandidate?: () => void;
  inlineCheckCard?: ReactNode;
  streamingReply?: string;
  proposals: readonly { id: string; createdAt: string; card: ReactNode }[];
  shortcuts?: ReactNode; quickActions?: ReactNode; feedback?: ReactNode; footer?: ReactNode; heading: string; subtitle?: string; summary: ReactNode; hasSession: boolean;
  profile?: FamilyProfile; cabinet?: readonly CabinetItem[]; emergencyAdapter?: EmergencyActionAdapter;
}) {
  const draftRef = useRef(input ?? '');
  const scrollRef = useRef<HTMLDivElement>(null);
  const [phaseExpanded, setPhaseExpanded] = useState(false);
  const current = state ? FsmPhaseSchema.options.indexOf(state.phase) : -1;
  const welcome = !hasSession && !messages.length && !state && !proposals.length && !inlineCheckCard && !streamingReply;
  useEffect(() => {
    if (welcome || !scrollRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [welcome, messages.length, state?.status, state?.phase, Boolean(inlineCheckCard), streamingReply]);
  const phaseSummaryLabel = !state
    ? ''
    : state.status === 'BLOCKED'
      ? '安全前置已拦截 · 请优先处理风险'
      : state.status === 'COMPLETE'
        ? '已完成 6 步本地安全核查'
        : `步骤 ${Math.max(1, current + 1)}/6 · ${phaseLabels[Math.max(0, current)] ?? '安全核查中'}`;
  const phaseTone = !state
    ? 'running'
    : state.status === 'BLOCKED'
      ? 'blocked'
      : state.status === 'COMPLETE'
        ? 'done'
        : 'running';
  const timeline = useMemo(() => {
    const latestResults = new Map(messages.flatMap(message => message.state ? [[message.state.runId, message] as const] : []));
    const proposalCards = new Map(proposals.map(proposal => [proposal.id, proposal.card]));
    const referencedProposals = new Set(messages.flatMap(message => message.orchestration?.flatMap(block => block.type === 'proposal_refs' ? block.batchIds : []) ?? []));
    return [
      ...messages.flatMap((message, index) => {
        if (message.state && (message.state.runId === state?.runId || latestResults.get(message.state.runId) !== message)) return [];
        const content = message.orchestration?.length
          ? <OrchestrationBlocks blocks={message.orchestration} state={message.state} demo={demo} proposalCards={proposalCards} profile={profile} cabinet={cabinet} emergencyAdapter={emergencyAdapter} onOpenHandoff={onOpenHandoff} />
          : message.state ? <RunResult state={message.state} profile={profile} cabinet={cabinet} emergencyAdapter={emergencyAdapter} onOpenHandoff={onOpenHandoff} /> : <p className={`assistant-bubble ${message.role === 'user' ? 'user-bubble' : ''}`}>{message.content}</p>;
        return [{ id: `message-${message.id ?? index}`, createdAt: message.createdAt, content }];
      }),
      ...proposals.filter(proposal => !referencedProposals.has(proposal.id)).map(proposal => ({ id: `proposal-${proposal.id}`, createdAt: proposal.createdAt, content: proposal.card })),
    ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }, [messages, proposals, state?.runId, demo, profile, cabinet, emergencyAdapter, onOpenHandoff]);
  return <section className={`pc-chat${welcome ? ' pc-chat-welcome' : ''}`} onPaste={event => {
    const image = Array.from(event.clipboardData.files).find(file => file.type.startsWith('image/'));
    if (image && !busy) { event.preventDefault(); onImage(image, draftRef.current); }
  }}>
    <div className="pc-chat-scroll" ref={scrollRef}>
      {welcome ? <header className="pc-chat-heading">
        <div className="welcome-copy">
          <h1>{heading}</h1>
          <p>{subtitle ?? (demo ? '用模拟药箱体验本地检查，不写入正式药箱。' : '拍药盒或直接提问，恢复子离线帮你查冲突。')}</p>
          {summary}
        </div>
        <img className="medicine-kit" src="./medicine-kit.svg" width="320" height="198" alt="" />
      </header> : <>
        <h1 className="sr-only">{heading}</h1>
        {state && (
          <div className="phase-strip-shell" data-tone={phaseTone}>
            <button
              type="button"
              className="phase-compact-bar"
              aria-expanded={phaseExpanded}
              onClick={() => setPhaseExpanded(open => !open)}
            >
              <span className="phase-compact-lead">
                {phaseTone === 'blocked' ? (
                  <ShieldAlert size={15} strokeWidth={2.1} aria-hidden="true" />
                ) : phaseTone === 'done' ? (
                  <CheckCircle2 size={15} strokeWidth={2.1} aria-hidden="true" />
                ) : (
                  <span className="phase-live-dot" aria-hidden="true" />
                )}
                <span>{phaseSummaryLabel}</span>
              </span>
              <ChevronDown size={16} className={`phase-compact-chevron${phaseExpanded ? ' is-open' : ''}`} aria-hidden="true" />
            </button>
            <ol className="phase-strip" data-mobile-open={phaseExpanded ? 'true' : 'false'} aria-label="六步执行进度">
              {phaseLabels.map((label, index) => <li className={`phase ${index < current || state.status === 'COMPLETE' ? 'phase-done' : index === current ? 'phase-active' : ''}`} key={label} aria-current={index === current ? 'step' : undefined}><span>{index + 1}</span>{label}</li>)}
            </ol>
          </div>
        )}
        <div className="chat-stream">
          {timeline.map(entry => <div key={entry.id} className="pc-chat-entry">{entry.content}</div>)}
          {state && <RunResult state={state} demo={demo} busy={busy} onClarify={onClarify} onExplain={onExplain} onOpenHandoff={onOpenHandoff} canAddCandidate={canAddCandidate} onAddCandidate={onAddCandidate} profile={profile} cabinet={cabinet} emergencyAdapter={emergencyAdapter} />}
          {inlineCheckCard}
          {streamingReply !== undefined && streamingReply.length > 0 && (
            <p className="assistant-bubble assistant-bubble-streaming" role="status" aria-live="polite">
              {streamingReply}
              <span className="stream-cursor" aria-hidden="true" />
            </p>
          )}
        </div>
      </>}
      {welcome && quickActions}
      {feedback}
      {welcome && shortcuts}
      {footer}
    </div>
    <div className="pc-chat-dock">
      <ChatComposer
        controlledInput={input}
        onControlledChange={setInput}
        prefill={prefill}
        onSend={onSend}
        onImage={onImage}
        onImages={onImages}
        onCaptureCamera={onCaptureCamera}
        onCaptureGallery={onCaptureGallery}
        demo={demo}
        busy={busy}
        canUseImage={canUseImage}
        visionHint={visionHint}
        onOpenSettings={onOpenSettings}
        draftRef={draftRef}
      />
    </div>
  </section>;
}
