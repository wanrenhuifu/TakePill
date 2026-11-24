import { useState } from 'react';
import type { CabinetItem, FamilyProfile } from '@pillclear/shared';
import { riskLabel, type UiAnalysis } from '../state/useAppStore';
import { downloadHandoffPng, printHandoff, type HandoffDocument } from './handoffExport';
import { RiskBadge } from './RiskBadge';

const ageLabels: Record<FamilyProfile['ageGroup'], string> = {
  INFANT: '婴儿', CHILD: '儿童', ADOLESCENT: '青少年', ADULT: '成人', OLDER_ADULT: '老年人', UNKNOWN: '未填写',
};
const sexLabels: Record<FamilyProfile['sex'], string> = {
  FEMALE: '女', MALE: '男', INTERSEX: '其他', UNKNOWN: '未填写',
};
const statusLabels: Record<FamilyProfile['pregnancy'], string> = {
  YES: '是', NO: '否', UNKNOWN: '未填写', NOT_APPLICABLE: '不适用',
};
const organLabels: Record<FamilyProfile['liverFunction'], string> = {
  NORMAL: '正常', IMPAIRED: '异常', UNKNOWN: '未填写',
};

function historyLabel(history: FamilyProfile['allergies']): string {
  if (history.status === 'UNKNOWN') return '未填写';
  if (history.status === 'NONE_REPORTED') return '无已知';
  return history.entries.join('、');
}

function frequencyLabel(frequency: CabinetItem['frequency']): string {
  if (frequency.kind === 'DAILY') return `每日 ${frequency.dosesPerDay} 次`;
  if (frequency.kind === 'AS_NEEDED') {
    return frequency.maxDosesPerDay === null ? '按需（每日最多次数未填写）' : `按需（每日最多 ${frequency.maxDosesPerDay} 次）`;
  }
  return '频次未填写';
}

function ingredientLine({ labelName, inn, rxcui, dosePerIntake }: CabinetItem['ingredients'][number]): string {
  const name = labelName && inn && labelName !== inn ? `${labelName}（${inn}）` : labelName ?? inn ?? `RxCUI ${rxcui}`;
  return `${name}：${dosePerIntake ? `每次 ${dosePerIntake.amount} ${dosePerIntake.unit}` : '单次剂量未填写'}`;
}

interface HandoffCardProps {
  profile?: FamilyProfile;
  analysis: UiAnalysis | null;
  cabinet: readonly CabinetItem[];
}

