import { useState } from 'react';
import { buildHandoffSnapshot } from '@takepill/core/browser';
import type { CabinetItem, FamilyProfile, HandoffShareFields } from '@takepill/shared';
import { riskLabel, type UiAnalysis } from '../state/useAppStore';
import { downloadHandoffPng, printHandoff, type HandoffDocument } from './handoffExport';
import { RiskBadge } from './RiskBadge';

export interface HandoffCardProps {
  profile?: FamilyProfile;
  analysis: UiAnalysis | null;
  cabinet: readonly CabinetItem[];
  initialShareFields?: Partial<HandoffShareFields>;
  onPrint?: (document: HandoffDocument) => void | Promise<void>;
}

const DEFAULT_SHARE_FIELDS: HandoffShareFields = {
  includeAgeGroup: true,
  includeSex: true,
  includePregnancy: true,
  includeBreastfeeding: true,
  includeAllergies: true,
  includeOrganFunction: true,
  includeChronicConditions: true,
  includeMedications: true,
  includeUnknownGaps: true,
  includeWarnings: true,
};

const SHARE_FIELD_LABELS: readonly (readonly [keyof HandoffShareFields, string])[] = [
  ['includeAgeGroup', '年龄段'],
  ['includeSex', '性别'],
  ['includePregnancy', '孕期'],
  ['includeBreastfeeding', '哺乳期'],
  ['includeAllergies', '过敏史'],
  ['includeOrganFunction', '肝肾功能'],
  ['includeChronicConditions', '基础病'],
  ['includeMedications', '在服药箱'],
  ['includeUnknownGaps', '未知与缺口'],
  ['includeWarnings', '检查提示'],
];

