import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { analyzeCabinet, createConfirmationCard, generateIcsSchedule, inspectPreGuardrail, isManagementIntent, wantsRiskCheck, MedicationSafetyMachine, type DatabaseReader } from '@takepill/core/browser';
import { ActionProposalBatchSchema, CabinetItemSchema, ConfirmedMedicationSchema, type ActionProposalBatch, type CabinetItem, type CalendarSchedule, type ConfirmedMedication, type ExtractionDraft, type FamilyProfile, type FsmState } from '@takepill/shared';
import { compressMedicationImage } from '../adapters/browser';
import { demoScenarios, asConfirmed, type DemoScenario } from '../demo/scenarios';
import { createBrowserModel, readModelSettings, type ModelSettings } from '../model';
import { useAppStore, type UiAnalysis } from '../state/useAppStore';
import { useChatHistory } from '../state/useChatHistory';
import { WorkspaceNavigation, type WorkspaceView as View } from './WorkspaceNavigation';
import { demoProposalDb, GUEST_CHAT_OWNER, type ChatMessageRecord, type ChatOrchestration } from '../storage/db';
import { actionExamples, buildActionExample, demoProposalCabinet, demoProposalProfile, type ActionExample } from '../demo/action-examples';
import { cancelProposal, executeProposal, listProposals, saveProposal, type ProposalRecord } from '../storage/action-proposals';
import { ActionProposalCard } from './ActionProposalCard';
import { RiskBadge } from './RiskBadge';
import { MemberSwitcher, ProfilesWorkspace } from './MemberSwitcher';
import { CabinetAudit } from './CabinetAudit';
import { QuickCheck } from './QuickCheck';
import { SafetyChat } from './SafetyChat';
import { SpacingSchedule } from './SpacingSchedule';
import { HandoffCard } from './HandoffCard';
import { Settings } from './Settings';
import { Modal } from './Modal';
import { MedicationEditor } from './MedicationEditor';

const viewTitles: Record<View, string> = { chat: '安全问答', audit: '家庭药箱与体检', 'quick-check': '买前查一查', profiles: '成员档案管理' };
type Entry = 'cabinet' | 'quick' | 'chat';
type Editor = { id: string; draft: ExtractionDraft; member: string; machine: MedicationSafetyMachine; entry: Entry; editing?: CabinetItem; demo: boolean; resume?: boolean };
type Candidate = { item: CabinetItem; result: UiAnalysis; cabinet: readonly CabinetItem[] };
const emptyDraft = (productName: string | null = null): ExtractionDraft => ({ productName, chineseGenericName: null, category: 'UNKNOWN', ingredients: [], frequency: { kind: 'UNKNOWN' }, contraindicationExcerpts: [] });
const draftOf = ({ confirmation: _confirmation, usageNote: _usageNote, ...draft }: ConfirmedMedication): ExtractionDraft => draft;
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
const demoProfile: FamilyProfile = { id: 'demo-member', displayName: '演示成员（模拟）', ageGroup: 'ADULT', sex: 'UNKNOWN', pregnancy: 'UNKNOWN', breastfeeding: 'UNKNOWN', allergies: { status: 'UNKNOWN' }, chronicConditions: { status: 'UNKNOWN' }, liverFunction: 'UNKNOWN', kidneyFunction: 'UNKNOWN' };
const newId = () => crypto.randomUUID();

