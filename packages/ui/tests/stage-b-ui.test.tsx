import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  AI_UNVERIFIED_LABEL,
  DEFAULT_SAFETY_PREFERENCES,
  type AnalysisResult,
  type FamilyProfile,
  type ModelEvalManifest,
} from '@takepill/shared';
import { AiSupplementaryPanel } from '../src/components/AiSupplementaryPanel';
import { EmergencyBanner } from '../src/components/EmergencyBanner';
import { validateMedicationFields } from '../src/components/MedicationEditor';
import { ProvenanceBadge } from '../src/components/ProvenanceBadge';
import { Settings } from '../src/components/Settings';
import { CabinetAudit } from '../src/components/CabinetAudit';
import { FamilyCabinet, getCourseStatusOnDate } from '../src/components/FamilyCabinet';
import { HandoffCard } from '../src/components/HandoffCard';
import { MemberSwitcher } from '../src/components/MemberSwitcher';
import { SafetyChat } from '../src/components/SafetyChat';
import { UncertaintyGuidanceCard } from '../src/components/UncertaintyGuidanceCard';
import { WorkspaceNavigation } from '../src/components/WorkspaceNavigation';
import { resolveActiveTrustPolicy } from '../src/preferences';

const now = '2026-12-24T10:00:00Z';
const profile: FamilyProfile = {
  id: 'm1',
  displayName: '妈妈',
  ageGroup: 'OLDER_ADULT',
  sex: 'FEMALE',
  pregnancy: 'NO',
  breastfeeding: 'NO',
  allergies: { status: 'REPORTED', entries: ['青霉素'] },
  liverFunction: 'NORMAL',
  kidneyFunction: 'NORMAL',
  chronicConditions: { status: 'REPORTED', entries: ['高血压'] },
  emergencyContacts: [{ name: '儿子', phone: '13900000000' }],
};

const unknownAnalysis: AnalysisResult = {
  report: {
    profileId: 'm1',
    calculatedAt: now,
    overallRisk: 'UNKNOWN',
    findings: [{
      id: 'provenance-1',
      kind: 'COVERAGE_GAP',
      itemIds: ['item-1'],
      subject: '白加黑',
      assessment: { level: 'UNKNOWN', basis: 'INCOMPLETE_INPUT', reason: '成分来源未核实', evidenceIds: ['E1'] },
    }],
    dailyDoses: [],
  },
  evidence: { items: [{ id: 'E1', title: '来源', excerpt: '未核实', sourceReference: 'test:1', source: 'LOCAL_RULE' }] },
};

