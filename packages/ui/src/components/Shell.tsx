import { useEffect, useMemo, useRef, useState } from 'react';
import { analyzeCabinet, createConfirmationCard, generateIcsSchedule, inspectPreGuardrail, isManagementIntent, wantsRiskCheck, MedicationSafetyMachine, type DatabaseReader } from '@pillclear/core/browser';
import { ActionProposalBatchSchema, CabinetItemSchema, ConfirmedMedicationSchema, type ActionProposalBatch, type CabinetItem, type CalendarSchedule, type ConfirmedMedication, type ExtractionDraft, type FamilyProfile, type FsmState } from '@pillclear/shared';
import { compressMedicationImage } from '../adapters/browser';
import { demoScenarios, asConfirmed, type DemoScenario } from '../demo/scenarios';
import { createBrowserModel, readModelSettings, type ModelSettings } from '../model';
import { useAppStore, type UiAnalysis } from '../state/useAppStore';
import { demoProposalDb, type ChatMessageRecord } from '../storage/db';
import { actionExamples, buildActionExample, demoProposalCabinet, demoProposalProfile, type ActionExample } from '../demo/action-examples';
import { cancelProposal, executeProposal, listProposals, saveProposal, type ProposalRecord } from '../storage/action-proposals';
import { ActionProposalCard } from './ActionProposalCard';
import { RiskBadge } from './RiskBadge';
import { MemberSwitcher } from './MemberSwitcher';
import { CabinetAudit } from './CabinetAudit';
import { QuickCheck } from './QuickCheck';
import { SafetyChat } from './SafetyChat';
import { SpacingSchedule } from './SpacingSchedule';
import { HandoffCard } from './HandoffCard';
import { Settings } from './Settings';
import { Modal } from './Modal';
import { MedicationEditor } from './MedicationEditor';

