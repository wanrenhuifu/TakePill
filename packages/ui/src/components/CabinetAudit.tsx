import type { ReactNode } from 'react';
import { MANDATORY_DISCLAIMER } from '@takepill/core/browser';
import type { AnalysisResult, CabinetAuditResult, EvidencePack, RiskLevel } from '@takepill/shared';
import { riskLabel, type UiAnalysis } from '../state/useAppStore';
import { AiSupplementaryPanel } from './AiSupplementaryPanel';
import { RiskBadge } from './RiskBadge';
import { UncertaintyGuidanceCard } from './UncertaintyGuidanceCard';

interface CabinetAuditProps {
  analysis: UiAnalysis | CabinetAuditResult | null;
  onAdd: () => void;
  onDemo?: () => void;
  onDiscuss?: (text: string) => void;
  itemNames?: ReadonlyMap<string, string>;
  cabinetSlot?: ReactNode;
}

type Finding = UiAnalysis['report']['findings'][number];
const riskOrder: readonly RiskLevel[] = ['HIGH', 'MODERATE', 'UNKNOWN', 'LOW_SAFE'];
const pairKinds = new Set<Finding['kind']>(['DRUG_DRUG', 'DRUG_SUPPLEMENT', 'DUPLICATE_THERAPY']);

function isPairFinding(finding: Finding): boolean {
  const [first, second] = finding.itemIds;
  return finding.itemIds.length === 2 && first !== second && pairKinds.has(finding.kind);
}

export function ReportEvidence({ evidence, disclaimers = [] }: { evidence: EvidencePack; disclaimers?: readonly string[] }) {
  const notices = new Set([MANDATORY_DISCLAIMER, ...disclaimers]);
  for (const item of evidence.items) {
    if (item.source === 'OPENFDA_FAERS') notices.add(item.limitation);
  }
  return <>
    {evidence.items.length > 0 ? (
      <details className="pc-details audit-secondary-details" style={{ overflowWrap: 'anywhere' }}>
        <summary>证据详情（{evidence.items.length} 条）</summary>
        <p className="muted">请按编号核对每项结论。未被引用的资料仅供参考。</p>
        {evidence.items.map(item => (
          <article key={item.id}>
            <strong>[{item.id}] {item.title} · {item.source} · {item.sourceReference}</strong>
            <p>{item.excerpt}</p>
            {item.retrievedAt && <p>获取时间：<time dateTime={item.retrievedAt}>{item.retrievedAt}</time></p>}
            {item.url && <p>来源网址：{item.url}</p>}
          </article>
        ))}
      </details>
    ) : <p className="muted">本次结果没有可查看的证据。</p>}
    <div className="audit-disclaimer">
      <strong>免责声明：未知不是安全。</strong>
      {[...notices].map(text => <p key={text}>{text}</p>)}
    </div>
  </>;
}

function FindingCard({ finding, onDiscuss }: { finding: Finding; onDiscuss?: CabinetAuditProps['onDiscuss'] }) {
  const { subject, assessment } = finding;
  return (
    <article className="finding-row">
      <RiskBadge level={assessment.level} />
      <div>
        <strong>{subject}</strong>
        <p>{assessment.reason}</p>
        <small>{assessment.evidenceIds.map((id) => `[${id}]`).join(' ') || '暂无证据编号'}</small>
        {onDiscuss && (
          <button type="button" className="link-button" aria-label={`讨论此结果：${subject}`}
            onClick={() => onDiscuss(`请帮我理解「${subject}」的药箱体检结果（${riskLabel[assessment.level]}：${assessment.reason}），以及需要向医生或药师核对哪些信息。`)}>
            讨论此结果
          </button>
        )}
      </div>
    </article>
  );
}