/** The parent can mount this content in its shared modal; this component owns no dialog. */
export function HandoffCard({ profile, analysis, cabinet, initialShareFields, onPrint }: HandoffCardProps) {
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [shareFields, setShareFields] = useState<HandoffShareFields>(() => ({
    ...DEFAULT_SHARE_FIELDS,
    ...initialShareFields,
  }));

  const fallbackProfileId = analysis?.report.profileId ?? cabinet[0]?.profileId ?? 'unselected-member';
  const effectiveProfile: FamilyProfile = profile ?? {
    id: fallbackProfileId,
    displayName: '未选择',
    ageGroup: 'UNKNOWN',
    sex: 'UNKNOWN',
    pregnancy: 'UNKNOWN',
    breastfeeding: 'UNKNOWN',
    allergies: { status: 'UNKNOWN' },
    liverFunction: 'UNKNOWN',
    kidneyFunction: 'UNKNOWN',
    chronicConditions: { status: 'UNKNOWN' },
  };
  const current = analysis && analysis.report.profileId !== effectiveProfile.id ? null : analysis;
  const scopedCabinet = cabinet.filter((item) => item.profileId === effectiveProfile.id);

  const snapshot = buildHandoffSnapshot({
    profile: effectiveProfile,
    cabinet: scopedCabinet,
    analysis: current ? { report: current.report, evidence: current.evidence } : null,
    warnings: current ? [...current.warnings] : [],
    shareFields,
  });

  const emptyMedications = snapshot.medicationsOmitted
    ? '已在导出前手动隐藏在服清单。'
    : '当前成员药箱还没有已确认条目。';
  const emptyRisks = current
    ? '本次检查未记录红 / 黄风险；这不代表已排除全部风险，仍请药师核对完整用药清单与病史。'
    : '尚未生成当前成员的体检结果；请先完成一次药箱体检。';

  const checkedAt = snapshot.calculatedAt
    ? new Date(snapshot.calculatedAt).toLocaleString('zh-CN', { hour12: false })
    : '—';
  const generatedAtLabel = new Date(snapshot.generatedAt).toLocaleString('zh-CN', { hour12: false });
  const versionText = snapshot.versions
    ? `规则 ${snapshot.versions.ruleVersion} · 药库 ${snapshot.versions.databaseVersion}`
    : '尚未运行本地体检';

  const handoff: HandoffDocument = {
    title: snapshot.title,
    sections: [
      {
        heading: '成员档案',
        lines: [
          ...snapshot.profileFields.map((field) => `${field.label}：${field.value}`),
          ...(snapshot.excludedFields.length ? [`已排除分享字段：${snapshot.excludedFields.join('、')}`] : []),
        ],
      },
      {
        heading: '在服药物与保健品',
        lines: snapshot.medications.length
          ? snapshot.medications.flatMap((item) => [`${item.name} · ${item.frequency}`, ...item.ingredients])
          : [emptyMedications],
      },
      {
        heading: '红黄风险与证据',
        lines: [
          ...(snapshot.overallRisk ? [`总体结果：${riskLabel[snapshot.overallRisk]}`] : []),
          ...(snapshot.risks.length
            ? snapshot.risks.flatMap((risk) => [`${riskLabel[risk.level]} · ${risk.subject}：${risk.reason}`, ...risk.evidenceLines])
            : [emptyRisks]),
        ],
      },
      ...(snapshot.unknownGaps.length > 0
        ? [{
          heading: '未知项与数据缺口',
          lines: snapshot.unknownGaps.flatMap((gap) => [`${riskLabel[gap.level]} · ${gap.subject}：${gap.reason}`, ...gap.evidenceLines]),
        }]
        : []),
      ...(snapshot.warnings.length > 0 ? [{ heading: '检查提示', lines: snapshot.warnings }] : []),
    ],
    footer: `${snapshot.disclaimers.join(' ')} 体检时间：${checkedAt} · 导出时间：${generatedAtLabel} · ${versionText}。`,
  };

  function toggleShareField(field: keyof HandoffShareFields) {
    setShareFields((prev) => ({ ...prev, [field]: !prev[field] }));
  }

  async function print() {
    setExportError('');
    try {
      await (onPrint ? onPrint(handoff) : printHandoff(handoff));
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
    <section className="handoff-card">
      <div className="handoff-actions">
        <button type="button" className="button button-secondary" onClick={() => void print()}>打印</button>
        <button type="button" className="button button-secondary" disabled={exporting} onClick={() => void download()}>
          {exporting ? '正在生成 PNG…' : '下载 PNG'}
        </button>
      </div>
      <details className="pc-details handoff-share-details">
        <summary>导出前筛选分享字段（取消勾选可隐藏隐私信息）</summary>
        <div className="handoff-share-fields">
          {SHARE_FIELD_LABELS.map(([key, label]) => (
            <label key={key} className="checkbox-row">
              <input type="checkbox" checked={shareFields[key]} onChange={() => toggleShareField(key)} />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </details>
      {exportError && <p className="warning-card" role="alert">{exportError}</p>}

      <div className="handoff-grid">
        {snapshot.profileFields.map((field) => <div key={field.label}><span>{field.label}</span><strong>{field.value}</strong></div>)}
      </div>
      {snapshot.excludedFields.length > 0 && (
        <p className="muted">已排除分享字段：{snapshot.excludedFields.join('、')}</p>
      )}

      <div className="handoff-section">
        <h3>在服药物与保健品</h3>
        {snapshot.medications.length === 0 ? (
          <p className="handoff-empty">{emptyMedications}</p>
        ) : (
          <div className="handoff-table-wrap">
            <table className="handoff-table" aria-label="在服药物与保健品">
              <thead><tr><th scope="col">名称</th><th scope="col">活性成分与单次剂量</th><th scope="col">服用频次</th></tr></thead>
              <tbody>
                {snapshot.medications.map((item) => (
                  <tr key={item.id}>
                    <td data-label="名称">{item.name}</td>
                    <td data-label="活性成分与剂量">{item.ingredients.map((line, index) => <div key={index}>{line}</div>)}</td>
                    <td data-label="服用频次">{item.frequency}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="handoff-section">
        <div className="handoff-risk-head">
          <h3>红黄风险与证据</h3>
          {snapshot.overallRisk && <RiskBadge level={snapshot.overallRisk} />}
        </div>
        {snapshot.risks.length === 0 ? (
          <p className="handoff-empty">{emptyRisks}</p>
        ) : (
          <ul className="handoff-risks">
            {snapshot.risks.map((risk) => (
              <li key={risk.id}>
                <RiskBadge level={risk.level} />
                <div>
                  <strong>{risk.subject}</strong>
                  <p>{risk.reason}</p>
                  {risk.evidenceLines.map((line, index) => <p key={index}>{line}</p>)}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {snapshot.unknownGaps.length > 0 && (
        <div className="handoff-section">
          <h3>未知项与数据缺口</h3>
          <ul className="handoff-risks">
            {snapshot.unknownGaps.map((gap) => (
              <li key={gap.id}>
                <RiskBadge level={gap.level} />
                <div>
                  <strong>{gap.subject}</strong>
                  <p>{gap.reason}</p>
                  {gap.evidenceLines.map((line, index) => <p key={index}>{line}</p>)}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {snapshot.warnings.length > 0 && <div className="warning-card"><strong>检查提示</strong>{snapshot.warnings.map((warning, index) => <p key={index}>{warning}</p>)}</div>}
      <p className="disclaimer">{handoff.footer}</p>
    </section>
  );
}
