import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight, BriefcaseMedical, ChevronRight, CircleHelp, FileText, ImagePlus, Layers, Leaf, LockKeyhole, LogOut, PlusCircle, ShieldAlert, ShieldCheck, UserPlus } from 'lucide-react';
import { exceedsAuditBudget, analyzeCabinet, analyzeCabinetAudit, analyzeQuickCheck, buildQuickCheckAddProposal, createConfirmationCard, generateIcsSchedule, inspectPreGuardrail, isConsultationWrapUp, isManagementIntent, wantsHandoffCard, wantsRiskCheck, MedicationSafetyMachine, type DatabaseReader } from '@takepill/core/browser';
import { ActionProposalBatchSchema, CabinetItemSchema, ConfirmedMedicationSchema, DEFAULT_SAFETY_PREFERENCES, type ActionProposalBatch, type CabinetItem, type CalendarSchedule, type ConfirmedMedication, type EmergencyActionAdapter, type ExtractionDraft, type FamilyProfile, type FsmState, type HttpAdapter, type MedicationRegimen, type ModelEvalManifest, type SafetyPreferences } from '@takepill/shared';
import { compressMedicationImage } from '../adapters/browser';
import { publicSupplementExample, demoScenarios, asConfirmed, DEMO_PROFILE, type DemoScenario } from '../demo/scenarios';
import { createBrowserModel, readModelSettings, type ModelSettings, type ModelSettingsStore } from '../model';
import { readSafetyPreferences, resolveActiveTrustPolicy, saveSafetyPreferences, type SafetyPreferencesStore } from '../preferences';
import { useAppStore, type UiAnalysis } from '../state/useAppStore';
import { useChatHistory } from '../state/useChatHistory';
import { WorkspaceNavigation, type WorkspaceView as View } from './WorkspaceNavigation';
import { readDemoSessionId } from '../storage/legacy-migration';
import { demoProposalDb, GUEST_CHAT_OWNER, type ChatMessageRecord, type ChatOrchestration } from '../storage/db';
import { actionExamples, buildActionExample, demoProposalCabinet, demoProposalProfile, type ActionExample } from '../demo/action-examples';
import { cancelProposal, executeProposal, recheckSchedules, listProposals, saveProposal, type ProposalRecord } from '../storage/action-proposals';
import { RiskBadge } from './RiskBadge';
import { MemberSwitcher } from './MemberSwitcher';
import { SafetyChat, type HandoffOpenOptions } from './SafetyChat';
import type { HandoffDocument } from './handoffExport';
import { Modal } from './Modal';

const LazyActionProposalCard = lazy(() => import('./ActionProposalCard').then(m => ({ default: m.ActionProposalCard })));
const LazyProfilesWorkspace = lazy(() => import('./MemberSwitcher').then(m => ({ default: m.ProfilesWorkspace })));
const LazyFamilyCabinet = lazy(() => import('./FamilyCabinet').then(m => ({ default: m.FamilyCabinet })));
const LazyHandoffCard = lazy(() => import('./HandoffCard').then(m => ({ default: m.HandoffCard })));
const LazySettings = lazy(() => import('./Settings').then(m => ({ default: m.Settings })));
const LazyMedicationEditor = lazy(() => import('./MedicationEditor').then(m => ({ default: m.MedicationEditor })));

const viewFallback = <div className="panel muted" role="status">正在加载…</div>;

const examples = {
  'cold-overlap': { icon: Layers, hint: '查重复成分与日剂量' },
  'warfarin-omega3': { icon: Leaf, hint: '查药物和补充剂搭配' },
  'statin-red-yeast': { icon: Leaf, hint: '查药物和补充剂搭配' },
  'unknown-herb': { icon: CircleHelp, hint: '了解哪些信息还缺失' },
  'stop-medication': { icon: ShieldAlert, hint: '查看处方用药提醒' },
};

const realPromptChips = [
  { label: '两种感冒药一起吃，成分会重复吗？', prefill: '帮我查一下这两种感冒药能不能一起吃：' },
  { label: '新买的保健品和长期药冲突吗？', prefill: '帮我查一下新买的保健品和在服药有没有冲突：' },
  { label: '帮我把这盒药记进家庭药箱', prefill: '帮我把这盒药加入药箱：药名是____，每次吃____，每天____次' },
] as const;

const viewTitles: Record<View, string> = { chat: '安全问答', audit: '家庭药箱', profiles: '成员档案管理' };
type Entry = 'cabinet' | 'chat';
type Editor = { id: string; draft: ExtractionDraft; member: string; machine: MedicationSafetyMachine; entry: Entry; editing?: CabinetItem; demo: boolean; source: 'MANUAL' | 'IMAGE'; resume?: boolean };
type ChatCandidate = { runId: string; item: CabinetItem; medication: ConfirmedMedication; cabinet: readonly CabinetItem[]; added: boolean };
const emptyDraft = (productName: string | null = null): ExtractionDraft => ({ productName, chineseGenericName: null, category: 'UNKNOWN', ingredients: [], frequency: { kind: 'UNKNOWN' }, contraindicationExcerpts: [] });
const draftOf = ({ productName, chineseGenericName, category, frequency, ingredients, contraindicationExcerpts }: ConfirmedMedication): ExtractionDraft =>
  ({ productName, chineseGenericName, category, frequency, ingredients, contraindicationExcerpts });