const views = [{ id: 'audit', name: '药箱与体检' }, { id: 'quick-check', name: '买前查一查' }, { id: 'chat', name: '安全问答' }] as const;
type View = typeof views[number]['id'];
type Entry = 'cabinet' | 'quick' | 'chat';
type Editor = { id: string; draft: ExtractionDraft; member: string; machine: MedicationSafetyMachine; entry: Entry; editing?: CabinetItem; demo: boolean; resume?: boolean };
type Candidate = { item: CabinetItem; result: UiAnalysis; cabinet: readonly CabinetItem[] };
const emptyDraft = (productName: string | null = null): ExtractionDraft => ({ productName, chineseGenericName: null, category: 'UNKNOWN', ingredients: [], frequency: { kind: 'UNKNOWN' }, contraindicationExcerpts: [] });
const draftOf = ({ confirmation: _confirmation, usageNote: _usageNote, ...draft }: ConfirmedMedication): ExtractionDraft => draft;
function downloadSchedule(schedules: readonly CalendarSchedule[], batchId: string, executedAt?: string) {
  const url = URL.createObjectURL(new Blob([generateIcsSchedule(schedules, batchId, executedAt ? new Date(executedAt) : undefined)], { type: 'text/calendar;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = 'pillclear-schedule.ics';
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
  const [view, setView] = useState<View>(() => { try { return sessionStorage.getItem('pillclear-action-demo') ? 'chat' : 'audit'; } catch { return 'audit'; } });
  const [drawer, setDrawer] = useState(false);
  const [overlay, setOverlay] = useState<'settings' | 'handoff' | null>(null);
  const [settings, setSettings] = useState<ModelSettings>();
  const [initialDemo] = useState(() => { try { return sessionStorage.getItem('pillclear-action-demo'); } catch { return null; } });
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
  const run = useRef<MedicationSafetyMachine | null>(null);
  const followup = useRef<CabinetItem | null>(null);
  const token = useRef(0);
  const model = useMemo(() => settings ? createBrowserModel(settings) : null, [settings]);
  const active = store.profiles.find(profile => profile.id === store.activeProfileId);
  const profile = demoMode ? proposalDemo ?? demoProfile : active;
  const proposalScope = demoMode ? 'demo' : 'formal';
  const proposalOwner = demoMode ? demoProposalProfile.id : store.activeProfileId;
  const continuation = useRef<{ member: string; cabinet: CabinetItem[] } | null>(null);
  const cabinet = demoMode ? sampleItems : store.cabinet;
  const formalAudit = useMemo(() => {
    if (!db || !active || !store.cabinet.length || store.cabinet.some(item => item.profileId !== active.id)) return null;
    return analyzeCabinet(active.id, store.cabinet, db, undefined, active);
  }, [active, store.cabinet, db]);
  const sampleReport = useMemo(() => demoMode && demoAudit && db && sampleItems.length ? analyzeCabinet(demoProfile.id, sampleItems, db, undefined, demoProfile) : null, [demoMode, demoAudit, db, sampleItems]);
  const audit = demoMode ? sampleReport : formalAudit;
  const result = candidate && candidate.item.profileId === profile?.id && candidate.cabinet === cabinet ? candidate : undefined;

  useEffect(() => {
    void useAppStore.getState().load().catch(() => setError('无法读取本地家庭档案。'));
    void readModelSettings().then(setSettings).catch(() => setError('无法读取本地模型设置。'));
  }, []);
  function invalidate() {
    token.current += 1; run.current = null; followup.current = null;
    setEditor(undefined); setCandidate(undefined); setState(null); setBusy(false); setError(''); setInput(''); setDrawer(false);
  }
  useEffect(() => {
    if (!demoMode) { invalidate(); setOverlay(null); }
  }, [store.profileEpoch]);
  useEffect(() => {
    if (!drawer) return;
    const query = window.matchMedia('(max-width: 720px)');
    const update = () => { if (query.matches) { setDrawer(false); setView('chat'); } };
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [drawer]);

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
  useEffect(() => {
    const next = continuation.current;
    if (demoMode || store.loading || !db || !next || next.member !== active?.id || store.storageError) return;
    continuation.current = null;
    const { machine } = start('chat', '', active, next.cabinet, false);
    machine.checkCommittedCabinet(); finish(machine, false);
  }, [store.loading, active?.id, store.profileEpoch, db, demoMode]);

  function rememberDemo(id: string | null) {
    try { if (id) sessionStorage.setItem('pillclear-action-demo', id); else sessionStorage.removeItem('pillclear-action-demo'); } catch { /* Persistence of proposals is independent of the view preference. */ }
  }
  function navigate(next: View) { setDrawer(false); setView(next); window.scrollTo(0, 0); }
  function discuss(text = '', item?: CabinetItem) {
    if (text) { setInput(text); followup.current = item ?? null; }
    if (window.matchMedia('(max-width: 720px)').matches || view === 'chat') navigate('chat');
    else setDrawer(true);
  }
  function toggleDemo() {
    if (proposalLock.current) return;
    rememberDemo(null); setProposalDemo(undefined); continuation.current = null;
    invalidate(); setOverlay(null); setSample(undefined); setSampleItems([]); setDemoAudit(false); setDemoMode(!demoMode); navigate('audit');
  }
  function isCurrent(live: number, member: string, demo: boolean, epoch = store.profileEpoch) {
    const current = useAppStore.getState();
    return live === token.current && (demo || (current.activeProfileId === member && current.profileEpoch === epoch));
  }
  function start(entry: Entry, text: string, member: FamilyProfile, list: readonly CabinetItem[], demo: boolean) {
    const live = ++token.current;
    const machine = new MedicationSafetyMachine({ runId: newId(), profileId: member.id, profile: member, db, cabinet: list, onProgress: update => {
      if (entry === 'chat' && isCurrent(live, member.id, demo)) setState(update);
    } });
    run.current = machine;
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
    if (!profile) { setError('请先从顶栏选择或新建家庭成员。'); return; }
    if (!demoMode && (store.loading || store.storageError)) { setError('请等当前成员记录读取成功后再检查。'); return; }
    const { machine, blocked } = start(entry, text, profile, cabinet.filter(item => item.id !== editing?.id), demoMode);
    if (entry === 'chat' && !demoMode) void store.appendChat({ profileId: profile.id, role: 'user', content: text, createdAt: new Date().toISOString() }).catch(() => setError('对话未保存到本机。'));
    if (blocked) { setEditor(undefined); return; }
    const linked = entry === 'chat' ? followup.current : null;
    if (entry === 'chat') followup.current = null;
    openEditor(entry, machine, profile.id, demoMode, editing ? draftOf(asConfirmed(editing)) : linked?.profileId === profile.id ? draftOf(asConfirmed(linked)) : emptyDraft(entry === 'quick' ? text.trim() || null : null), 'MANUAL', editing);
  }
  async function image(entry: Entry, blob: Blob) {
    setError(''); if (entry === 'quick') setCandidate(undefined);
    if (!profile) { setError('请先从顶栏选择或新建家庭成员。'); return; }
    if (!demoMode && (store.loading || store.storageError)) { setError('请等当前成员记录读取成功再上传图片。'); return; }
    const text = entry === 'chat' ? input : '';
    const { live, machine, blocked } = start(entry, text, profile, cabinet, demoMode);
    if (blocked) return;
    const member = profile.id;
    if (demoMode || !model?.hasVision || !window.confirm('将压缩后的这张图片发送给你配置的识图服务，不发送家庭档案或聊天记录。仅在图片不含个人身份信息时继续。')) {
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
    rememberDemo(null); setProposalDemo(undefined); continuation.current = null;
    invalidate(); setOverlay(null); setDemoMode(true); setSample(scenario); setDemoAudit(false);
    const seeded = scenario.items.slice(0, -1);
    setSampleItems(seeded); setInput(scenario.input);
    const { machine, blocked } = start('chat', scenario.input, demoProfile, seeded, true);
    if (blocked) { navigate('chat'); return; }
    const item = scenario.items.at(-1);
    if (item) { navigate('audit'); openEditor('chat', machine, demoProfile.id, true, draftOf(asConfirmed(item))); }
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
    } else if (!model?.hasReasoning) {
      const final = machine.complete();
      if (final.status === 'COMPLETE') void store.appendChat({ profileId: final.profileId, role: 'assistant', content: `本地检查：${final.analysis.report.findings.map(finding => `${finding.subject}：${finding.assessment.reason}`).join('；') || '没有可核对的发现。'}`, createdAt: new Date().toISOString() }).catch(() => setError('本地检查已完成，但对话未能保存。'));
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
    const machine = run.current;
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
    const machine = run.current;
    if (!machine || !model || machine.current.phase !== 'CITED_EXPLANATION' || busy) return;
    if (!window.confirm('只向你配置的模型服务发送本轮必要的风险结构和可用公开证据，不发送成员档案、药箱或对话原文。继续？')) return;
    const live = token.current;
    const member = machine.current.profileId;
    setBusy(true);
    try {
      const explanation = await model.explain(machine.current.analysis);
      if (!isCurrent(live, member, false)) return;
      const state = machine.complete(explanation);
      if (state.status === 'COMPLETE' && state.claims.length) await store.appendChat({ profileId: state.profileId, role: 'assistant', content: state.claims.map(claim => claim.text).join('\n'), createdAt: new Date().toISOString() });
    } catch {
      if (live === token.current && machine.current.phase === 'CITED_EXPLANATION') {
        machine.warn({ phase: 'CITED_EXPLANATION', code: 'EXTERNAL_API_FAILED', message: '模型解释未完成，以下仍为本地检查结果。' }); machine.complete();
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
  async function propose(text: string, example?: ActionExample) {
    if (proposalLock.current) return;
    const demo = Boolean(example) || demoMode;
    const owner = demo ? demoProposalProfile.id : store.activeProfileId;
    const scope = demo ? 'demo' : 'formal';
    const epoch = store.profileEpoch;
    const live = ++token.current;
    const batchId = newId();
    followup.current = null; run.current = null; continuation.current = null;
    const guard = inspectPreGuardrail(batchId, owner ?? 'local-guest', text);
    setState(guard); setProposalError(''); setProposalNotice('');
    if (guard.status === 'BLOCKED') return;
    if (!example && (demo || !model?.hasReasoning)) { setProposalError('未配置可用的主模型；可点击下方的本地演示示例。'); return; }
    if (!example && !window.confirm('仅把本次输入发送给你配置的主模型，可能包含你在这条消息中填写的健康信息。不发送已保存的档案、药箱或聊天历史。继续生成待确认草稿？')) return;
    if (!example && store.loading) { setProposalError('请等成员记录加载完成。'); return; }
    if (example) {
      rememberDemo(demoProposalProfile.id); setDemoMode(true); setSample(undefined); setProposalDemo(demoProposalProfile); setSampleItems([]); setDemoAudit(false);
    }
    proposalLock.current = true; setProposalBusy(true);
    try {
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
      await saveProposal({ batch, ownerId: owner, scope, createdAt: now.toISOString(), status: 'pending', ...(example ? { demoSeed: { profile: demoProposalProfile, cabinet: demoProposalCabinet } } : {}) });
      const records = await listProposals(owner, scope);
      if (live === token.current && (demo || useAppStore.getState().profileEpoch === epoch)) { setProposals(records); setState(null); }
    } catch (cause) {
      if (live === token.current) setProposalError(cause instanceof Error ? cause.message : '未能准备操作卡，未修改药箱。');
    } finally { proposalLock.current = false; setProposalBusy(false); }
  }
  async function applyProposal(record: ProposalRecord, batch: ActionProposalBatch) {
    if (proposalLock.current || record.scope !== proposalScope || record.ownerId !== proposalOwner) throw new Error('成员或演示模式已切换，请重新打开原卡。');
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
      const destination = output.members.find(({ profile }) => profile.id !== record.ownerId) ?? output.members[0];
      if (output.record.batch.checkRisks) continuation.current = null;
      if (record.scope === 'demo' && destination) {
        rememberDemo(destination.profile.id); setProposalDemo(destination.profile); setSampleItems(destination.after); setDemoAudit(true);
      } else if (record.scope === 'formal') {
        if (output.record.batch.checkRisks && destination && db) continuation.current = { member: destination.profile.id, cabinet: destination.after };
        await store.load(destination?.profile.id);
      }
      if (db) {
        const changes = output.members.flatMap(({ profile, before, after }) => {
          if (JSON.stringify(before) === JSON.stringify(after)) return [];
          const findings = riskChanges(analyzeCabinet(profile.id, before, db, undefined, profile), analyzeCabinet(profile.id, after, db, undefined, profile));
          return findings.length ? [{ member: profile.id, findings }] : [];
        });
        setAlerts(previous => [...previous, ...changes]);
        if (output.record.batch.checkRisks && record.scope === 'demo' && destination) {
          const { machine } = start('chat', '', destination.profile, destination.after, true);
          machine.checkCommittedCabinet(); finish(machine, true);
        }
      } else if (output.members.length) {
        setProposalNotice(current => `${current ? `${current} ` : ''}本地操作已完成，但药库还未就绪，未核对风险变化。`);
        if (output.record.batch.checkRisks && destination && record.scope === 'formal') continuation.current = { member: destination.profile.id, cabinet: destination.after };
      }
    } finally { proposalLock.current = false; setProposalBusy(false); }
  }
  async function dismissProposal(record: ProposalRecord) {
    if (proposalLock.current || record.scope !== proposalScope || record.ownerId !== proposalOwner) throw new Error('请回到生成提议时的成员或演示模式。');
    const cancelled = await cancelProposal(record);
    setProposals(items => items.map(item => item.batch.batchId === cancelled.batch.batchId ? cancelled : item));
  }
  const proposalCards = <>
    {proposalError && <p className="warning-card" role="alert">{proposalError}</p>}
    {proposalNotice && <p className="muted" role="status">{proposalNotice}</p>}
    {proposals.filter(record => record.scope === proposalScope && (record.ownerId === proposalOwner || (proposalOwner !== null && record.receipt?.memberIds.includes(proposalOwner)))).map(record => <ActionProposalCard key={`${record.scope}:${record.batch.batchId}:${record.status}`} batch={record.batch} status={record.status} ownerLabel={record.scope === 'demo' ? '仅写入演示空间' : active && record.ownerId === active.id ? active.displayName : record.ownerId ? '提议时选定的成员' : '未选择成员'} detail={record.status === 'executed' && record.batch.actions.some(action => action.selected && ['add_cabinet_item', 'update_cabinet_item', 'remove_cabinet_item'].includes(action.type)) ? '已写入本地药箱' : undefined} targetItems={record.scope === 'demo' ? (profile?.id === demoProposalProfile.id && sampleItems.length ? sampleItems : demoProposalCabinet) : record.ownerId === active?.id ? cabinet : undefined} onConfirm={batch => applyProposal(record, batch)} onCancel={() => dismissProposal(record)} onDownload={record.schedules?.length ? () => {
      try { downloadSchedule(record.schedules!, record.batch.batchId, record.receipt?.executedAt); setProposalNotice('已发起日历下载。'); }
      catch { setProposalNotice('未能下载日历。'); }
    } : undefined} />)}
    {alerts.filter(alert => alert.member === profile?.id).map((alert, index) => <section key={index} className="warning-card" aria-label="药箱新增或加重的风险"><strong>药箱新增或加重的风险</strong>{alert.findings.map(finding => <p key={finding.id}><RiskBadge level={finding.assessment.level} /> {finding.subject}：{finding.assessment.reason}</p>)}</section>)}
  </>;
  const chat = <SafetyChat input={input} setInput={setInput} onSend={() => { const text = input.trim(); if (text && !proposalLock.current) { setInput(''); if (isManagementIntent(text)) void propose(text); else begin('chat', text); } }} onImage={blob => void image('chat', blob)} state={state} messages={demoMode ? [] : store.chat ?? []} demo={demoMode} busy={busy || proposalBusy} proposals={proposalCards} shortcuts={<div className="chat-hints" aria-label="免 Key 操作示例">{actionExamples.map(example => <button type="button" key={example.id} className="hint-chip" disabled={busy || proposalBusy} onClick={() => { setInput(example.text); void propose(example.text, example); }}>{example.label}</button>)}</div>} canUseImage={!demoMode && Boolean(model?.hasVision)} onClarify={clarify} onExplain={!demoMode && model?.hasReasoning ? () => void explain() : undefined} />;
  return <div className="app-shell pc-app">
    <header className="topbar pc-topbar"><div className="brand"><span className="brand-mark" aria-hidden="true"><img src="/icons/icon-192.png" alt="" /></span><div><strong>PillClear</strong><span>家庭用药安全台</span></div></div>
      {demoMode ? <span className="pill">演示成员 · 不写入正式药箱</span> : <MemberSwitcher />}
      <div className="topbar-actions"><button type="button" className="button button-demo" role="switch" aria-checked={demoMode} onClick={toggleDemo}>免 Key Demo {demoMode ? '已开启' : '未开启'}</button><button type="button" className="button button-ghost" onClick={() => setOverlay('settings')}>模型与 MCP 设置</button></div>
    </header>
    {(!settings?.apiKey || demoMode) && <section className="pc-demo" aria-label="免 Key 演示剧本"><strong>试一个剧本</strong>{demoScenarios.map(scenario => <button className="hint-chip" key={scenario.id} type="button" disabled={!db && !scenario.guardrailInput} onClick={() => selectDemo(scenario)}>{scenario.title}</button>)}</section>}
    <main className="app-main pc-main">
      <nav className="tab-nav pc-nav" aria-label="主要功能">{views.map(item => <button key={item.id} type="button" aria-current={view === item.id ? 'page' : undefined} className={view === item.id ? 'tab-active' : ''} onClick={() => navigate(item.id)}>{item.name}</button>)}</nav>
      <div className="intro-row"><div><p className="kicker">{demoMode ? '当前为演示，非真实用药' : '本地用药安全排查'}</p><h1>{views.find(item => item.id === view)?.name}</h1>{sample && demoMode && <p className="lede">{sample.title} · 样例数量仅用于测试，不是用药建议。</p>}</div>{view !== 'chat' && <button className="button button-secondary pc-drawer-toggle" type="button" onClick={() => discuss()}>打开安全问答</button>}</div>
      {error && <p className="warning-card" role="alert">{error}</p>}
      {view === 'audit' && <div className="stack">
        <div className="pc-actions"><button type="button" className="button button-primary" disabled={!db || !profile} onClick={() => begin('cabinet')}>新增药品</button>{!demoMode && model?.hasVision && <label className="button button-secondary file-button">上传药盒<input type="file" accept="image/*" disabled={busy || !profile} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void image('cabinet', file); }} /></label>}<button type="button" className="button button-secondary" disabled={!profile} onClick={() => setOverlay('handoff')}>导出就医一页纸</button></div>
        {!profile && <p className="muted">新建家庭成员，或从上方选择一个免 Key 剧本。</p>}
        {db && <CabinetAudit analysis={audit} onAdd={() => begin('cabinet')} onDiscuss={discuss} />}
        {demoMode && state?.status === 'COMPLETE' && !drawer && <details className="panel" open><summary>本轮执行进度与演示回放</summary>{chat}</details>}
        <section className="panel"><h2>在服药箱</h2>{cabinet.length ? <ul className="pc-meds">{cabinet.map(item => <li key={item.id}><div><strong>{item.productName ?? item.chineseGenericName ?? '未命名药品'}</strong><p>{item.ingredients.map(row => `${row.inn ?? row.labelName ?? '未确认成分'}${row.dosePerIntake ? ` ${row.dosePerIntake.amount} ${row.dosePerIntake.unit}` : ''}`).join('、') || '成分待核对'} · {item.frequency.kind === 'DAILY' ? `每日 ${item.frequency.dosesPerDay} 次` : '频次待核对'}</p></div><div className="pc-actions"><button type="button" className="button button-secondary" disabled={!db} onClick={() => begin('cabinet', '', item)}>编辑</button><button type="button" className="button button-ghost" onClick={() => void remove(item)}>删除</button></div></li>)}</ul> : <p className="muted">还没有药品条目。</p>}</section>
        <details className="pc-details"><summary>错峰服药时间轴</summary><SpacingSchedule analysis={audit} /></details>
      </div>}
      {view === 'quick-check' && <QuickCheck key={profile?.id ?? 'none'} canCheck={Boolean(db && profile && !busy)} canUseImage={!demoMode && Boolean(model?.hasVision)} onStart={name => begin('quick', name)} onImage={blob => void image('quick', blob)} result={result?.result ?? null} candidateId={result?.item.id} onInvalidate={() => setCandidate(undefined)} onAdd={() => void addCandidate()} onDiscuss={text => discuss(text, result?.item)} />}
      {view === 'chat' && chat}
    </main>
    {drawer && view !== 'chat' && !editor && !overlay && <Modal title="安全问答" drawer onClose={() => setDrawer(false)}>{chat}</Modal>}
    {overlay === 'settings' && <Modal title="模型与 MCP 设置" onClose={() => setOverlay(null)}><Settings onSaved={setSettings} /></Modal>}
    {overlay === 'handoff' && profile && <Modal title="就医一页纸预览" onClose={() => setOverlay(null)}><HandoffCard profile={profile} cabinet={cabinet} analysis={audit} /></Modal>}
    {editor && <Modal title="人工确认药品" description="按药盒或说明书核对成分、单次剂量和频次。未确认前不执行冲突计算。" onClose={() => { setEditor(undefined); setState(null); run.current = null; }}><MedicationEditor key={editor.id} draft={editor.draft} onConfirm={commit} label={editor.entry === 'cabinet' ? '确认并保存' : '确认并检查'} /></Modal>}
    <footer className="footer"><span>本工具不能替代医生、药师或急救服务。</span><span>DDInter 2.0 · 中南大学湘雅药学院 · <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank" rel="noreferrer">CC BY-NC-SA 4.0</a>（非商用）</span></footer>
  </div>;
}