export function Shell({ db }: { db: DatabaseReader | null }) {
  const store = useAppStore();
  const [view, setView] = useState<View>('chat');
  const [demoPrompt, setDemoPrompt] = useState('');
  // undefined restores legacy demo cards on reload; null is an intentionally empty chat.
  const [demoBatchId, setDemoBatchId] = useState<string | null>();
  const [overlay, setOverlay] = useState<'settings' | 'handoff' | null>(null);
  const [settings, setSettings] = useState<ModelSettings>();
  const [initialDemo] = useState(() => { try { return sessionStorage.getItem('takepill-action-demo'); } catch { return null; } });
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
  const [candidate, setCandidate] = useState<Candidate>();
  const [input, setInput] = useState('');
  const [state, setState] = useState<FsmState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const followup = useRef<CabinetItem | null>(null);
  const token = useRef(0);
  const model = useMemo(() => settings ? createBrowserModel(settings) : null, [settings]);
  const active = store.profiles.find(profile => profile.id === store.activeProfileId);
  const profile = demoMode ? proposalDemo ?? demoProfile : active;
  const proposalScope = demoMode ? 'demo' : 'formal';
  const proposalOwner = demoMode ? demoProposalProfile.id : store.activeProfileId;
  const history = useChatHistory(store.activeProfileId, !demoMode);
  const chatRun = useRef<MedicationSafetyMachine | null>(null);
  const cabinet = demoMode ? sampleItems : store.cabinet;
  const formalAudit = useMemo(() => {
    if (!db || !active || !store.cabinet.length || store.cabinet.some(item => item.profileId !== active.id)) return null;
    return analyzeCabinet(active.id, store.cabinet, db, undefined, active);
  }, [active, store.cabinet, db]);
  const sampleProfile = proposalDemo ?? demoProfile;
  const sampleReport = useMemo(() => demoMode && demoAudit && db && sampleItems.length ? analyzeCabinet(sampleProfile.id, sampleItems, db, undefined, sampleProfile) : null, [demoMode, demoAudit, db, sampleItems, sampleProfile]);
  const audit = demoMode ? sampleReport : formalAudit;
  const result = candidate && candidate.item.profileId === profile?.id && candidate.cabinet === cabinet ? candidate : undefined;

  useEffect(() => {
    void useAppStore.getState().load().catch(() => setError('无法读取本地家庭档案。'));
    void readModelSettings().then(setSettings).catch(() => setError('无法读取本地模型设置。'));
  }, []);
  function invalidate() {
    token.current += 1; chatRun.current = null; followup.current = null;
    history.select(); setDemoPrompt(''); setDemoBatchId(null); setAlerts([]); setEditor(undefined); setCandidate(undefined); setState(null); setBusy(false); setError(''); setInput('');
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
    newChat(); setInput(text); followup.current = item ?? null;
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
    if ('analysis' in result) blocks.push({ type: 'deterministic_result', status: result.status === 'COMPLETE' ? 'COMPLETE' : 'CITED_EXPLANATION', analysis: result.analysis });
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
    invalidate(); setOverlay(null); setSample(undefined); setSampleItems([]); setDemoAudit(false); setDemoMode(!demoMode); navigate('chat');
  }
  function isCurrent(live: number, member: string, demo: boolean, epoch = store.profileEpoch) {
    const current = useAppStore.getState();
    return live === token.current && (demo || (current.activeProfileId === member && current.profileEpoch === epoch));
  }
  function start(entry: Entry, text: string, member: FamilyProfile, list: readonly CabinetItem[], demo: boolean) {
    const live = ++token.current;
    if (entry !== 'chat') { chatRun.current = null; setState(null); }
    const machine = new MedicationSafetyMachine({ runId: newId(), profileId: member.id, profile: member, db, cabinet: list, onProgress: update => {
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
    setEditor({ id: card.id, draft: card.draft, member, machine, entry, editing, demo });
  }
  function begin(entry: Entry, text = '', editing?: CabinetItem) {
    setError(''); if (entry === 'quick') setCandidate(undefined);
    if (!profile) {
      if (entry === 'chat') {
        const guard = inspectPreGuardrail(newId(), GUEST_CHAT_OWNER, text);
        if (guard.status === 'BLOCKED') { recordUser(text); setState(guard); if (!demoMode) recordResult(guard); return; }
      }
      setError('请先从左侧选择成员，或在成员档案管理中建档。'); return;
    }
    if (!demoMode && (store.loading || store.storageError)) { setError('请等当前成员记录读取成功后再检查。'); return; }
    const { machine, blocked } = start(entry, text, profile, cabinet.filter(item => item.id !== editing?.id), demoMode);
    if (entry === 'chat') recordUser(text);
    if (blocked) { if (entry === 'chat' && !demoMode) recordResult(machine.current); setEditor(undefined); return; }
    const linked = entry === 'chat' ? followup.current : null;
    if (entry === 'chat') followup.current = null;
    openEditor(entry, machine, profile.id, demoMode, editing ? draftOf(asConfirmed(editing)) : linked?.profileId === profile.id ? draftOf(asConfirmed(linked)) : emptyDraft(entry === 'quick' ? text.trim() || null : null), 'MANUAL', editing);
  }
  async function image(entry: Entry, blob: Blob) {
    setError(''); if (entry === 'quick') setCandidate(undefined);
    if (!profile) { setError('请先从左侧选择成员，或在成员档案管理中建档。'); return; }
    if (!demoMode && (store.loading || store.storageError)) { setError('请等当前成员记录读取成功再上传图片。'); return; }
    const text = entry === 'chat' ? input : '';
    const { live, machine, blocked } = start(entry, text, profile, cabinet, demoMode);
    if (entry === 'chat') { recordUser(text.trim() || '上传药盒图片核对'); setInput(''); }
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
    const { machine, blocked } = start('chat', scenario.input, demoProfile, seeded, true);
    if (blocked) return;
    const item = scenario.items.at(-1);
    if (item) openEditor('chat', machine, demoProfile.id, true, draftOf(asConfirmed(item)));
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
  async function commit(draft: ExtractionDraft) {
    if (!editor || profile?.id !== editor.member) throw new Error('成员已切换，请重新开始。');
    const { machine, member, demo, entry, editing } = editor;
    if (!db) throw new Error('本地药库未就绪，请加载后重新开始检查。');
    const medication = ConfirmedMedicationSchema.parse({ ...draft, ...(editing?.usageNote ? { usageNote: editing.usageNote } : {}), confirmation: { cardId: editor.id, confirmedBy: 'USER', confirmedAt: new Date().toISOString() } });
    const item = CabinetItemSchema.parse({ ...medication, profileId: member, id: editing?.id ?? `${machine.current.runId}-candidate-0` });
    if (entry === 'cabinet') {
      if (demo) { setSampleItems(items => [...items.filter(row => row.id !== item.id), item]); setDemoAudit(true); }
      else await store.saveCabinetItem(item);
      setEditor(undefined); return;
    }
    if (editor.resume) machine.resumeClarification(medication); else machine.confirm(medication);
    setEditor(undefined);
    if (entry === 'chat' && !demo && !editor.resume && (!draft.ingredients.length || draft.ingredients.some(row => !row.dosePerIntake) || draft.frequency.kind === 'UNKNOWN')) {
      machine.askClarification([{ id: 'details', prompt: '还缺成分、单次剂量或每日频次。你想补填，还是先查看有限结果？', options: ['返回补填', '暂不清楚，查看有限结果'] }]);
      return;
    }
    const stage = machine.analyze();
    if (stage.phase !== 'CITED_EXPLANATION') return;
    if (entry === 'quick') {
      setCandidate({ item, cabinet, result: { ...stage.analysis, warnings: stage.warnings.map(warning => warning.message) } }); machine.complete(); return;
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
      setEditor({ id: medication.confirmation.cardId, draft: draftOf(medication), member: profile.id, machine, entry: 'chat', demo: demoMode, resume: true });
      return;
    }
    try { machine.resumeClarification(medication); machine.analyze(); finish(machine, demoMode); }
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
  async function addCandidate() {
    if (!result || result.item.profileId !== profile?.id) return;
    try {
      if (demoMode) { setSampleItems(items => [...items, result.item]); setDemoAudit(true); }
      else await store.saveCabinetItem(result.item);
      setCandidate(undefined); navigate('audit');
    } catch { setError('转入药箱失败，候选结果仍保留。'); }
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
    try {
      const result = await model.orchestrate({ runId: newId(), profileId: profile.id, input: text, context: { members: store.profiles, cabinets: { [profile.id]: cabinet }, db, profile }, model: { supportsTools: false, step: async () => ({ assistantText: '', toolCalls: [] }) } });
      recordUser(text);
      if (result.deterministicCheckResults[0]) {
        const check = result.deterministicCheckResults[0];
        setState({ runId: newId(), profileId: profile.id, phase: 'CITED_EXPLANATION', status: 'RUNNING', analysis: check.analysis, warnings: check.warnings.map(message => ({ phase: 'DETERMINISTIC_ANALYSIS', code: 'DATA_COVERAGE_GAP', message })) });
      }
      if (result.warnings.length) setProposalNotice(result.warnings.join(' '));
      return true;
    } catch { setProposalNotice('受限工具编排不可用，已回退到原有人工确认流程。'); return false; }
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
      history.select(); setDemoBatchId(batchId); setAlerts([]); setInput(''); navigate('chat');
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
      recordProposalRefs([batch.batchId]);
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
      const output = await executeProposal(record, batch);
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
      }
      if (record.scope === 'formal' && useAppStore.getState().profileEpoch !== store.profileEpoch) return;
      if (db && destination && output.record.batch.checkRisks) {
        if (record.scope === 'demo' || destination.profile.id === record.ownerId) {
          const { machine } = start('chat', '', destination.profile, destination.after, record.scope === 'demo');
          machine.checkCommittedCabinet(); finish(machine, record.scope === 'demo');
        } else {
          const result = analyzeCabinet(destination.profile.id, destination.after, db, undefined, destination.profile);
          setProposalNotice(current => [current, `已检查「${destination.profile.displayName}」的药箱：${result.report.findings.length} 项发现。切换到该成员可查看详情。`].filter(Boolean).join(' '));
        }
      }
      if (db) {
        const changes = output.members.flatMap(({ profile, before, after }) => {
          if (JSON.stringify(before) === JSON.stringify(after)) return [];
          const findings = riskChanges(analyzeCabinet(profile.id, before, db, undefined, profile), analyzeCabinet(profile.id, after, db, undefined, profile));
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
  const messages: ChatMessageRecord[] = demoMode ? (demoPrompt ? [{ profileId: demoProfile.id, role: 'user', content: demoPrompt, createdAt: '' }] : []) : history.messages;
  const doseIds = new Set(audit?.report.dailyDoses.filter(dose => dose.status === 'ABOVE_LIMIT').map(dose => 'dose-' + dose.ingredient));
  // A daily limit is also emitted as a finding; count that same finding only once.
  const highRiskCount = new Set([...doseIds, ...(audit?.report.findings.filter(finding => finding.assessment.level === 'HIGH').map(finding => finding.id) ?? [])]).size;
  const summary = (!demoMode && store.loading) ? '正在读取当前药箱' : (!demoMode && store.storageError) ? '当前药箱读取失败'
    : !cabinet.length ? '当前无在服药品' : '当前药箱 ' + cabinet.length + ' 种药 · ' + (highRiskCount ? '检出 ' + highRiskCount + ' 项高危风险'
    : audit ? '未检出高危项，不等同于安全' : '尚未完成本地体检');
  function renderProposal(record: ProposalRecord) {
    const openCabinet = <button type="button" className="button button-secondary" onClick={() => { const member = record.receipt?.memberIds.find(id => id === store.activeProfileId) ?? record.receipt?.memberIds[0]; if (!demoMode && member) void store.selectProfile(member); navigate('audit'); }}>去药箱查看</button>;
    return <ActionProposalCard key={record.batch.batchId} batch={record.batch} status={record.status} ownerLabel={record.scope === 'demo' ? '仅写入演示空间' : active && record.ownerId === active.id ? active.displayName : record.ownerId ? '提议时选定的成员' : '未选择成员'} detail={record.status === 'executed' && record.batch.actions.some(action => action.selected && ['add_cabinet_item', 'update_cabinet_item', 'remove_cabinet_item'].includes(action.type)) ? '已写入本地药箱' : undefined} targetItems={record.scope === 'demo' ? (profile?.id === demoProposalProfile.id && sampleItems.length ? sampleItems : demoProposalCabinet) : record.ownerId === active?.id ? cabinet : undefined} footerAction={record.status === 'executed' ? openCabinet : undefined} onConfirm={batch => applyProposal(record, batch)} onCancel={() => dismissProposal(record)} onDownload={record.schedules?.length ? () => {
      try { downloadSchedule(record.schedules!, record.batch.batchId, record.receipt?.executedAt); setProposalNotice('已发起日历下载。'); }
      catch { setProposalNotice('未能下载日历。'); }
    } : undefined} />;
  }
  const proposalFeedback = <>
    {proposalError && <p className="warning-card" role="alert">{proposalError}</p>}
    {proposalNotice && <p className="muted" role="status">{proposalNotice}</p>}
    {alerts.filter(alert => alert.member === profile?.id).map((alert, index) => <section key={index} className="warning-card" aria-label="药箱新增或加重的风险"><strong>药箱新增或加重的风险</strong>{alert.findings.map(finding => <p key={finding.id}><RiskBadge level={finding.assessment.level} /> {finding.subject}：{finding.assessment.reason}</p>)}</section>)}
  </>;
  const shortcuts = <div className="pc-chat-shortcuts" aria-label="免 Key 演示与操作示例">
    {demoScenarios.map(scenario => <button className="hint-chip" key={scenario.id} type="button" disabled={busy || proposalBusy || (!db && !scenario.guardrailInput)} onClick={() => selectDemo(scenario)}>{scenario.title}</button>)}
    {actionExamples.map(example => <button type="button" key={example.id} className="hint-chip" disabled={busy || proposalBusy} onClick={() => void propose(example.text, example)}>{example.label.replace(/^演示：/, '')}</button>)}
  </div>;
  const canUseImage = !demoMode && Boolean(model?.hasVision);
  const visionHint = demoMode ? undefined : model?.visionDisabledReason;
  const chat = <SafetyChat input={input} setInput={setInput} onSend={() => {
    const text = input.trim();
    if (!text || proposalLock.current) return;
    setInput(''); setError(''); setProposalError(''); setProposalNotice('');
    void (async () => { if (await orchestrate(text)) return; if (isManagementIntent(text)) await propose(text); else begin('chat', text); })();
  }} onImage={blob => void image('chat', blob)} state={state} messages={messages} demo={demoMode} busy={busy || proposalBusy}
    proposals={(demoMode ? legacyCards.filter(record => demoBatchId === undefined || record.batch.batchId === demoBatchId) : linkedCards).map(record => ({ id: record.batch.batchId, createdAt: record.createdAt, card: renderProposal(record) }))}
    feedback={proposalFeedback} shortcuts={shortcuts} canUseImage={canUseImage} visionHint={visionHint} onOpenSettings={() => setOverlay('settings')}
    heading={demoMode ? (sample?.title ?? '免 Key 演示') : '今天想核对什么？'}
    summary={<button type="button" className="pc-cabinet-summary" data-high-risk={highRiskCount ? 'true' : undefined} onClick={() => navigate('audit')}><span>{summary}</span><span className="pc-cabinet-summary-go">查看药箱体检<ArrowRight size={16} strokeWidth={1.5} aria-hidden="true" /></span></button>}
    hasSession={Boolean(history.session)} onClarify={clarify} onExplain={!demoMode && model?.hasReasoning ? () => void explain() : undefined} />;
  return <div className="app-shell pc-app">
    <WorkspaceNavigation view={view} onNavigate={navigate} onNewChat={newChat} member={demoMode ? <span className="pill">演示成员 · 与正式药箱隔离</span> : <MemberSwitcher disabled={proposalBusy} />} memberName={demoMode ? '演示成员' : active?.displayName ?? '未选择成员'}
      sessions={history.sessions} activeSessionId={history.session?.id ?? null} onSelectSession={openSession} onRenameSession={history.rename}
      onDeleteSession={id => { if (history.session?.id === id) newChat(); void history.remove(id); }} demo={demoMode} onToggleDemo={toggleDemo}
      onSettings={() => setOverlay('settings')} highRiskCount={highRiskCount} disabled={proposalBusy} />
    <div className="pc-stage">
    <main className="pc-main" data-view={view}>
      {view !== 'chat' && <div className="intro-row"><div><h1>{viewTitles[view]}</h1>{sample && demoMode && <p className="lede">{sample.title} · 样例不是用药建议。</p>}</div></div>}
      {(error || history.error) && <p className="warning-card" role="alert">{error || history.error}</p>}
      {view === 'audit' && <div className="stack">
        <div className="pc-actions"><button type="button" className="button button-primary" disabled={!db || !profile} onClick={() => begin('cabinet')}>新增药品</button>{!demoMode && model?.hasVision && <label className="button button-secondary file-button">上传药盒<input type="file" accept="image/*" disabled={busy || !profile} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void image('cabinet', file); }} /></label>}<button type="button" className="button button-secondary" disabled={!profile} onClick={() => setOverlay('handoff')}>导出就医一页纸</button></div>
        {!demoMode && !model?.hasVision && visionHint && <p className="muted">{visionHint} <button type="button" className="button button-ghost" onClick={() => setOverlay('settings')}>前往模型设置</button></p>}
        {!profile && <p className="muted">请先在「成员档案管理」中建档，或回到新对话体验免 Key 演示。</p>}
        {db && <CabinetAudit analysis={audit} onAdd={() => begin('cabinet')} onDiscuss={discuss} />}
        <section className="audit-section"><h2>在服药箱</h2>{cabinet.length ? <ul className="pc-meds">{cabinet.map(item => <li key={item.id}><div><strong>{item.productName ?? item.chineseGenericName ?? '未命名药品'}</strong><p>{item.ingredients.map(row => `${row.inn ?? row.labelName ?? '未确认成分'}${row.dosePerIntake ? ` ${row.dosePerIntake.amount} ${row.dosePerIntake.unit}` : ''}`).join('、') || '成分待核对'} · {item.frequency.kind === 'DAILY' ? `每日 ${item.frequency.dosesPerDay} 次` : '频次待核对'}</p></div><div className="pc-actions"><button type="button" className="button button-secondary" disabled={!db} onClick={() => begin('cabinet', '', item)}>编辑</button><button type="button" className="button button-ghost" onClick={() => void remove(item)}>删除</button></div></li>)}</ul> : <p className="muted">还没有药品条目。</p>}</section>
        <details className="pc-details"><summary>错峰服药时间轴</summary><SpacingSchedule analysis={audit} /></details>
      </div>}
      {view === 'quick-check' && <QuickCheck key={profile?.id ?? 'none'} canCheck={Boolean(db && profile && !busy)} canUseImage={!demoMode && Boolean(model?.hasVision)} visionHint={visionHint} onOpenSettings={() => setOverlay('settings')} onStart={name => begin('quick', name)} onImage={blob => void image('quick', blob)} result={result?.result ?? null} candidateId={result?.item.id} onInvalidate={() => setCandidate(undefined)} onAdd={() => void addCandidate()} onDiscuss={text => discuss(text, result?.item)} />}
      {view === 'profiles' && <ProfilesWorkspace demo={demoMode} onExitDemo={() => { toggleDemo(); navigate('profiles'); }} disabled={proposalBusy} />}
      {view === 'chat' && chat}
      {view === 'chat' && !demoMode && legacyCards.length > 0 && <details className="pc-details"><summary>旧版操作卡（{legacyCards.length}）</summary><div className="stack">{legacyCards.map(renderProposal)}</div></details>}
    </main>
    <footer className="footer"><span>本工具不能替代医生、药师或急救服务。</span><span>DDInter 2.0 · 中南大学湘雅药学院 · <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank" rel="noreferrer">CC BY-NC-SA 4.0</a>（非商用）</span></footer>
    </div>
    {overlay === 'settings' && <Modal title="模型与 MCP 设置" onClose={() => setOverlay(null)}><Settings onSaved={setSettings} /></Modal>}
    {overlay === 'handoff' && profile && <Modal title="就医一页纸" description="复诊时可出示本页。导出的文件含健康信息，请妥善保存。" onClose={() => setOverlay(null)}><HandoffCard profile={profile} cabinet={cabinet} analysis={audit} /></Modal>}
    {editor && <Modal title="人工确认药品" description="按药盒或说明书核对成分、单次剂量和频次。未确认前不执行冲突计算。" onClose={() => { setEditor(undefined); setState(null); }}><MedicationEditor key={editor.id} draft={editor.draft} onConfirm={commit} label={editor.entry === 'cabinet' ? '确认并保存' : '确认并检查'} /></Modal>}
  </div>;
}