describe('阶段 B 新增安全 UI 组件', () => {
  it('EmergencyBanner 在急症拦截时渲染 120 拨号盘、紧急联系人与微信急救交接卡', () => {
    const html = renderToStaticMarkup(
      <EmergencyBanner
        state={{
          runId: 'e1',
          profileId: 'm1',
          phase: 'PRE_GUARDRAIL',
          status: 'BLOCKED',
          risk: 'HIGH',
          reason: 'ACUTE_SYMPTOMS',
          guidance: '请立即联系急救服务。',
          warnings: [],
        }}
        profile={profile}
        cabinet={[]}
      />,
    );
    expect(html).toContain('critical-banner');
    expect(html).toContain('role="alert"');
    expect(html).toContain('安全规则已拦截');
    expect(html).toContain('href="tel:120"');
    expect(html).toContain('拨打 120（仅唤起拨号盘）');
    expect(html).toContain('联系 儿子（13900000000）');
    expect(html).toContain('复制急救交接卡（发微信/给医生）');
    expect(html).toContain('青霉素');
  });

  it('UncertaintyGuidanceCard 为灰灯展示保底动作与 3 句问药师话术，非灰灯不渲染', () => {
    const html = renderToStaticMarkup(<UncertaintyGuidanceCard analysis={unknownAnalysis} />);
    expect(html).toContain('灰灯保底建议与问药师话术');
    expect(html).toContain('最稳妥保底动作');
    expect(html).toContain('白加黑');
    expect(html).toContain('复制这 3 句问药师话术');
    expect(html).not.toContain('risk-safe');
    expect(html).not.toContain('讨论此结果');

    const highOnly: AnalysisResult = {
      report: {
        ...unknownAnalysis.report,
        overallRisk: 'HIGH',
        findings: [{
          id: 'h1',
          kind: 'DRUG_DRUG',
          itemIds: ['a', 'b'],
          subject: '严重组合',
          assessment: { level: 'HIGH', reason: '严重冲突', evidenceIds: ['E1'] },
        }],
      },
      evidence: unknownAnalysis.evidence,
    };
    expect(renderToStaticMarkup(<UncertaintyGuidanceCard analysis={highOnly} />)).toBe('');
  });

  it('AiSupplementaryPanel 强制显示 AI 未核实标签及引擎保底 vs 合并有效风险', () => {
    const html = renderToStaticMarkup(
      <AiSupplementaryPanel
        analysis={{
          ...unknownAnalysis,
          effectiveOverallRisk: 'HIGH',
          aiSupplementaryFindings: [{
            id: 'ai-1',
            level: 'HIGH',
            subject: '额外过敏风险',
            reason: '模型怀疑存在交叉过敏',
            label: AI_UNVERIFIED_LABEL,
            suggestedAction: '请向药师确认过敏史',
          }],
        }}
      />,
    );
    expect(html).toContain(AI_UNVERIFIED_LABEL);
    expect(html).toContain('引擎保底风险');
    expect(html).toContain('合并有效风险');
    expect(html).toContain('额外过敏风险');
    expect(html).toContain('请向药师确认过敏史');
  });

  it('ProvenanceBadge 显示中文来源标签并在缺失时隐藏', () => {
    expect(renderToStaticMarkup(<ProvenanceBadge />)).toBe('');
    expect(renderToStaticMarkup(<ProvenanceBadge provenance="PACKAGE_INSERT_PHOTO" />)).toContain('拍说明书核实');
    expect(renderToStaticMarkup(<ProvenanceBadge provenance="MODEL_MEMORY" />)).toContain('模型记忆（未核实）');
  });

  it('Settings 显示模型安全评测徽章、沟通风格选择并锁死未过评测的记忆绿灯开关', () => {
    const html = renderToStaticMarkup(<Settings />);
    expect(html).toContain('未经本版安全评测');
    expect(html).toContain('安全审核与交互偏好');
    expect(html).toContain('助手沟通风格');
    expect(html).toContain('恢复子（默认暖心搭档）');
    expect(html).toContain('冷静专业模式（无角色口吻）');
    expect(html).toContain('高风险/灰灯/剂量/急症/停换药时启用按需安全审核员');
    expect(html).toContain('允许已通过评测的模型凭记忆输出绿灯');
    expect(html).toContain('已由代码层锁死禁止记忆绿灯');
  });

  it('resolveActiveTrustPolicy 与 MedicationEditor 正确处理溯源、上限与评测锁', () => {
    const verifiedManifest: ModelEvalManifest = {
      manifestVersion: 1,
      suiteVersion: '2026.12-eval.1',
      updatedAt: now,
      models: [{
        providerId: 'openai',
        modelId: 'gpt-verified',
        status: 'VERIFIED',
        evalSuiteVersion: '2026.12-eval.1',
        evaluatedAt: now,
        kRuns: 3,
        worstAtKScore: 1,
        adversarialPassRate: 1,
      }],
    };
    const locked = resolveActiveTrustPolicy(
      { ...DEFAULT_SAFETY_PREFERENCES, allowGreenFromModelMemory: true },
      { providerId: 'openai', model: 'gpt-untested' },
      verifiedManifest,
    );
    expect(locked.allowGreenFromModelMemory).toBe(false);

    const unlocked = resolveActiveTrustPolicy(
      { ...DEFAULT_SAFETY_PREFERENCES, allowGreenFromModelMemory: true },
      { providerId: 'openai', model: 'gpt-verified' },
      verifiedManifest,
    );
    expect(unlocked.allowGreenFromModelMemory).toBe(true);

    const validWithMeta = validateMedicationFields({
      productName: '布洛芬片',
      chineseGenericName: '',
      category: 'MEDICATION',
      frequency: 'DAILY',
      dailyFrequency: '2',
      maxFrequency: '',
      contraindicationExcerpts: [],
      ingredients: [{
        id: 1,
        labelName: '布洛芬',
        inn: 'ibuprofen',
        rxcui: '',
        amount: '400',
        unit: 'mg',
        provenance: 'PACKAGE_INSERT_PHOTO',
        labelMaxAmount: '1200',
        labelMaxUnit: 'mg',
      }],
    });
    expect('draft' in validWithMeta).toBe(true);
    if ('draft' in validWithMeta) {
      expect(validWithMeta.draft.ingredients[0]?.provenance).toBe('PACKAGE_INSERT_PHOTO');
      expect(validWithMeta.draft.ingredients[0]?.labelMaxDailyDose?.dose).toEqual({ amount: 1200, unit: 'mg' });
    }
  });

  it('WorkspaceNavigation 在 companion 与 clinical 模式下渲染人设快捷切换开关', () => {
    const baseProps = {
      view: 'chat' as const,
      onNavigate: () => undefined,
      onNewChat: () => undefined,
      member: <span>成员</span>,
      memberName: '爸爸',
      sessions: [],
      activeSessionId: null,
      onSelectSession: () => undefined,
      onRenameSession: () => undefined,
      onDeleteSession: () => undefined,
      demo: false,
      onToggleDemo: () => undefined,
      onTogglePersona: () => undefined,
      onSettings: () => undefined,
      highRiskCount: 0,
    };
    const companionHtml = renderToStaticMarkup(<WorkspaceNavigation {...baseProps} personaMode="companion" />);
    expect(companionHtml).toContain('aria-label="冷静专业模式"');
    expect(companionHtml).toContain('aria-checked="false"');
    expect(companionHtml).toContain('恢复子模式');

    const clinicalHtml = renderToStaticMarkup(<WorkspaceNavigation {...baseProps} personaMode="clinical" />);
    expect(clinicalHtml).toContain('aria-label="冷静专业模式"');
    expect(clinicalHtml).toContain('aria-checked="true"');
    expect(clinicalHtml).toContain('冷静专业模式');
  });

  it('MemberSwitcher 使用自定义下拉按钮而非原生 select，CabinetAudit 隐藏空配对区块并支持 cabinetSlot', () => {
    const switcherHtml = renderToStaticMarkup(<MemberSwitcher />);
    expect(switcherHtml).toContain('aria-haspopup="listbox"');
    expect(switcherHtml).toContain('当前成员');
    expect(switcherHtml).not.toContain('<select');

    const auditHtml = renderToStaticMarkup(
      <CabinetAudit
        analysis={{ ...unknownAnalysis, warnings: ['食物关系暂未覆盖'] }}
        onAdd={() => undefined}
        cabinetSlot={<div data-slot="cabinet">我的药箱列表</div>}
      />,
    );
    expect(auditHtml).toContain('我的药箱列表');
    expect(auditHtml).not.toContain('本次报告没有两两组合结果');
    expect(auditHtml).not.toContain('同成分每日累计');
    expect(auditHtml).toContain('检查范围与补充提示（1 条）');
    expect(auditHtml).toContain('灰灯保底建议与问药师话术（3 句）');
    expect(auditHtml).toContain('pc-details audit-secondary-details');
    expect(auditHtml.indexOf('我的药箱列表')).toBeLessThan(auditHtml.indexOf('覆盖缺口与其他发现'));
  });

  it('WorkspaceNavigation 精简为 3 个一级入口且不再包含买前查一查', () => {
    const html = renderToStaticMarkup(
      <WorkspaceNavigation
        view="chat"
        onNavigate={() => undefined}
        onNewChat={() => undefined}
        member={<span>成员</span>}
        memberName="本人"
        sessions={[]}
        activeSessionId={null}
        onSelectSession={() => undefined}
        onRenameSession={() => undefined}
        onDeleteSession={() => undefined}
        demo={false}
        onToggleDemo={() => undefined}
        onSettings={() => undefined}
        highRiskCount={0}
      />,
    );
    expect(html).toContain('安全问答');
    expect(html).toContain('家庭药箱');
    expect(html).not.toContain('家庭药箱与体检');
    expect(html).toContain('成员档案管理');
    expect(html).not.toContain('买前查一查');
  });

  it('Settings 默认折叠独立视觉模型并提示主模型自动识图', () => {
    const html = renderToStaticMarkup(<Settings />);
    expect(html).toContain('settings-vision-advanced');
    expect(html).toContain('进阶：识图测试与独立视觉模型（默认使用主模型）');
    expect(html).toContain('填写主模型后自动启用');
  });

  it('SafetyChat 支持主动就医一页纸建议卡、去重及一键加入药箱按钮', () => {
    const autoHighHtml = renderToStaticMarkup(
      <SafetyChat
        input=""
        setInput={() => undefined}
        onSend={() => undefined}
        onImage={() => undefined}
        state={{
          runId: 'run-high',
          profileId: 'm1',
          phase: 'POST_VALIDATION',
          status: 'COMPLETE',
          analysis: {
            report: {
              ...unknownAnalysis.report,
              overallRisk: 'HIGH',
              findings: [{
                id: 'f-high',
                kind: 'DRUG_DRUG',
                itemIds: ['a', 'b'],
                subject: '高危组合',
                assessment: { level: 'HIGH', reason: '严重冲突', evidenceIds: ['E1'] },
              }],
            },
            evidence: unknownAnalysis.evidence,
          },
          claims: [],
          disclaimers: [],
          warnings: [],
        }}
        messages={[]}
        demo={false}
        busy={false}
        canUseImage={false}
        onClarify={() => undefined}
        onOpenHandoff={() => undefined}
        canAddCandidate
        onAddCandidate={() => undefined}
        proposals={[]}
        heading="安全问答"
        summary=""
        hasSession
      />,
    );
    expect(autoHighHtml).toContain('需要整理一份「就医一页纸」吗？');
    expect(autoHighHtml).toContain('预览并导出就医一页纸');
    expect(autoHighHtml).toContain('已买/在用，加入当前药箱');

    const explicitDedupHtml = renderToStaticMarkup(
      <SafetyChat
        input=""
        setInput={() => undefined}
        onSend={() => undefined}
        onImage={() => undefined}
        state={null}
        messages={[{
          profileId: 'm1',
          role: 'assistant',
          content: '建议带一页纸复诊',
          createdAt: now,
          orchestration: [
            { type: 'deterministic_result', status: 'COMPLETE', analysis: unknownAnalysis },
            { type: 'handoff_suggestion', reason: 'AI 主动推荐', mode: 'clinic', suggestedQuestions: ['需要错开吃吗？'] },
          ],
        }]}
        demo={false}
        busy={false}
        canUseImage={false}
        onClarify={() => undefined}
        onOpenHandoff={() => undefined}
        proposals={[]}
        heading="安全问答"
        summary=""
        hasSession
      />,
    );
    expect(explicitDedupHtml.match(/需要整理一份「就医一页纸」吗？/g)).toHaveLength(1);
    expect(explicitDedupHtml).toContain('AI 主动推荐');
    expect(explicitDedupHtml).toContain('需要错开吃吗？');
  });

  it('HandoffCard 支持门诊复诊单与急诊速览卡双模式及对话问题展示', () => {
    const clinicHtml = renderToStaticMarkup(
      <HandoffCard
        profile={profile}
        cabinet={[]}
        analysis={{ ...unknownAnalysis, warnings: [] }}
        suggestedQuestions={['这个药需要和降压药错开吗？']}
      />,
    );
    expect(clinicHtml).toContain('role="tablist"');
    expect(clinicHtml).toContain('门诊复诊单');
    expect(clinicHtml).toContain('急诊速览卡');
    expect(clinicHtml).toContain('本次就诊目的与拟向医生确认的问题');
    expect(clinicHtml).toContain('这个药需要和降压药错开吗？');

    const emergencyHtml = renderToStaticMarkup(
      <HandoffCard
        profile={profile}
        cabinet={[]}
        analysis={null}
        initialMode="emergency"
      />,
    );
    expect(emergencyHtml).toContain('拨打 120（仅唤起拨号盘）');
    expect(emergencyHtml).toContain('复制急诊速览文本');
    expect(emergencyHtml).toContain('青霉素');
    expect(emergencyHtml).toContain('13900000000');
  });

  it('FamilyCabinet 按日期疗程排日程、中文优先、收起核对依据且高亮高危冲突', () => {
    const courseItem = {
      id: 'med-course',
      profileId: 'm1',
      productName: '阿莫西林胶囊',
      chineseGenericName: '阿莫西林',
      category: 'MEDICATION' as const,
      frequency: { kind: 'DAILY' as const, dosesPerDay: 2 },
      contraindicationExcerpts: [],
      ingredients: [{ labelName: '阿莫西林', inn: 'amoxicillin', rxcui: null, dosePerIntake: { amount: 250, unit: 'mg' as const } }],
      confirmation: { cardId: 'c1', confirmedBy: 'USER' as const, confirmedAt: now },
      status: 'ACTIVE' as const,
      regimen: {
        intakeAmountLabel: '半粒',
        mealTiming: 'AFTER_MEAL' as const,
        timesOfDay: ['08:00', '20:00'],
        startDate: '2026-12-24',
        courseDays: 7,
      },
    };
    expect(getCourseStatusOnDate(courseItem, '2026-12-23')).toMatchObject({ active: false, phase: 'UPCOMING', startsInDays: 1 });
    expect(getCourseStatusOnDate(courseItem, '2026-12-25')).toMatchObject({ active: true, phase: 'ACTIVE_COURSE', dayIndex: 2, totalDays: 7, remainingDays: 5 });
    expect(getCourseStatusOnDate(courseItem, '2026-12-31')).toMatchObject({ active: false, phase: 'COMPLETED', totalDays: 7 });
    expect(getCourseStatusOnDate({ ...courseItem, status: 'STOPPED' }, '2026-12-25')).toMatchObject({ active: false, phase: 'STOPPED' });

    const highAnalysis: AnalysisResult = {
      report: {
        profileId: 'm1',
        calculatedAt: now,
        overallRisk: 'HIGH',
        versions: { ruleVersion: '2026.12-test', databaseVersion: 'db-v2-hiddenhash' },
        findings: [{
          id: 'h-pair',
          kind: 'DRUG_DRUG',
          itemIds: ['med-course', 'other'],
          subject: '阿莫西林 + 华法林',
          assessment: { level: 'HIGH', reason: '可能增加出血风险', evidenceIds: ['E1'] },
        }],
        dailyDoses: [],
      },
      evidence: { items: [{ id: 'E1', title: '测试证据', excerpt: '证据原文', sourceReference: 'test:1', source: 'LOCAL_RULE' }] },
    };

    const html = renderToStaticMarkup(
      <FamilyCabinet
        cabinet={[courseItem]}
        analysis={{ ...highAnalysis, warnings: [] }}
        today="2026-12-25"
        canUseImage={false}
        hasProfile
        onAddManual={() => undefined}
        onUploadImage={() => undefined}
        onAskAiToAdd={() => undefined}
        onEdit={() => undefined}
        onToggleStatus={() => undefined}
        onRemove={() => undefined}
        onDiscuss={() => undefined}
      />,
    );
    expect(html).toContain('发现需要优先核对的冲突');
    expect(html).toContain('阿莫西林 + 华法林');
    expect(html).toContain('早上');
    expect(html).toContain('晚上');
    expect(html).toContain('08:00');
    expect(html).toContain('20:00');
    expect(html).toContain('饭后');
    expect(html).toContain('每次半粒');
    expect(html).toContain('疗程第 2 天 · 共 7 天 · 吃到 12月30日');
    expect(html).not.toContain('第 2/7 天');
    expect(html).toContain('aria-label="上一周"');
    expect(html).toContain('aria-label="下一周"');
    expect(html).toContain('阿莫西林 250mg');
    expect(html).not.toContain('amoxicillin');
    expect(html).not.toContain('日剂量组');
    expect(html).toContain('查看核对依据与数据来源');
    expect(html).not.toContain('给医生/药师看');
    // Verify the database version hash only appears inside the collapsed evidence drawer
    const drawerStart = html.indexOf('查看核对依据与数据来源');
    expect(html.indexOf('db-v2-hiddenhash')).toBeGreaterThan(drawerStart);

    const secondBox = {
      ...courseItem,
      id: 'med-second',
      productName: '感冒灵颗粒',
      ingredients: [{ labelName: '对乙酰氨基酚', inn: 'acetaminophen', rxcui: null, dosePerIntake: { amount: 200, unit: 'mg' as const } }],
    };
    const unknownBoxHtml = renderToStaticMarkup(
      <FamilyCabinet
        cabinet={[courseItem, secondBox]}
        analysis={{
          report: {
            profileId: 'm1',
            calculatedAt: now,
            overallRisk: 'UNKNOWN',
            findings: [
              { id: 'u1', kind: 'COVERAGE_GAP', itemIds: ['med-course'], subject: '药1', assessment: { level: 'UNKNOWN', basis: 'INCOMPLETE_INPUT', reason: '未核实', evidenceIds: [] } },
              { id: 'u2', kind: 'COVERAGE_GAP', itemIds: ['med-second'], subject: '药2', assessment: { level: 'UNKNOWN', basis: 'INCOMPLETE_INPUT', reason: '未核实', evidenceIds: [] } },
              { id: 'u3', kind: 'DRUG_DRUG', itemIds: ['med-course', 'med-second'], subject: '组合', assessment: { level: 'UNKNOWN', basis: 'INSUFFICIENT_EVIDENCE', reason: '资料不足', evidenceIds: [] } },
            ],
            dailyDoses: [
              { ingredient: 'amoxicillin', status: 'UNKNOWN', total: null, limit: null, reason: '未知', contributions: [{ itemId: 'med-course', dailyDose: { amount: 500, unit: 'mg' } }], evidenceIds: [] },
              { ingredient: 'acetaminophen', status: 'UNKNOWN', total: null, limit: null, reason: '未知', contributions: [{ itemId: 'med-second', dailyDose: { amount: 400, unit: 'mg' } }], evidenceIds: [] },
            ],
          },
          evidence: { items: [] },
          warnings: [],
        }}
        today="2026-12-25"
        canUseImage={false}
        hasProfile
        onAddManual={() => undefined}
        onUploadImage={() => undefined}
        onAskAiToAdd={() => undefined}
        onEdit={() => undefined}
        onToggleStatus={() => undefined}
        onRemove={() => undefined}
        onDiscuss={() => undefined}
      />,
    );
    expect(unknownBoxHtml).toContain('当前药箱有 2 盒药未拍说明书或信息不全，暂时没法确认完全安全。');
    expect(unknownBoxHtml).not.toContain('5 项');
    expect(unknownBoxHtml).toContain('未拍说明书');

    const fourteenDayHtml = renderToStaticMarkup(
      <FamilyCabinet
        cabinet={[{
          ...courseItem,
          regimen: { ...courseItem.regimen, startDate: '2026-12-24', courseDays: 14 },
        }]}
        analysis={null}
        today="2026-12-25"
        canUseImage={false}
        hasProfile
        onAddManual={() => undefined}
        onUploadImage={() => undefined}
        onAskAiToAdd={() => undefined}
        onEdit={() => undefined}
        onToggleStatus={() => undefined}
        onRemove={() => undefined}
        onDiscuss={() => undefined}
      />,
    );
    expect(fourteenDayHtml).toContain('疗程第 2 天 · 共 14 天 · 吃到 1月6日');
  });

  it('HandoffCard 去噪隐藏阴性/未填字段，仅展示阳性预警、实际吃法与近期停用', () => {
    const cleanMaleProfile: FamilyProfile = {
      id: 'm-clean',
      displayName: '爸爸',
      ageGroup: 'ADULT',
      sex: 'MALE',
      pregnancy: 'NOT_APPLICABLE',
      breastfeeding: 'NOT_APPLICABLE',
      allergies: { status: 'NONE_REPORTED' },
      liverFunction: 'NORMAL',
      kidneyFunction: 'NORMAL',
      chronicConditions: { status: 'UNKNOWN' },
    };
    const activeMed = {
      id: 'med-1',
      profileId: 'm-clean',
      productName: '阿莫西林胶囊',
      chineseGenericName: '阿莫西林',
      category: 'MEDICATION' as const,
      route: '口服',
      frequency: { kind: 'DAILY' as const, dosesPerDay: 2 },
      contraindicationExcerpts: [],
      ingredients: [{ labelName: '阿莫西林', inn: 'amoxicillin', rxcui: null, dosePerIntake: { amount: 250, unit: 'mg' as const } }],
      confirmation: { cardId: 'c1', confirmedBy: 'USER' as const, confirmedAt: now },
      status: 'ACTIVE' as const,
      regimen: {
        intakeAmountLabel: '半粒',
        mealTiming: 'AFTER_MEAL' as const,
        timesOfDay: ['08:00', '18:00'],
        startDate: '2026-12-25',
        courseDays: 14,
      },
    };
    const recentStopped = {
      ...activeMed,
      id: 'med-stopped',
      productName: '止咳糖浆',
      status: 'STOPPED' as const,
      stoppedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    };
    const clinicHtml = renderToStaticMarkup(
      <HandoffCard
        profile={cleanMaleProfile}
        cabinet={[activeMed, recentStopped]}
        analysis={null}
        today="2026-12-25"
      />,
    );
    const sheetHtml = clinicHtml.slice(clinicHtml.indexOf('class="handoff-sheet"'));
    expect(sheetHtml).toContain('无已知药物过敏');
    expect(sheetHtml).not.toContain('孕期');
    expect(sheetHtml).not.toContain('哺乳期');
    expect(sheetHtml).not.toContain('肝功能');
    expect(sheetHtml).not.toContain('肾功能');
    expect(sheetHtml).not.toContain('本次检查未记录红 / 黄风险');
    expect(sheetHtml).toContain('每次半粒 · 每天 2 次 · 饭后（08:00、18:00）');
    expect(sheetHtml).toContain('疗程第 1 天 · 共 14 天 · 吃到 1月7日');
    expect(sheetHtml).toContain('近期停用（14 天内）：</strong>止咳糖浆');

    const positiveHtml = renderToStaticMarkup(
      <HandoffCard
        profile={{ ...cleanMaleProfile, sex: 'FEMALE', pregnancy: 'YES', kidneyFunction: 'IMPAIRED' }}
        cabinet={[activeMed]}
        analysis={null}
        today="2026-12-25"
      />,
    );
    const positiveSheet = positiveHtml.slice(positiveHtml.indexOf('class="handoff-sheet"'));
    expect(positiveSheet).toContain('孕期');
    expect(positiveSheet).toContain('肾功能异常');
    expect(positiveSheet).not.toContain('哺乳期');
    expect(positiveSheet).not.toContain('肝功能');
  });
});