/** The parent can mount this content in its shared modal; this component owns no dialog. */
export function HandoffCard({ profile, analysis, cabinet }: HandoffCardProps) {
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const current = profile && analysis?.report.profileId !== profile.id ? null : analysis;
  const warnings = current?.warnings ?? [];
  const profileFields = [
    ['成员', profile?.displayName ?? '未选择'],
    ['年龄段', profile ? ageLabels[profile.ageGroup] : '未填写'],
    ['性别', profile ? sexLabels[profile.sex] : '未填写'],
    ['孕期', profile ? statusLabels[profile.pregnancy] : '未填写'],
    ['哺乳期', profile ? statusLabels[profile.breastfeeding] : '未填写'],
    ['过敏史', profile ? historyLabel(profile.allergies) : '未填写'],
    ['肝功能', profile ? organLabels[profile.liverFunction] : '未填写'],
    ['肾功能', profile ? organLabels[profile.kidneyFunction] : '未填写'],
    ['基础病', profile ? historyLabel(profile.chronicConditions) : '未填写'],
  ] as const;
  const medications = cabinet.map((item) => ({
    id: item.id,
    name: item.productName ?? item.chineseGenericName ?? '未命名',
    frequency: frequencyLabel(item.frequency),
    ingredients: item.ingredients.length ? item.ingredients.map(ingredientLine) : ['成分未填写'],
  }));
  const evidenceById = new Map(current?.evidence.items.map((entry) => [entry.id, entry]));
  const risks = (current?.report.findings ?? []).filter(({ assessment }) => assessment.level === 'HIGH' || assessment.level === 'MODERATE').map((finding) => ({
    ...finding,
    evidence: [...new Set(finding.assessment.evidenceIds)].map((id) => {
      const entry = evidenceById.get(id);
      const lines = entry ? [
        `[${id}] ${entry.title} · ${entry.source} · ${entry.sourceReference}`,
        entry.excerpt,
        ...(entry.source === 'OPENFDA_FAERS' ? [entry.limitation] : []),
        ...(entry.url ? [entry.url] : []),
      ] : [`[${id}] 证据正文不可用`];
      return { id, lines };
    }),
  }));
  const emptyMedications = '当前成员药箱还没有已确认条目。';
  const emptyRisks = current
    ? '本次检查未记录红 / 黄风险；这不代表已排除全部风险，仍请药师核对完整用药清单与病史。'
    : '尚未生成当前成员的体检结果；请先完成一次药箱体检。';
  const checkedAt = current ? new Date(current.report.calculatedAt).toLocaleString('zh-CN', { hour12: false }) : '—';
  const handoff: HandoffDocument = {
    title: '就医沟通一页纸',
    sections: [
      { heading: '成员档案', lines: profileFields.map(([label, value]) => `${label}：${value}`) },
      { heading: '在服药物与保健品', lines: medications.length ? medications.flatMap((item) => [`${item.name} · ${item.frequency}`, ...item.ingredients]) : [emptyMedications] },
      { heading: '红黄风险与证据', lines: [
        ...(current ? [`总体结果：${riskLabel[current.report.overallRisk]}`] : []),
        ...(risks.length ? risks.flatMap(({ subject, assessment, evidence }) => [
          `${riskLabel[assessment.level]} · ${subject}：${assessment.reason}`,
          ...evidence.flatMap(({ lines }) => lines),
        ]) : [emptyRisks]),
      ] },
      ...(warnings.length > 0 ? [{ heading: '检查提示', lines: warnings }] : []),
    ],
    footer: `仅用于与医生或药师沟通，不替代诊疗、处方或急救。体检时间：${checkedAt}。`,
  };

  function print() {
    setExportError('');
    try {
      printHandoff(handoff);
    } catch {
      setExportError('无法打开打印视图。请重试或下载 PNG。');
    }
  }

  async function download() {
    setExportError('');
    setExporting(true);
    try {
      await downloadHandoffPng(handoff);
    } catch {
      setExportError('无法生成 PNG。内容过长或浏览器不支持时，请改用打印或另存为 PDF。');
    } finally {
      setExporting(false);
    }
  }

  return (
    <section className="panel handoff-card">
      <div className="panel-heading">
        <div>
          <h2>{handoff.title}</h2>
          <p>复诊时可出示本页。导出的文件含健康信息，请妥善保存。</p>
        </div>
        <div className="empty-actions">
          <button type="button" className="button button-secondary" onClick={print}>打印</button>
          <button type="button" className="button button-secondary" disabled={exporting} onClick={() => void download()}>
            {exporting ? '正在生成 PNG…' : '下载 PNG'}
          </button>
        </div>
      </div>
      {exportError && <p className="warning-card" role="alert">{exportError}</p>}

      <div className="handoff-grid" style={{ overflowWrap: 'anywhere' }}>
        {profileFields.map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}
      </div>

      <div className="handoff-section" style={{ overflowWrap: 'anywhere' }}>
        <h3>在服药物与保健品</h3>
        {medications.length === 0 ? (
          <p className="handoff-empty">{emptyMedications}</p>
        ) : (
          <table className="handoff-table" aria-label="在服药物与保健品">
            <thead><tr><th scope="col">名称</th><th scope="col">活性成分与单次剂量</th><th scope="col">服用频次</th></tr></thead>
            <tbody>
              {medications.map((item) => (
                <tr key={item.id}>
                  <td>{item.name}</td>
                  <td>{item.ingredients.map((line, index) => <div key={index}>{line}</div>)}</td>
                  <td>{item.frequency}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="handoff-section" style={{ overflowWrap: 'anywhere' }}>
        <div className="handoff-risk-head">
          <h3>红黄风险与证据</h3>
          {current && <RiskBadge level={current.report.overallRisk} />}
        </div>
        {risks.length === 0 ? (
          <p className="handoff-empty">{emptyRisks}</p>
        ) : (
          <ul className="handoff-risks">
            {risks.map(({ id, subject, assessment, evidence }) => (
              <li key={id}>
                <RiskBadge level={assessment.level} />
                <div>
                  <strong>{subject}</strong>
                  <p>{assessment.reason}</p>
                  {evidence.map((entry) => (
                    <div key={entry.id}>{entry.lines.map((line, index) => <p key={index}>{line}</p>)}</div>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {warnings.length > 0 && <div className="warning-card"><strong>检查提示</strong>{warnings.map((warning, index) => <p key={index}>{warning}</p>)}</div>}
      <p className="disclaimer">{handoff.footer}</p>
    </section>
  );
}