function downloadSchedule(schedules: readonly CalendarSchedule[], batchId: string, executedAt?: string) {
  const url = URL.createObjectURL(new Blob([generateIcsSchedule(schedules, batchId, executedAt ? new Date(executedAt) : undefined)], { type: 'text/calendar;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = 'takepill-schedule.ics';
  document.body.append(link);
  try { link.click(); } finally { link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
function riskChanges(before: UiAnalysis, after: UiAnalysis) {
  const rank = (value: string) => value === 'HIGH' ? 2 : value === 'MODERATE' ? 1 : 0;
  const key = (finding: UiAnalysis['report']['findings'][number]) => JSON.stringify([finding.kind, [...new Set(finding.itemIds)].sort(), finding.kind === 'DUPLICATE_INGREDIENT' ? finding.subject : '']);
  const previous = new Map(before.report.findings.map(finding => [key(finding), rank(finding.assessment.level)]));
  return after.report.findings.filter(finding => rank(finding.assessment.level) > (previous.get(key(finding)) ?? 0));
}
const newId = () => crypto.randomUUID();

export interface ShellHostOptions {
  readonly httpAdapter?: HttpAdapter;
  readonly settingsStore?: ModelSettingsStore;
  readonly safetyPrefsStore?: SafetyPreferencesStore;
  readonly emergencyAdapter?: EmergencyActionAdapter;
  readonly webDavFetch?: typeof globalThis.fetch;
  readonly evalManifest?: ModelEvalManifest;
  readonly allowProxy?: boolean;
  readonly onPrintHandoff?: (document: HandoffDocument) => void | Promise<void>;
}

export function buildOrchestrationProposalBatch(
  batchId: string,
  orchestrationResult: {
    readonly proposedActions: readonly { readonly action: ActionProposalBatch['actions'][number] }[];
    readonly warnings: readonly string[];
  },
): ActionProposalBatch {
  const seenIds = new Set<string>();
  const actions: ActionProposalBatch['actions'][number][] = [];
  for (const queued of orchestrationResult.proposedActions) {
    if (seenIds.has(queued.action.actionId)) continue;
    seenIds.add(queued.action.actionId);
    actions.push({ ...queued.action, selected: true });
    if (actions.length >= 12) break;
  }
  const warnings = [...new Set(
    orchestrationResult.warnings
      .map((w) => w.trim())
      .filter(Boolean)
      .map((w) => (w.length > 500 ? `${w.slice(0, 499)}…` : w)),
  )].slice(0, 12);
  return ActionProposalBatchSchema.parse({
    batchId,
    summary: '仅为资料记录草稿，尚未核实风险，不是用药建议。',
    warnings,
    checkRisks: true,
    actions,
  });
}

export function Shell({ db, publicDemo = false, host }: { db: DatabaseReader | null; publicDemo?: boolean; host?: ShellHostOptions }) {
  const store = useAppStore();
  const [view, setView] = useState<View>('chat');
  const [demoPrompt, setDemoPrompt] = useState('');
  // undefined restores legacy demo cards on reload; null is an intentionally empty chat.
  const [demoBatchId, setDemoBatchId] = useState<string | null>();
  const [overlay, setOverlay] = useState<'settings' | 'handoff' | null>(null);
  const [settings, setSettings] = useState<ModelSettings>();
  const [safetyPrefs, setSafetyPrefs] = useState<SafetyPreferences>(DEFAULT_SAFETY_PREFERENCES);
  const [initialDemo] = useState(readDemoSessionId);
  const [demoMode, setDemoMode] = useState(Boolean(initialDemo));
  const [proposalDemo, setProposalDemo] = useState<FamilyProfile | undefined>(() => initialDemo ? demoProposalProfile : undefined);
  const [proposals, setProposals] = useState<ProposalRecord[]>([]);
  const [proposalError, setProposalError] = useState('');
  const [proposalNotice, setProposalNotice] = useState('');
  const [alerts, setAlerts] = useState<{ member: string; findings: UiAnalysis['report']['findings'] }[]>([]);
  const [proposalBusy, setProposalBusy] = useState(false);
  const proposalLock = useRef(false);
  const [sample, setSample] = useState<DemoScenario>();
  const [sampleItems, setSampleItems] = useState<CabinetItem[]>([]);
  const [demoAudit, setDemoAudit] = useState(false);
  const [editor, setEditor] = useState<Editor>();
  const [chatCandidate, setChatCandidate] = useState<ChatCandidate>();
  const [handoffContext, setHandoffContext] = useState<HandoffOpenOptions>({});
  const [demoHandoffOffer, setDemoHandoffOffer] = useState<{ mode: 'clinic' | 'emergency'; reason: string } | null>(null);
  const [chatPrefill, setChatPrefill] = useState<{ token: number; text: string } | null>(null);
  const prefillSeq = useRef(0);
  const [state, setState] = useState<FsmState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const followup = useRef<CabinetItem | null>(null);
  const token = useRef(0);
  const model = useMemo(() => {
    if (demoMode || !settings) return null;
    return createBrowserModel(settings, {
      ...(host?.httpAdapter !== undefined ? { httpAdapter: host.httpAdapter } : {}),
      ...(host?.allowProxy !== undefined ? { allowProxy: host.allowProxy } : {}),
    });
  }, [settings, demoMode, host?.httpAdapter, host?.allowProxy]);
  const active = demoMode ? undefined : store.profiles.find(profile => profile.id === store.activeProfileId);
  const profile = demoMode ? proposalDemo ?? DEMO_PROFILE : active;
  const proposalScope = demoMode ? 'demo' : 'formal';
  const proposalOwner = demoMode ? demoProposalProfile.id : store.activeProfileId;
  const history = useChatHistory(store.activeProfileId, !demoMode);
  const chatRun = useRef<MedicationSafetyMachine | null>(null);
  const snapshot = useRef(store.cabinet);
  useEffect(() => {
    if (snapshot.current === store.cabinet) return;
    snapshot.current = store.cabinet;
    if (demoMode) return;
    token.current += 1;
    chatRun.current = null;
    followup.current = null;
    setChatCandidate(undefined); setEditor(undefined); setState(null); setBusy(false);
  }, [store.cabinet, demoMode]);
  const cabinet = demoMode ? sampleItems : store.cabinet;
  const activeTrustPolicy = useMemo(
    () => resolveActiveTrustPolicy(safetyPrefs, settings, host?.evalManifest),
    [safetyPrefs, settings, host?.evalManifest],
  );
  const formalAudit = useMemo(() => {
    if (demoMode || store.loading || store.storageError || !db || !active || exceedsAuditBudget(store.cabinet) || !store.cabinet.length || store.cabinet.some(item => item.profileId !== active.id)) return null;
    return analyzeCabinetAudit({ profileId: active.id, profile: active, cabinet: store.cabinet, trustPolicy: activeTrustPolicy }, db);
  }, [demoMode, active, store.loading, store.storageError, store.cabinet, db, activeTrustPolicy]);
  const sampleProfile = proposalDemo ?? DEMO_PROFILE;
  const sampleReport = useMemo(() => {
    if (!demoMode || !demoAudit || !db || !sampleItems.length || exceedsAuditBudget(sampleItems) || sampleItems.some(item => item.profileId !== sampleProfile.id)) return null;
    return analyzeCabinetAudit({ profileId: sampleProfile.id, profile: sampleProfile, cabinet: sampleItems, trustPolicy: activeTrustPolicy }, db);
  }, [demoMode, demoAudit, db, sampleItems, sampleProfile, activeTrustPolicy]);
  const audit = demoMode ? sampleReport : formalAudit;
  const activeChatCandidate = !store.loading && !store.storageError && chatCandidate && !chatCandidate.added && chatCandidate.item.profileId === profile?.id && chatCandidate.cabinet === cabinet ? chatCandidate : undefined;

  useEffect(() => {
    if (demoMode) { setSettings(undefined); return; }
    let current = true;
    void useAppStore.getState().load().catch(() => { if (current) setError('无法读取本地家庭档案。'); });
    void readModelSettings(host?.settingsStore).then(value => { if (current) setSettings(value); }).catch(() => { if (current) setError('无法读取本地模型设置。'); });
    void readSafetyPreferences(host?.safetyPrefsStore).then(value => { if (current) setSafetyPrefs(value); }).catch(() => undefined);
    return () => { current = false; };
  }, [demoMode, host?.settingsStore, host?.safetyPrefsStore]);
  function invalidate() {
    token.current += 1; chatRun.current = null; followup.current = null;
    history.select(); setDemoPrompt(''); setDemoBatchId(null); setDemoHandoffOffer(null); setAlerts([]); setEditor(undefined); setChatCandidate(undefined); setState(null); setBusy(false); setError(''); setChatPrefill({ token: ++prefillSeq.current, text: '' });
    setProposalError(''); setProposalNotice('');
  }
  useEffect(() => {
    if (!demoMode) { invalidate(); setOverlay(null); }
  }, [store.profileEpoch]);
  useEffect(() => {
    let stale = false;
    setProposals([]); setProposalError('');
    void listProposals(proposalOwner, proposalScope).then(records => { if (!stale) setProposals(records); }).catch(() => { if (!stale) setProposalError('无法读取本地操作卡。'); });
    return () => { stale = true; };
  }, [proposalOwner, proposalScope]);
  useEffect(() => {
    if (!initialDemo) return;
    let stale = false;
    const id = initialDemo;
    void Promise.all([demoProposalDb.profiles.get(id), demoProposalDb.cabinetItems.where('profileId').equals(id).toArray()]).then(([member, items]) => {
      if (!stale && member) { setProposalDemo(member); setSampleItems(items); setDemoAudit(true); }
    }).catch(() => { if (!stale) setProposalError('无法恢复演示药箱。'); });
    return () => { stale = true; };
  }, [initialDemo]);
  function rememberDemo(id: string | null) {
    try { if (id) sessionStorage.setItem('takepill-action-demo', id); else sessionStorage.removeItem('takepill-action-demo'); } catch { /* Persistence of proposals is independent of the view preference. */ }
  }
  function navigate(next: View) { setView(next); window.scrollTo(0, 0); }
  function newChat() {
    if (proposalLock.current) return;
    invalidate(); navigate('chat');
  }
  function openSession(id: string) {
    if (proposalLock.current) return;
    invalidate(); history.select(id); navigate('chat');
  }
  function discuss(text = '', item?: CabinetItem) {
    if (proposalLock.current) return;
    newChat(); setChatPrefill({ token: ++prefillSeq.current, text }); followup.current = item ?? null;
  }
  function recordUser(text: string) {
    if (demoMode) { setDemoPrompt(text); return; }
    history.append({ role: 'user', content: text });
  }
  function resultText(result: FsmState): string | undefined {
    if (result.status === 'BLOCKED') return result.guidance;
    if (result.status === 'COMPLETE' && result.claims.length) return result.claims.map(claim => `${claim.text} ${claim.evidenceIds.map(id => `[${id}]`).join(' ')}`).join('\n');
    return undefined;
  }
  function orchestrationFor(result: FsmState, text?: string, proposalBatchIds?: readonly string[]): ChatOrchestration {
    const assistantText = text?.trim() || resultText(result);
    const blocks: ChatOrchestration = [{ type: 'trace', phase: result.phase, status: result.status === 'BLOCKED' ? 'BLOCKED' : result.status === 'COMPLETE' ? 'COMPLETE' : 'RUNNING', label: result.status === 'BLOCKED' ? '已拦截并提供就医指引' : `已完成${result.phase === 'POST_VALIDATION' ? '结果核对' : '本阶段'}` }];
    if (assistantText) blocks.push({ type: 'assistant_text', text: assistantText });
    if ('analysis' in result) blocks.push({ type: 'deterministic_result', status: result.status === 'COMPLETE' ? 'COMPLETE' : 'CITED_EXPLANATION', analysis: result.analysis, warnings: result.warnings.map(w => w.message) });
    if (proposalBatchIds?.length) blocks.push({ type: 'proposal_refs', batchIds: [...proposalBatchIds] });
    return blocks;
  }
  function recordResult(result: FsmState, text?: string, proposalBatchIds?: readonly string[]) {
    const assistantText = text ?? resultText(result) ?? '';
    history.append({ role: 'assistant', content: assistantText, state: result, orchestration: orchestrationFor(result, assistantText, proposalBatchIds) });
  }
  function recordProposalRefs(batchIds: readonly string[]) {
    if (demoMode || !batchIds.length) return;
    history.append({ role: 'assistant', content: '已生成待确认操作提案，请核对后再执行。', orchestration: [
      { type: 'trace', phase: 'POST_VALIDATION', status: 'COMPLETE', label: '操作提案已生成，等待人工确认' },
      { type: 'assistant_text', text: '已生成待确认操作提案，请核对后再执行。' },
      { type: 'proposal_refs', batchIds: [...batchIds] },
    ] });
  }
  function toggleDemo() {
    if (proposalLock.current) return;
    rememberDemo(null); setProposalDemo(undefined);
    if (initialDemo && demoMode) { window.location.reload(); return; }
    invalidate(); setOverlay(null); setSample(undefined); setSampleItems([]); setDemoAudit(false); setDemoMode(!demoMode); navigate('chat');
  }
  function isCurrent(live: number, member: string, demo: boolean, epoch = store.profileEpoch) {
    const current = useAppStore.getState();
    return live === token.current && (demo || (current.activeProfileId === member && current.profileEpoch === epoch));
  }
  function start(entry: Entry, text: string, member: FamilyProfile, list: readonly CabinetItem[], demo: boolean) {
    const live = ++token.current;
    if (entry !== 'chat') { chatRun.current = null; setState(null); }
    const machine = new MedicationSafetyMachine({ runId: newId(), profileId: member.id, profile: member, db, cabinet: list, trustPolicy: activeTrustPolicy, onProgress: update => {
      if (entry === 'chat' && isCurrent(live, member.id, demo)) setState(update);
    } });
    if (entry === 'chat') chatRun.current = machine;
    const first = machine.preGuardrail(text);
    if (first.status === 'BLOCKED' && entry !== 'chat') setError(first.guidance);
    return { live, machine, blocked: first.status === 'BLOCKED' };
  }
  function openEditor(entry: Entry, machine: MedicationSafetyMachine, member: string, demo: boolean, draft: ExtractionDraft, source: 'MANUAL' | 'IMAGE' = 'MANUAL', editing?: CabinetItem) {
    const card = createConfirmationCard(newId(), source, draft);
    machine.awaitConfirmation(card);
    setEditor({ id: card.id, draft: card.draft, member, machine, entry, editing, demo, source });
  }
  function openHandoff(options: HandoffOpenOptions = {}) {
    if (!profile) {
      navigate('profiles');
      setProposalNotice('请先建立成员档案，即可生成就医一页纸。');
      return;
    }
    setHandoffContext(options);
    setOverlay('handoff');
  }
  function begin(entry: Entry, text = '', editing?: CabinetItem) {
    setError('');
    if (!profile) {
      if (entry === 'chat') {
        const guard = inspectPreGuardrail(newId(), GUEST_CHAT_OWNER, text);
        if (guard.status === 'BLOCKED') { recordUser(text); setState(guard); if (!demoMode) recordResult(guard); return; }
      }
      setError('请先从左侧选择成员，或在成员档案管理中建档。'); return;
    }
    if (!demoMode && (store.loading || store.storageError)) { setError('请等当前成员记录读取成功后再检查。'); return; }
    const { machine, blocked } = start(entry, text, profile, cabinet.filter(item => item.id !== editing?.id), demoMode);
    if (entry === 'chat' && text.trim()) recordUser(text);
    if (blocked) { if (entry === 'chat' && !demoMode) recordResult(machine.current); setEditor(undefined); return; }
    const linked = entry === 'chat' ? followup.current : null;
    if (entry === 'chat') followup.current = null;
    openEditor(entry, machine, profile.id, demoMode, editing ? draftOf(asConfirmed(editing)) : linked?.profileId === profile.id ? draftOf(asConfirmed(linked)) : emptyDraft(null), 'MANUAL', editing);
  }
  async function image(entry: Entry, blob: Blob, draftText = '') {
    setError('');
    if (!profile) { setError('请先从左侧选择成员，或在成员档案管理中建档。'); return; }
    if (!demoMode && (store.loading || store.storageError)) { setError('请等当前成员记录读取成功再上传图片。'); return; }
    const text = entry === 'chat' ? draftText : '';
    const { live, machine, blocked } = start(entry, text, profile, cabinet, demoMode);
    if (entry === 'chat') { recordUser(text.trim() || '上传药盒图片核对'); setChatPrefill({ token: ++prefillSeq.current, text: '' }); }
    if (blocked) { if (entry === 'chat' && !demoMode) recordResult(machine.current); return; }
    const member = profile.id;
    if (demoMode || !model?.hasVision) {
      const reason = demoMode
        ? '演示模式下不发送图片，已切换为手动填写。'
        : (model?.visionDisabledReason ?? '当前未启用视觉识图，未发送图片，已切换为手动填写。');
      machine.warn({ phase: 'EXTRACTION_AND_CONFIRMATION', code: 'VISION_UNAVAILABLE', message: reason });
      if (!demoMode) setError(reason);
      openEditor(entry, machine, member, demoMode, emptyDraft());
      return;
    }
    if (!window.confirm('将压缩后的这张图片发送给你配置的识图服务，不发送家庭档案或聊天记录。仅在图片不含个人身份信息时继续。')) {
      machine.warn({ phase: 'EXTRACTION_AND_CONFIRMATION', code: 'VISION_UNAVAILABLE', message: '未发送图片，已切换为手动填写。' });
      openEditor(entry, machine, member, demoMode, emptyDraft()); return;
    }
    machine.extracting(); setBusy(true);
    try {
      const draft = await model.extractMedication(await compressMedicationImage(blob));
      if (isCurrent(live, member, demoMode)) openEditor(entry, machine, member, demoMode, draft, 'IMAGE');
    } catch {
      if (isCurrent(live, member, demoMode)) {
        machine.warn({ phase: 'EXTRACTION_AND_CONFIRMATION', code: 'VISION_UNAVAILABLE', message: '图片未能识别，请手动填写药名或成分。' });
        setError('图片识别失败。请手动填写，或检查模型是否支持图片、地址是否允许浏览器访问。');
        openEditor(entry, machine, member, demoMode, emptyDraft());
      }
    } finally { if (isCurrent(live, member, demoMode)) setBusy(false); }
  }
  function selectDemo(scenario: DemoScenario) {
    if (proposalLock.current) return;
    rememberDemo(null); setProposalDemo(undefined);
    invalidate(); setOverlay(null); setDemoMode(true); setSample(scenario); setDemoAudit(false);
    const seeded = scenario.items.slice(0, -1);
    setSampleItems(seeded); setDemoPrompt(scenario.input); navigate('chat');
    const { machine, blocked } = start('chat', scenario.input, DEMO_PROFILE, seeded, true);
    if (blocked) return;
    const item = scenario.items.at(-1);
    if (item) openEditor('chat', machine, DEMO_PROFILE.id, true, draftOf(asConfirmed(item)));
  }
  function finish(machine: MedicationSafetyMachine, demo: boolean) {
    const stage = machine.current;
    if (stage.phase !== 'CITED_EXPLANATION') return;
    if (demo) {
      const copy = {
        HIGH: '这项发现需要优先核对。不要根据演示自行调整处方。',
        MODERATE: '本地证据提示潜在风险，请让药师核对；不能假定错开就可以同用。',
        UNKNOWN: '现有资料不足。没查到不等于可以一起用。',
        LOW_SAFE: '这个模拟组合没有触发当前规则的警报；这不代表真实用药安全。',
      } as const;
      machine.complete({ claims: stage.analysis.report.findings.filter(finding => finding.assessment.evidenceIds.length > 0).map(finding => ({ text: `${finding.subject}：${copy[finding.assessment.level]}`, evidenceIds: finding.assessment.evidenceIds })), disclaimers: [] });
    } else {
      recordResult(model?.hasReasoning ? stage : machine.complete());
    }
  }
  async function commit(draft: ExtractionDraft, details?: { specification?: string; route?: string }, regimen?: MedicationRegimen) {
    if (!editor || profile?.id !== editor.member) throw new Error('成员已切换，请重新开始。');
    const { machine, member, demo, entry, editing } = editor;
    if (!db) throw new Error('本地药库未就绪，请加载后重新开始检查。');
    const medication = ConfirmedMedicationSchema.parse({ ...draft, ...details, source: editing?.source ?? editor.source, ...(editing?.usageNote ? { usageNote: editing.usageNote } : {}), confirmation: { cardId: editor.id, confirmedBy: 'USER', confirmedAt: new Date().toISOString() } });
    const item = CabinetItemSchema.parse({ ...medication, status: editing?.status ?? 'ACTIVE', startedAt: editing?.startedAt, stoppedAt: editing?.stoppedAt, updatedAt: medication.confirmation.confirmedAt, profileId: member, id: editing?.id ?? `${machine.current.runId}-candidate-0`, ...(regimen ? { regimen } : {}) });
    if (entry === 'cabinet') {
      if (demo) { setSampleItems(items => [...items.filter(row => row.id !== item.id), item]); setDemoAudit(true); }
      else await store.saveCabinetItem(item);
      setEditor(undefined); return;
    }
    if (exceedsAuditBudget([...cabinet, item])) throw new Error('超过本地核对上限，无法生成完整检查。');
    if (editor.resume) machine.resumeClarification(medication); else machine.confirm(medication);
    setEditor(undefined);
    const stage = machine.analyze();
    if (stage.phase !== 'CITED_EXPLANATION') return;
    if (!editing && !(demo && sample)) {
      setChatCandidate({ runId: machine.current.runId, item, medication, cabinet, added: false });
    }
    if (!demo && model && editor.entry === 'chat') {
      const live = token.current;
      const terms = [...new Set(medication.ingredients.flatMap(part => part.inn ? [part.inn] : []))];
      const mcp = model.hasMcpEndpoint && settings ? '及自配 MCP 服务（' + new URL(settings.mcpUrl).host + '）' : '';
      const lactation = profile.breastfeeding === 'YES';
      if (terms.length && window.confirm('本地检查已完成。是否另外把标准成分名「' + terms.join('、') + '」发送到 RxNorm、openFDA、DailyMed、NIH DSLD、MedlinePlus' + (lactation ? '、LactMed（查询目的可能透露哺乳相关信息）' : '') + mcp + '查询资料？不发送档案或聊天。取消即仅用本地结果。')) {
        setBusy(true);
        try {
          const adapter = model.createEvidenceAdapter();
          for (const ingredient of terms) {
            if (!isCurrent(live, member, false)) return;
            const response = await adapter.query({ ingredient, authorized: true, includeLactation: lactation });
            if (!isCurrent(live, member, false)) return;
            if (response.query !== ingredient) throw new Error('外部查询不匹配');
            machine.enrichEvidence(response);
          }
        } catch {
          if (!isCurrent(live, member, false)) return;
          machine.warn({ phase: 'DETERMINISTIC_ANALYSIS', code: 'EXTERNAL_API_FAILED', message: '部分外部资料未能核实，保留本地结果。' });
        } finally { if (live === token.current) setBusy(false); }
      }
    }
    if (demo && sample) { setSampleItems(items => [...items, item]); setDemoAudit(true); }
    finish(machine, demo);
  }
  function clarify(option: string) {
    const machine = chatRun.current;
    if (!machine || !profile || machine.current.status !== 'AWAITING_CLARIFICATION') return;
    const medication = machine.current.confirmedMedications[0];
    if (!medication) return;
    if (option === '返回补填') {
      setEditor({ id: medication.confirmation.cardId, draft: draftOf(medication), member: profile.id, machine, entry: 'chat', demo: demoMode, source: 'MANUAL', resume: true });
      return;
    }
    try { machine.resumeClarification(medication, 'LIMITED_REVIEW'); machine.analyze(); finish(machine, demoMode); }
    catch { setError('无法继续检查，请重新开始。'); }
  }
  async function explain() {
    const machine = chatRun.current;
    if (!machine || !model || machine.current.phase !== 'CITED_EXPLANATION' || busy) return;
    if (!window.confirm('只向你配置的模型服务发送本轮必要的风险结构和可用公开证据，不发送成员档案、药箱或对话原文。继续？')) return;
    const live = token.current;
    const member = machine.current.profileId;
    setBusy(true);
    try {
      const explanation = await model.explain(machine.current.analysis);
      if (!isCurrent(live, member, false)) return;
      recordResult(machine.complete(explanation));
    } catch {
      if (live === token.current && machine.current.phase === 'CITED_EXPLANATION') {
        machine.warn({ phase: 'CITED_EXPLANATION', code: 'EXTERNAL_API_FAILED', message: '模型解释未完成，以下仍为本地检查结果。' }); recordResult(machine.complete());
      }
    } finally { if (live === token.current) setBusy(false); }
  }
  async function addChatCandidate() {
    if (!activeChatCandidate || !profile || proposalLock.current) return;
    if (demoMode) {
      if (!window.confirm('演示模式下仅将本次核对的药品加入临时演示药箱（不写入真实家庭药箱）。继续？')) return;
      setSampleItems(items => [...items, activeChatCandidate.item]); setDemoAudit(true);
      setChatCandidate(current => current ? { ...current, added: true } : undefined);
      navigate('audit');
      return;
    }
    const epoch = store.profileEpoch;
    const owner = profile.id;
    const batchId = newId();
    const { item, medication } = activeChatCandidate;
    const label = medication.productName ?? medication.chineseGenericName ?? '本次核对药品';
    const hasCompleteDoseAndFreq =
      medication.ingredients.length > 0 &&
      medication.ingredients.every(part => Boolean(part.dosePerIntake)) &&
      medication.frequency.kind !== 'UNKNOWN' &&
      !(medication.frequency.kind === 'AS_NEEDED' && medication.frequency.maxDosesPerDay === null);
    proposalLock.current = true; setProposalBusy(true); setError(''); setProposalError(''); setProposalNotice('');
    try {
      let batch: ActionProposalBatch;
      if (hasCompleteDoseAndFreq && db) {
        const checked = analyzeQuickCheck({
          profileId: owner,
          profile,
          candidateId: item.id,
          source: item.source === 'IMAGE' ? 'IMAGE' : 'MANUAL',
          trustPolicy: activeTrustPolicy,
        }, medication, cabinet, db);
        batch = buildQuickCheckAddProposal(checked, batchId, item.usageNote ?? null);
      } else {
        batch = ActionProposalBatchSchema.parse({
          batchId,
          summary: '将本次对话核对的药品加入当前药箱（待人工确认）。',
          warnings: ['部分成分、剂量或频次未补全，加入药箱后请核对说明书并补充。'],
          checkRisks: true,
          actions: [{
            type: 'add_cabinet_item',
            actionId: `add-${batchId}`,
            selected: true,
            member: { scope: 'current' },
            medication: draftOf(medication),
            usageNote: item.usageNote ?? null,
          }],
        });
      }
      const recorded = history.append({ role: 'user', content: `将对话核对的「${label}」加入当前成员药箱` });
      await recorded.saved;
      if (useAppStore.getState().activeProfileId !== owner || useAppStore.getState().profileEpoch !== epoch) return;
      await saveProposal({ batch, ownerId: owner, scope: 'formal', createdAt: new Date().toISOString(), status: 'pending', sessionId: recorded.key.id });
      recordProposalRefs([batch.batchId]);
      const records = await listProposals(owner, 'formal');
      if (useAppStore.getState().profileEpoch !== epoch) return;
      setProposals(records);
      setChatCandidate(current => current ? { ...current, added: true } : undefined);
      setProposalNotice('已生成加入药箱的待确认操作卡，请核对后点击「确认执行」。');
    } catch { setError('未能生成待确认加药卡片，本次检查结果仍保留。'); }
    finally { proposalLock.current = false; setProposalBusy(false); }
  }
  async function toggleItemStatus(item: CabinetItem) {
    if (item.profileId !== profile?.id) return;
    const nowIso = new Date().toISOString();
    const isStopped = item.status === 'STOPPED';
    const nextItem: CabinetItem = isStopped
      ? (() => {
        const { stoppedAt: _removed, ...rest } = item;
        return CabinetItemSchema.parse({ ...rest, status: 'ACTIVE', updatedAt: nowIso });
      })()
      : CabinetItemSchema.parse({
        ...item,
        status: 'STOPPED',
        stoppedAt: new Date(Math.max(Date.now(), item.startedAt ? Date.parse(item.startedAt) : 0)).toISOString(),
        updatedAt: nowIso,
      });
    try {
      if (demoMode) setSampleItems(items => items.map(row => row.id === nextItem.id ? nextItem : row));
      else await store.saveCabinetItem(nextItem);
    } catch {
      setError('未能更新药品状态。');
    }
  }
  async function remove(item: CabinetItem) {
    if (item.profileId !== profile?.id || !window.confirm(`从当前药箱删除「${item.productName ?? item.chineseGenericName ?? '此药品'}」？`)) return;
    try { if (demoMode) setSampleItems(items => items.filter(row => row.id !== item.id)); else await store.removeCabinetItem(item.id); }
    catch { setError('未能删除药箱条目。'); }
  }
  async function orchestrate(text: string): Promise<boolean> {
    if (demoMode || !model?.hasOrchestration || !profile || !db || !model.orchestrate) return false;
    if (!wantsRiskCheck(text) || !isManagementIntent(text)) return false;
    const guard = inspectPreGuardrail(newId(), profile.id, text);
    if (guard.status === 'BLOCKED') { recordUser(text); setState(guard); recordResult(guard); return true; }
    if (!window.confirm('将把这条需求发送给你配置的主模型做受限分析与操作草案整理（仅本次输入与当前成员编号，不发送其他家庭成员资料，不自动写入药箱）。继续？')) {
      setProposalNotice('已取消发送给主模型，未修改任何档案或药箱。');
      return true;
    }
    const live = ++token.current;
    const epoch = store.profileEpoch;
    const member = profile.id;
    const batchId = newId();
    const runId = newId();
    proposalLock.current = true; setProposalBusy(true); setBusy(true);
    try {
      const orchestrationResult = await model.orchestrate({
        runId,
        profileId: member,
        input: text,
        context: {
          members: [profile],
          cabinets: { [member]: cabinet },
          db,
          profile,
          authorizedExternalSources: false,
        },
      });
      if (!isCurrent(live, member, false, epoch)) return true;
      const recorded = history.append({ role: 'user', content: text });
      await recorded.saved;
      if (!isCurrent(live, member, false, epoch)) return true;
      const batchIds: string[] = [];
      if (orchestrationResult.proposedActions.length > 0) {
        const batch = buildOrchestrationProposalBatch(batchId, orchestrationResult);
        await saveProposal({ batch, ownerId: member, scope: 'formal', createdAt: new Date().toISOString(), status: 'pending', sessionId: recorded.key.id });
        batchIds.push(batch.batchId);
        const records = await listProposals(member, 'formal');
        if (!isCurrent(live, member, false, epoch)) return true;
        setProposals(records);
      }
      setState(null);
      const blocks: ChatOrchestration = [{
        type: 'trace',
        phase: 'POST_VALIDATION',
        status: orchestrationResult.status === 'BLOCKED' ? 'BLOCKED' : orchestrationResult.status === 'COMPLETE' ? 'COMPLETE' : 'WAITING',
        label: orchestrationResult.toolTrace.length
          ? `受限工具编排已执行 ${orchestrationResult.toolTrace.length} 次调用（${orchestrationResult.status}）`
          : `受限工具编排状态：${orchestrationResult.status}`,
      }];
      for (const check of orchestrationResult.deterministicCheckResults) {
        blocks.push({ type: 'deterministic_result', status: 'CITED_EXPLANATION', analysis: check.analysis, warnings: [...check.warnings, ...orchestrationResult.warnings] });
      }
      if (batchIds.length) blocks.push({ type: 'proposal_refs', batchIds });
      if (orchestrationResult.handoffSuggestion) {
        blocks.push({
          type: 'handoff_suggestion',
          reason: orchestrationResult.handoffSuggestion.reason,
          ...(orchestrationResult.handoffSuggestion.suggestedQuestions.length
            ? { suggestedQuestions: orchestrationResult.handoffSuggestion.suggestedQuestions }
            : {}),
          mode: orchestrationResult.handoffSuggestion.mode,
        });
      }
      const fallbackText = batchIds.length ? '已整理为待核对记录，不代表可开始用药。' : '尚未核对药品，请先确认药品信息。';
      blocks.push({ type: 'assistant_text', text: fallbackText });
      history.append({ role: 'assistant', content: fallbackText, orchestration: blocks });
      if (!batchIds.length && !orchestrationResult.deterministicCheckResults.length) {
        setBusy(false);
        begin('chat');
      }
      if (orchestrationResult.warnings.length) setProposalNotice(orchestrationResult.warnings.join(' '));
      return true;
    } catch (cause) {
      if (cause instanceof Error && cause.message.includes('没有受限工具编排能力')) {
        setProposalNotice('受限工具编排不可用，已回退到原有人工确认流程。');
        return false;
      }
      if (isCurrent(live, member, false, epoch)) {
        setProposalError('受限工具编排未能完成，未修改家庭档案或药箱；可检查模型连接或改用手动操作。');
      }
      return true;
    } finally {
      if (live === token.current) setBusy(false);
      proposalLock.current = false;
      setProposalBusy(false);
    }
  }
  async function propose(text: string, example?: ActionExample) {
    if (proposalLock.current) return;
    const demo = Boolean(example) || demoMode;
    const owner = demo ? demoProposalProfile.id : store.activeProfileId;
    const scope = demo ? 'demo' : 'formal';
    const epoch = store.profileEpoch;
    const live = ++token.current;
    const batchId = newId();
    followup.current = null;
    chatRun.current = null;
    const recorded = demo ? undefined : history.append({ role: 'user', content: text });
    if (demo) setDemoPrompt(text);
    const guard = inspectPreGuardrail(batchId, owner ?? GUEST_CHAT_OWNER, text);
    setState(guard); setProposalError(''); setProposalNotice('');
    if (guard.status === 'BLOCKED') { if (!demo) recordResult(guard); return; }
    if (!example && (demo || !model?.hasReasoning)) { setProposalError('未配置可用的主模型；可点击下方的本地演示示例。'); return; }
    if (!example && !window.confirm('仅把本次输入发送给你配置的主模型，可能包含你在这条消息中填写的健康信息。不发送已保存的档案、药箱或聊天历史。继续生成待确认草稿？')) return;
    if (!example && store.loading) { setProposalError('请等成员记录加载完成。'); return; }
    if (example) {
      history.select(); setDemoBatchId(batchId); setAlerts([]); setChatPrefill({ token: ++prefillSeq.current, text: '' }); navigate('chat');
      rememberDemo(demoProposalProfile.id); setDemoMode(true); setSample(undefined); setProposalDemo(demoProposalProfile); setSampleItems([]); setDemoAudit(false);
    }
    proposalLock.current = true; setProposalBusy(true);
    try {
      await recorded?.saved;
      const now = new Date();
      const startDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const draft = example ? buildActionExample(example, batchId, startDate) : await model!.proposeActions(text);
      if (live !== token.current || (!demo && useAppStore.getState().profileEpoch !== epoch)) return;
      const today = startDate;
      let dateAdjusted = false;
      const actions = draft.actions.map(action => {
        if (action.type !== 'export_ics_schedule' || !action.schedule.startDate || action.schedule.startDate >= today) return action;
        dateAdjusted = true;
        return { ...action, schedule: { ...action.schedule, startDate: today } };
      });
      const batch = ActionProposalBatchSchema.parse({ ...draft, batchId, checkRisks: wantsRiskCheck(text), warnings: dateAdjusted ? [...draft.warnings, '提醒开始日期早于今天，已按今天预填，请核对。'] : draft.warnings, actions: actions.map(action => ({ ...action, selected: true })) });
      if (example) {
        const existing = await demoProposalDb.profiles.get(demoProposalProfile.id);
        const items = existing ? await demoProposalDb.cabinetItems.where('profileId').equals(demoProposalProfile.id).toArray() : demoProposalCabinet;
        if (live !== token.current) return;
        setSampleItems(items); setDemoAudit(Boolean(existing));
      }
      await saveProposal({ batch, ownerId: owner, scope, createdAt: now.toISOString(), status: 'pending', ...(recorded ? { sessionId: recorded.key.id } : {}), ...(example ? { demoSeed: { profile: demoProposalProfile, cabinet: demoProposalCabinet } } : {}) });
      if (!demo) recordProposalRefs([batch.batchId]);
      const records = await listProposals(owner, scope);
      if (live === token.current && (demo || useAppStore.getState().profileEpoch === epoch)) { setProposals(records); setState(null); }
    } catch (cause) {
      if (live === token.current) setProposalError(cause instanceof Error ? cause.message : '未能准备操作卡，未修改药箱。');
    } finally { proposalLock.current = false; setProposalBusy(false); }
  }
  async function applyProposal(record: ProposalRecord, batch: ActionProposalBatch) {
    if (proposalLock.current || record.scope !== proposalScope || record.ownerId !== proposalOwner ||
        (record.sessionId !== undefined && record.sessionId !== history.session?.id)) throw new Error('成员或对话已切换，请重新打开原卡。');
    if (record.scope === 'formal' && (useAppStore.getState().activeProfileId !== record.ownerId || store.loading)) throw new Error('当前成员记录未就绪。');
    proposalLock.current = true; setProposalBusy(true); setProposalNotice('');
    try {
      const output = await executeProposal(record, batch, db);
      setProposals(records => records.map(item => item.batch.batchId === record.batch.batchId ? output.record : item));
      if (output.alreadyHandled) return;
      const ownerUnchanged = record.scope === 'demo' || useAppStore.getState().profileEpoch === store.profileEpoch;
      if (!ownerUnchanged) return;
      if (output.schedules.length) {
        try { downloadSchedule(output.schedules, batch.batchId, output.record.receipt?.executedAt); setProposalNotice('已发起日历下载；如浏览器未保存，可从已执行卡片重新下载。'); }
        catch { setProposalNotice('本地操作已完成，日历未能下载。可从已执行卡片重试。'); }
      }
      const destination = output.members.find(({ profile }) => profile.id === record.ownerId) ?? output.members[0];
      if (record.scope === 'demo' && destination) {
        rememberDemo(destination.profile.id); setProposalDemo(destination.profile); setSampleItems(destination.after); setDemoAudit(true);
      } else if (record.scope === 'formal') {
        await store.refreshCabinet();
        snapshot.current = useAppStore.getState().cabinet;
      }
      if (record.scope === 'formal' && useAppStore.getState().profileEpoch !== store.profileEpoch) return;
      if (db && destination && !exceedsAuditBudget(destination.after)) {
        if (record.scope === 'demo' || destination.profile.id === record.ownerId) {
          const { machine } = start('chat', '', destination.profile, destination.after, record.scope === 'demo');
          machine.checkCommittedCabinet(); finish(machine, record.scope === 'demo');
        } else {
          const result = analyzeCabinet(destination.profile.id, destination.after, db, undefined, destination.profile, activeTrustPolicy);
          setProposalNotice(current => [current, `已检查「${destination.profile.displayName}」的药箱：${result.report.findings.length} 项发现。切换到该成员可查看详情。`].filter(Boolean).join(' '));
        }
      }
      if (db) {
        const changes = output.members.flatMap(({ profile, before, after }) => {
          if (exceedsAuditBudget(before) || exceedsAuditBudget(after) || JSON.stringify(before) === JSON.stringify(after)) return [];
          const findings = riskChanges(
            analyzeCabinet(profile.id, before, db, undefined, profile, activeTrustPolicy),
            analyzeCabinet(profile.id, after, db, undefined, profile, activeTrustPolicy),
          );
          return findings.length ? [{ member: profile.id, findings }] : [];
        });
        setAlerts(previous => [...previous, ...changes]);
      } else if (output.members.length) {
        setProposalNotice(current => [current, '本地操作已完成，但药库还未就绪，未核对风险变化。'].filter(Boolean).join(' '));
      }
    } finally { proposalLock.current = false; setProposalBusy(false); }
  }
  async function dismissProposal(record: ProposalRecord) {
    if (proposalLock.current || record.scope !== proposalScope || record.ownerId !== proposalOwner) throw new Error('请回到生成提议时的成员或演示模式。');
    const cancelled = await cancelProposal(record);
    setProposals(items => items.map(item => item.batch.batchId === cancelled.batch.batchId ? cancelled : item));
  }
  const visibleProposals = proposals.filter(record => record.scope === proposalScope && record.ownerId === proposalOwner);
  const linkedCards = visibleProposals.filter(record => record.sessionId !== undefined && record.sessionId === history.session?.id);
  const legacyCards = visibleProposals.filter(record => record.sessionId === undefined);
  const messages: ChatMessageRecord[] = demoMode
    ? [
      ...(demoPrompt ? [{ profileId: DEMO_PROFILE.id, role: 'user' as const, content: demoPrompt, createdAt: '' }] : []),
      ...(demoHandoffOffer ? [{
        profileId: DEMO_PROFILE.id,
        role: 'assistant' as const,
        content: demoHandoffOffer.reason,
        createdAt: 'demo-handoff',
        orchestration: [
          { type: 'assistant_text' as const, text: demoHandoffOffer.reason },
          { type: 'handoff_suggestion' as const, reason: demoHandoffOffer.reason, mode: demoHandoffOffer.mode },
        ],
      }] : []),
    ]
    : history.messages;
  const doseIds = new Set(audit?.report.dailyDoses.filter(dose => dose.status === 'ABOVE_LIMIT').map(dose => 'dose-' + dose.ingredient));
  // A daily limit is also emitted as a finding; count that same finding only once.
  const highRiskCount = new Set([...doseIds, ...(audit?.report.findings.filter(finding => finding.assessment.level === 'HIGH').map(finding => finding.id) ?? [])]).size;
  const summary = exceedsAuditBudget(cabinet) ? '药箱超出核对上限，未生成完整报告' : (!demoMode && store.loading) ? '正在读取当前药箱' : (!demoMode && store.storageError) ? '当前药箱读取失败'
    : !cabinet.length ? '当前无在服药品' : '当前药箱 ' + cabinet.length + ' 种药 · ' + (highRiskCount ? '检出 ' + highRiskCount + ' 项高危风险'
    : audit ? '未检出高危项，不等同于安全' : '尚未完成本地体检');
  function renderProposal(record: ProposalRecord) {
    const downloadToken = token.current;
    const openCabinet = <button type="button" className="button button-secondary" onClick={() => { const member = record.receipt?.memberIds.find(id => id === store.activeProfileId) ?? record.receipt?.memberIds[0]; if (!demoMode && member) void store.selectProfile(member); navigate('audit'); }}>去药箱查看</button>;
    return <Suspense key={record.batch.batchId} fallback={viewFallback}><LazyActionProposalCard batch={record.batch} status={record.status} ownerLabel={record.scope === 'demo' ? '仅写入演示空间' : active && record.ownerId === active.id ? active.displayName : record.ownerId ? '提议时选定的成员' : '未选择成员'} detail={record.status === 'executed' && record.batch.actions.some(action => action.selected && ['add_cabinet_item', 'update_cabinet_item', 'remove_cabinet_item'].includes(action.type)) ? '已写入本地药箱' : undefined} targetItems={record.scope === 'demo' ? (profile?.id === demoProposalProfile.id && sampleItems.length ? sampleItems : demoProposalCabinet) : record.ownerId === active?.id ? cabinet : undefined} footerAction={record.status === 'executed' ? openCabinet : undefined} onConfirm={batch => applyProposal(record, batch)} onCancel={() => dismissProposal(record)} onDownload={record.schedules?.length && record.scope === 'formal' ? async () => {
      if (!window.confirm('复查当前药箱并重新导出日程？文件包含用药信息。')) return;
      try {
        const schedules = await recheckSchedules(record, db);
        if (useAppStore.getState().activeProfileId !== record.ownerId || token.current !== downloadToken) return;
        downloadSchedule(schedules, record.batch.batchId, record.receipt?.executedAt);
        setProposalNotice('已发起日历下载。');
      } catch { setProposalNotice('日程未通过当前药箱复查或无法下载。请与药师核对。'); }
    } : undefined} /></Suspense>;
  }
  const proposalFeedback = <>
    {proposalError && <p className="warning-card" role="alert">{proposalError}</p>}
    {proposalNotice && <p className="muted" role="status">{proposalNotice}</p>}
    {alerts.filter(alert => alert.member === profile?.id).map((alert, index) => <section key={index} className="warning-card" aria-label="药箱新增或加重的风险"><strong>药箱新增或加重的风险</strong>{alert.findings.map(finding => <p key={finding.id}><RiskBadge level={finding.assessment.level} /> {finding.subject}：{finding.assessment.reason}</p>)}</section>)}
  </>;
  const shortcuts = <section className="pc-examples" aria-label="免 Key 演示与操作示例">
    {demoMode && !publicDemo && (
      <div className="pc-demo-exit-bar">
        <span>当前处于模拟体验空间，不会改动你的真实家庭药箱</span>
        <button type="button" className="button button-secondary pc-demo-exit-btn" disabled={proposalBusy} onClick={toggleDemo}>
          <LogOut size={14} aria-hidden="true" />退出模拟体验
        </button>
      </div>
    )}
    <div className="example-heading"><h2>试试这些例子</h2><span>虚构资料 · 不写入你的药箱</span></div>
    <div className="pc-chat-shortcuts">
      {demoScenarios.map(entry => {
        const scenario = publicDemo && entry.id === 'statin-red-yeast' ? publicSupplementExample : entry;
        const { icon: Icon, hint } = examples[scenario.id];
        return <button className="example-card" key={scenario.id} type="button" aria-label={scenario.title}
          disabled={busy || proposalBusy || (!db && !scenario.guardrailInput)} onClick={() => selectDemo(scenario)}>
          <span className="example-icon" data-scenario={scenario.id}><Icon size={20} aria-hidden="true" /></span>
          <span><strong>{scenario.title}</strong><small>{hint}</small></span>
          <ArrowUpRight size={17} aria-hidden="true" />
        </button>;
      })}
    </div>
    <div className="example-actions"><span>操作演示</span>
      {actionExamples.map(example => <button type="button" key={example.id} className="link-button" disabled={busy || proposalBusy} onClick={() => void propose(example.text, example)}>
        {example.id === 'mother' ? '给妈妈建档与核对日程' : example.label.replace(/^演示：/, '')}<ArrowRight size={14} aria-hidden="true" />
      </button>)}
    </div>
  </section>;
  const realUserPrompts = <section className="pc-real-prompts" aria-label="常见用药问题">
    <div className="real-prompts-heading"><h2>你可以直接问</h2><span>点击自动填入，按实际药名修改</span></div>
    <div className="pc-prompt-list">
      {realPromptChips.map(item => (
        <button
          key={item.label}
          type="button"
          className="prompt-chip"
          disabled={busy || proposalBusy}
          onClick={() => setChatPrefill({ token: ++prefillSeq.current, text: item.prefill })}
        >
          <span>{item.label}</span>
          <ChevronRight size={15} aria-hidden="true" />
        </button>
      ))}
    </div>
    <div className="pc-demo-nudge">
      <span>想先用模拟药箱体验流程？</span>
      <button type="button" className="pc-demo-nudge-btn" disabled={busy || proposalBusy} onClick={toggleDemo}>
        进入免 Key 模拟体验<ChevronRight size={14} aria-hidden="true" />
      </button>
    </div>
  </section>;
  function togglePersonaMode() {
    const next: SafetyPreferences = {
      ...safetyPrefs,
      personaMode: safetyPrefs.personaMode === 'companion' ? 'clinical' : 'companion',
    };
    setSafetyPrefs(next);
    void saveSafetyPreferences(next, host?.safetyPrefsStore).catch(() => undefined);
  }
  const canUseImage = !demoMode && Boolean(model?.hasVision);
  const visionHint = demoMode ? undefined : model?.visionDisabledReason;
  const quickActions = !demoMode ? (
    <nav className="pc-quick-actions" aria-label="常用操作入口">
      {canUseImage ? (
        <label className="quick-action-tile quick-action-scan file-button">
          <span className="quick-action-icon" aria-hidden="true"><ImagePlus size={21} strokeWidth={2} /></span>
          <span className="quick-action-copy">
            <strong>拍药盒查成分</strong>
            <small>拍照识别成分，自动排查重药与超量</small>
          </span>
          <ChevronRight size={18} className="quick-action-arrow" aria-hidden="true" />
          <input type="file" accept="image/*" disabled={busy} onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void image('chat', file);
          }} />
        </label>
      ) : (
        <button type="button" className="quick-action-tile quick-action-scan" onClick={() => setOverlay('settings')}>
          <span className="quick-action-icon" aria-hidden="true"><ImagePlus size={21} strokeWidth={2} /></span>
          <span className="quick-action-copy">
            <strong>拍药盒查成分</strong>
            <small>配置视觉模型，拍照自动识别药盒</small>
          </span>
          <ChevronRight size={18} className="quick-action-arrow" aria-hidden="true" />
        </button>
      )}
      <div className="quick-action-subgrid">
        <button
          type="button"
          className="quick-action-tile quick-action-check"
          disabled={busy || proposalBusy}
          onClick={() => {
            if (profile && db) begin('chat');
            else setChatPrefill({ token: ++prefillSeq.current, text: '帮我查一下这两种药能不能一起吃：' });
          }}
        >
          <span className="quick-action-icon" aria-hidden="true"><ShieldCheck size={20} strokeWidth={2} /></span>
          <span className="quick-action-copy">
            <strong>录药查冲突</strong>
            <small>离线查重药与日剂量</small>
          </span>
        </button>
        <button
          type="button"
          className="quick-action-tile quick-action-log"
          disabled={busy || proposalBusy}
          onClick={() => {
            if (profile && db) begin('cabinet');
            else navigate('profiles');
          }}
        >
          <span className="quick-action-icon" aria-hidden="true"><PlusCircle size={20} strokeWidth={2} /></span>
          <span className="quick-action-copy">
            <strong>记一盒在用药</strong>
            <small>加进药箱并自动排日程</small>
          </span>
        </button>
      </div>
    </nav>
  ) : undefined;
  const personaHeading = demoMode
    ? (sample?.title ?? '免 Key 演示')
    : safetyPrefs.personaMode === 'clinical'
      ? '家庭用药安全核对台'
      : '今天想核对什么？';
  const personaSubtitle = demoMode
    ? '用模拟药箱体验本地检查，不写入正式药箱。'
    : safetyPrefs.personaMode === 'clinical'
      ? '基于本地药库与证据编号核对相互作用、日剂量与缺失项。'
      : '拍药盒、查冲突、排日程，数据只留在你本机。';
  const footerNode = <footer className="footer"><span>本工具不能替代医生或药师。请勿据此自行开始、停用、减量或替换处方药。急症请联系当地急救服务。</span><details><summary>数据来源与许可</summary><span>DDInter 2.0 · 中南大学湘雅药学院 · <a href="https://ddinter2.scbdd.com/terms/" target="_blank" rel="noreferrer">来源条款</a> · <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank" rel="noreferrer">CC BY-NC-SA 4.0</a>（非商用，数据经清洗、重组和压缩后按原许可共享）</span>{publicDemo ? <span><a href="/assets/takepill.manifest.json">药库版本与修改说明</a> · <a href="/licenses.txt">开源许可</a> · 来源不保证完整性或准确性。</span> : <span>iDISK 2.0 · Yu Hou、Jeffrey R. Bishop、Hongfang Liu、Rui Zhang（JMIR 2025;27:e67677）· 含第三方资料，仅限本地核对。</span>}</details></footer>;
  const visibleChatProposals = useMemo(
    () => (demoMode ? legacyCards.filter(record => demoBatchId === undefined || record.batch.batchId === demoBatchId) : linkedCards)
      .map(record => ({ id: record.batch.batchId, createdAt: record.createdAt, card: renderProposal(record) })),
    [demoMode, legacyCards, demoBatchId, linkedCards, active, profile, cabinet, sampleItems, db],
  );
  const isChatWelcome = view === 'chat' && !history.session && !messages.length && !state && !visibleChatProposals.length;
  const chat = <SafetyChat prefill={chatPrefill} onSend={(submittedText) => {
    const text = (submittedText ?? '').trim();
    if (!text || proposalLock.current) return;
    setError(''); setProposalError(''); setProposalNotice('');
    setDemoHandoffOffer(null);
    const guard = inspectPreGuardrail(newId(), profile?.id ?? GUEST_CHAT_OWNER, text);
    if (guard.status === 'BLOCKED') {
      recordUser(text);
      setState(guard);
      if (!demoMode) recordResult(guard);
      return;
    }
    if (!isManagementIntent(text) && !wantsRiskCheck(text)) {
      if (wantsHandoffCard(text)) {
        recordUser(text);
        const mode: 'clinic' | 'emergency' = /急诊|急救|120/i.test(text) ? 'emergency' : 'clinic';
        if (!profile) {
          if (!demoMode) {
            history.append({ role: 'assistant', content: '请先在左侧选择或建立成员档案，即可生成对应的就医一页纸。' });
          } else {
            setProposalNotice('请先在左侧选择或建立成员档案，即可生成对应的就医一页纸。');
          }
          return;
        }
        const reason = '已为你汇总当前成员的在服药箱与核对结果，可直接预览、按需隐藏隐私字段并导出。';
        if (demoMode) {
          setDemoHandoffOffer({ mode, reason });
        } else {
          history.append({
            role: 'assistant',
            content: reason,
            orchestration: [
              { type: 'assistant_text', text: reason },
              { type: 'handoff_suggestion', reason, mode },
            ],
          });
        }
        return;
      }
      if (isConsultationWrapUp(text) && profile && (messages.length > 0 || state !== null || audit !== null)) {
        recordUser(text);
        const closingText = safetyPrefs.personaMode === 'clinical'
          ? '本轮核对已告一段落。如后续需要门诊复诊或咨询药师，可直接导出就医一页纸。'
          : '好呀，这轮先聊到这里。如果接下来要去看医生或问药师，我顺手帮你把药箱和要点备成了就医一页纸，点下面就能看。';
        const reason = '本轮对话收尾，可顺手导出当前药箱与风险摘要供看病时出示。';
        if (demoMode) {
          setDemoHandoffOffer({ mode: 'clinic', reason });
        } else {
          history.append({
            role: 'assistant',
            content: closingText,
            orchestration: [
              { type: 'assistant_text', text: closingText },
              { type: 'handoff_suggestion', reason, mode: 'clinic' },
            ],
          });
        }
        return;
      }
    }
    void (async () => { if (await orchestrate(text)) return; if (isManagementIntent(text)) await propose(text); else begin('chat', text); })();
  }} onImage={(blob, draftText) => void image('chat', blob, draftText)} state={state} messages={messages} demo={demoMode} busy={busy || proposalBusy}
    proposals={visibleChatProposals}
    feedback={proposalFeedback} shortcuts={demoMode || publicDemo ? shortcuts : realUserPrompts} quickActions={quickActions} footer={footerNode} canUseImage={canUseImage} visionHint={visionHint} onOpenSettings={() => setOverlay('settings')}
    onOpenHandoff={openHandoff}
    canAddCandidate={Boolean(activeChatCandidate && state && 'runId' in state && state.runId === activeChatCandidate.runId)}
    onAddCandidate={() => void addChatCandidate()}
    profile={profile} cabinet={cabinet} emergencyAdapter={host?.emergencyAdapter}
    heading={personaHeading}
    subtitle={personaSubtitle}
    summary={!profile && !demoMode && !store.loading && !store.storageError
      ? <button className="pc-cabinet-summary pc-status-onboarding" type="button" onClick={() => navigate('profiles')}>
          <span className="pc-status-icon" aria-hidden="true"><UserPlus size={18} /></span>
          <span className="pc-status-copy">
            <strong>先为自己或家人建档</strong>
            <small>填好年龄、过敏史和慢病，冲突排查更准确</small>
          </span>
          <ChevronRight size={17} className="pc-status-arrow" aria-hidden="true" />
        </button>
      : <button type="button" className="pc-cabinet-summary" data-high-risk={highRiskCount ? 'true' : undefined} onClick={() => navigate('audit')}>
          <span className="pc-status-icon" aria-hidden="true"><BriefcaseMedical size={18} /></span>
          <span className="pc-status-copy">
            <strong>{demoMode ? '模拟药箱状态' : `${profile?.displayName ?? '当前成员'} · ${cabinet.length ? `在服 ${cabinet.length} 种药` : '药箱还是空的'}`}</strong>
            <small>{summary}</small>
          </span>
          <ChevronRight size={17} className="pc-status-arrow" aria-hidden="true" />
        </button>}
    hasSession={Boolean(history.session)} onClarify={clarify} onExplain={!demoMode && model?.hasReasoning ? () => void explain() : undefined} />;
  return <div className="app-shell pc-app">
    <WorkspaceNavigation view={view} onNavigate={navigate} onNewChat={newChat} member={demoMode ? <span className="pill">演示成员 · 与正式药箱隔离</span> : <MemberSwitcher disabled={proposalBusy} />} memberName={demoMode ? '演示成员' : active?.displayName ?? '未选择成员'}
      sessions={history.sessions} activeSessionId={history.session?.id ?? null} onSelectSession={openSession} onRenameSession={history.rename}
      onDeleteSession={id => { if (history.session?.id === id) newChat(); void history.remove(id); }} demo={demoMode} onToggleDemo={toggleDemo}
      personaMode={safetyPrefs.personaMode} onTogglePersona={togglePersonaMode}
      onSettings={() => setOverlay('settings')} onOpenHandoff={() => { if (profile) openHandoff(); else navigate('profiles'); }} hasProfile={Boolean(profile)} highRiskCount={highRiskCount} disabled={proposalBusy} />
    <div className="pc-stage" data-view={view} data-welcome={isChatWelcome ? 'true' : undefined}>
    <div className="workspace-bar"><span>{viewTitles[view]}</span><div className="workspace-bar-right"><span><LockKeyhole size={14} aria-hidden="true" />{demoMode ? '演示空间' : '家庭资料保存在本机'}</span></div></div>
    {publicDemo && <aside className="public-coverage">非商业演示 · 药库仅含 DDInter 2.0，未包含 iDISK 补充剂资料。未查到不代表安全。</aside>}
    <main className="pc-main" data-view={view} data-welcome={isChatWelcome ? 'true' : undefined}>
      {view !== 'chat' && (
        <div className="intro-row">
          <div>
            <h1>{viewTitles[view]}</h1>
            {sample && demoMode && <p className="lede">{sample.title} · 样例不是用药建议。</p>}
          </div>
          {view === 'audit' && (
            <div className="pc-actions">
              <button type="button" className="button button-primary" disabled={!db || !profile} onClick={() => begin('cabinet')}>记一盒药</button>
              {!demoMode && model?.hasVision && (
                <label className="button button-secondary file-button">
                  拍药盒
                  <input type="file" accept="image/*" disabled={busy || !profile} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void image('cabinet', file); }} />
                </label>
              )}
              <button
                type="button"
                className="button button-secondary"
                disabled={!profile}
                onClick={() => discuss('帮我把这盒药加入药箱：药名是____，每次吃____，每天____次，饭前/饭后____')}
              >
                让 AI 帮我记
              </button>
              <button type="button" className="button button-secondary" disabled={!profile} onClick={() => openHandoff()}>就医一页纸</button>
            </div>
          )}
        </div>
      )}
      {!profile && !demoMode && !store.loading && !store.storageError && view !== 'profiles' && view !== 'chat' && <div className="pc-actions"><span>先为自己或家人建立档案，病史不清楚可以留为未知。</span><button type="button" className="button button-secondary" onClick={() => navigate('profiles')}>前往建档</button></div>}
      {exceedsAuditBudget(cabinet) && <p role="alert" className="warning-card">超过单次核对上限（50 条药品或 100 项成分），未生成完整报告。请携带清单咨询药师。</p>}
      {(error || history.error) && <p className="warning-card" role="alert">{error || history.error}</p>}
      {view === 'audit' && (
        <div className="stack audit-workspace">
          {!profile && <p className="muted">请先在「成员档案管理」中建档，或回到新对话体验免 Key 演示。</p>}
          <Suspense fallback={viewFallback}>
            <LazyFamilyCabinet
              cabinet={cabinet}
              analysis={audit}
              canUseImage={!demoMode && Boolean(model?.hasVision)}
              busy={busy}
              hasProfile={Boolean(db && profile)}
              onAddManual={() => begin('cabinet')}
              onUploadImage={file => void image('cabinet', file)}
              onAskAiToAdd={() => discuss('帮我把这盒药加入药箱：药名是____，每次吃____，每天____次，饭前/饭后____')}
              onEdit={item => begin('cabinet', '', item)}
              onToggleStatus={item => void toggleItemStatus(item)}
              onRemove={item => void remove(item)}
              onDiscuss={text => discuss(text)}
            />
          </Suspense>
        </div>
      )}
      {view === 'profiles' && <Suspense fallback={viewFallback}><LazyProfilesWorkspace demo={demoMode} onExitDemo={() => { toggleDemo(); navigate('profiles'); }} disabled={proposalBusy} {...(host?.webDavFetch !== undefined ? { webDavFetch: host.webDavFetch } : {})} /></Suspense>}
      {view === 'chat' && chat}
      {view === 'chat' && !demoMode && legacyCards.length > 0 && <details className="pc-details"><summary>旧版操作卡（{legacyCards.length}）</summary><div className="stack">{legacyCards.map(renderProposal)}</div></details>}
    </main>
    {view !== 'chat' && footerNode}
    </div>
    {overlay === 'settings' && demoMode && <Modal title="演示模式" onClose={() => setOverlay(null)}><p>演示不读取或使用真实密钥。请退出演示后再配置模型。</p></Modal>}
    {overlay === 'settings' && !demoMode && <Modal title="模型与 MCP 设置" onClose={() => setOverlay(null)}><Suspense fallback={viewFallback}><LazySettings onSaved={setSettings} onSafetyPrefsSaved={setSafetyPrefs} {...(host?.settingsStore !== undefined ? { settingsStore: host.settingsStore } : {})} {...(host?.safetyPrefsStore !== undefined ? { safetyPrefsStore: host.safetyPrefsStore } : {})} {...(host?.evalManifest !== undefined ? { evalManifest: host.evalManifest } : {})} {...(host?.allowProxy !== undefined ? { allowProxy: host.allowProxy } : {})} /></Suspense></Modal>}
    {overlay === 'handoff' && profile && (
      <Modal title="就医一页纸" description="复诊或急诊时可出示本页。导出的文件含健康信息，请妥善保存。" onClose={() => setOverlay(null)}>
        <Suspense fallback={viewFallback}>
          <LazyHandoffCard
            profile={profile}
            cabinet={cabinet}
            analysis={handoffContext.analysisOverride !== undefined ? handoffContext.analysisOverride : audit}
            initialMode={handoffContext.mode}
            suggestedQuestions={handoffContext.suggestedQuestions}
            emergencyReason={handoffContext.emergencyReason}
            emergencyTriggerSummary={handoffContext.emergencyTriggerSummary}
            emergencyAdapter={host?.emergencyAdapter}
            {...(host?.onPrintHandoff !== undefined ? { onPrint: host.onPrintHandoff } : {})}
          />
        </Suspense>
      </Modal>
    )}
    {editor && <Modal title={editor.editing ? '编辑药品与日程' : '记一盒药'} description="填好常用信息就能自动排好日程；不确定的内容可以留空。" onClose={() => { setEditor(undefined); setState(null); }}><Suspense fallback={viewFallback}><LazyMedicationEditor key={editor.id} draft={editor.draft} details={editor.editing} regimen={editor.editing?.regimen} onConfirm={commit} label={editor.entry === 'cabinet' ? '确认并保存' : '确认并检查'} /></Suspense></Modal>}
  </div>;
}