export function CabinetAudit({ analysis, onAdd, onDemo, onDiscuss, itemNames, cabinetSlot }: CabinetAuditProps) {
  if (!analysis) {
    return (
      <>
        <section className="empty-state">
          <span className="number-mark">01 · 本地药箱体检</span>
          <h2>先给全家药箱做一次安全扫描</h2>
          <p>
            系统会在本机对当前成员的药箱做两两冲突检查和同成分日剂量累计。
            所有计算都在浏览器内完成，风险颜色只来自确定性结果。
          </p>
          <ol className="start-steps">
            <li className="start-step"><b>STEP 01</b><span>在左侧选择成员，或进入成员档案管理建档</span></li>
            <li className="start-step"><b>STEP 02</b><span>核对药品成分、单次剂量和每日频次</span></li>
            <li className="start-step"><b>STEP 03</b><span>查看红、黄、绿、灰四级风险与证据</span></li>
          </ol>
          <div className="empty-actions">
            <button type="button" className="button button-primary" onClick={onAdd}>开始一次检查</button>
            {onDemo && <button type="button" className="button button-secondary" onClick={onDemo}>先看免 Key Demo</button>}
          </div>
        </section>
        {cabinetSlot}
      </>
    );
  }

  const { report, evidence, warnings } = analysis;
  const riskMatrix = 'riskMatrix' in analysis ? analysis.riskMatrix : [];
  const versions = 'versions' in analysis ? analysis.versions : report.versions;
  const effectiveRisk = 'effectiveOverallRisk' in analysis && analysis.effectiveOverallRisk
    ? analysis.effectiveOverallRisk
    : report.overallRisk;
  const analysisResult: AnalysisResult = {
    report,
    evidence,
    ...('aiSupplementaryFindings' in analysis && analysis.aiSupplementaryFindings !== undefined
      ? { aiSupplementaryFindings: analysis.aiSupplementaryFindings }
      : {}),
    ...('effectiveOverallRisk' in analysis && analysis.effectiveOverallRisk !== undefined
      ? { effectiveOverallRisk: analysis.effectiveOverallRisk }
      : {}),
  };
  const pairsByRisk = new Map<RiskLevel, Finding[]>();
  const otherFindings: Finding[] = [];
  for (const finding of report.findings) {
    if (!isPairFinding(finding)) {
      otherFindings.push(finding);
      continue;
    }
    const group = pairsByRisk.get(finding.assessment.level) ?? [];
    group.push(finding);
    pairsByRisk.set(finding.assessment.level, group);
  }
  const calculatedAt = new Date(report.calculatedAt).toLocaleString('zh-CN', { hour12: false });

  return (
    <section className="stack audit-workspace">
      <section className="audit-overview" aria-label="药箱体检总览">
        <div className="audit-overview-head">
          <div>
            <h2>当前成员药箱风险总览</h2>
            <p className="audit-meta">
              {calculatedAt}
              {versions ? ` · 规则 ${versions.ruleVersion} · 药库 ${versions.databaseVersion}` : ''}
              {effectiveRisk !== report.overallRisk ? ` · 引擎保底：${riskLabel[report.overallRisk]}` : ''}
            </p>
          </div>
          <RiskBadge level={effectiveRisk} />
        </div>
        <dl className="audit-stats">
          <div><dt>发现项</dt><dd>{report.findings.length}</dd></div>
          <div><dt>日剂量组</dt><dd>{report.dailyDoses.length}</dd></div>
          <div><dt>证据块</dt><dd>{evidence.items.length}</dd></div>
        </dl>
      </section>

      {cabinetSlot}

      {pairsByRisk.size > 0 && (
        <section className="audit-section">
          <div className="panel-heading">
            <h3>两两组合结果</h3>
            <span className="muted">按风险等级分组</span>
          </div>
          {riskOrder.map((level) => {
            const pairs = pairsByRisk.get(level);
            if (!pairs) return null;
            return (
              <section key={level} className="finding-list">
                <h4>{riskLabel[level]}（{pairs.length}）</h4>
                {pairs.map((finding) => <FindingCard key={finding.id} finding={finding} onDiscuss={onDiscuss} />)}
              </section>
            );
          })}
        </section>
      )}

      {otherFindings.length > 0 && (
        <section className="audit-section">
          <div className="panel-heading"><h3>覆盖缺口与其他发现</h3></div>
          <div className="finding-list">
            {otherFindings.map((finding) => <FindingCard key={finding.id} finding={finding} onDiscuss={onDiscuss} />)}
          </div>
        </section>
      )}

      {report.dailyDoses.length > 0 && (
        <section className="audit-section">
          <div className="panel-heading"><h3>同成分每日累计</h3></div>
          {report.dailyDoses.map((dose) => {
            const percent = dose.status !== 'UNKNOWN' && dose.total.unit === dose.limit.unit
              ? Math.min(100, (dose.total.amount / dose.limit.amount) * 100)
              : null;
            return (
              <div className="dose-row" key={dose.ingredient}>
                <div className="dose-label">
                  <strong>{dose.ingredient}</strong>
                  <span>{dose.status === 'ABOVE_LIMIT' ? '超过上限' : dose.status === 'UNKNOWN' ? '资料不足' : '在参考范围内'}</span>
                </div>
                <div className="dose-track" aria-hidden="true">
                  <span className={`dose-fill dose-${dose.status.toLowerCase()}`} style={{ width: percent === null ? '100%' : `${percent}%` }} />
                </div>
                <small>
                  {dose.total
                    ? `${dose.total.amount} ${dose.total.unit} / ${dose.limit?.amount ?? '—'} ${dose.limit?.unit ?? ''}`
                    : dose.status === 'UNKNOWN' ? dose.reason : '剂量结果不可用'}
                  {' '}{dose.evidenceIds.map(id => `[${id}]`).join(' ')}
                </small>
              </div>
            );
          })}
        </section>
      )}

      <AiSupplementaryPanel analysis={analysisResult} />
      <UncertaintyGuidanceCard analysis={analysisResult} collapsible />

      {riskMatrix.length > 0 && (
        <details className="pc-details audit-secondary-details">
          <summary>配对风险矩阵（共 {riskMatrix.length} 组配对）</summary>
          <ul className="matrix-list">
            {riskMatrix.map((cell) => {
              const left = itemNames?.get(cell.itemIds[0]) ?? cell.itemIds[0];
              const right = itemNames?.get(cell.itemIds[1]) ?? cell.itemIds[1];
              return (
                <li key={cell.itemIds.join('::')} className="matrix-row">
                  <RiskBadge level={cell.assessment.level} />
                  <span><strong>{left} + {right}</strong>：{cell.assessment.reason} {cell.assessment.evidenceIds.map(id => `[${id}]`).join(' ')}</span>
                </li>
              );
            })}
          </ul>
        </details>
      )}

      {warnings.length > 0 && (
        <details className="pc-details audit-secondary-details">
          <summary>检查范围与补充提示（{warnings.length} 条）</summary>
          <ul className="audit-warning-list">
            {warnings.map((warning, index) => <li key={index}>{warning}</li>)}
          </ul>
        </details>
      )}

      <ReportEvidence evidence={evidence} />
    </section>
  );
}
