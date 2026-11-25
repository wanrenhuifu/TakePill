import type { RiskLevel } from '@pillclear/shared';
import { riskLabel, type UiAnalysis } from '../state/useAppStore';
import { RiskBadge } from './RiskBadge';

interface CabinetAuditProps {
  analysis: UiAnalysis | null;
  onAdd: () => void;
  onDemo?: () => void;
  onDiscuss?: (text: string) => void;
}

type Finding = UiAnalysis['report']['findings'][number];
const riskOrder: readonly RiskLevel[] = ['HIGH', 'MODERATE', 'UNKNOWN', 'LOW_SAFE'];
const pairKinds = new Set<Finding['kind']>(['DRUG_DRUG', 'DRUG_SUPPLEMENT', 'DUPLICATE_THERAPY']);

function isPairFinding(finding: Finding): boolean {
  const [first, second] = finding.itemIds;
  return finding.itemIds.length === 2 && first !== second && pairKinds.has(finding.kind);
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
          <p>
            <button type="button" className="button button-secondary" aria-label={`讨论此结果：${subject}`}
              onClick={() => onDiscuss(`请帮我理解「${subject}」的药箱体检结果（${riskLabel[assessment.level]}：${assessment.reason}），以及需要向医生或药师核对哪些信息。`)}>
              讨论此结果
            </button>
          </p>
        )}
      </div>
    </article>
  );
}

export function CabinetAudit({ analysis, onAdd, onDemo, onDiscuss }: CabinetAuditProps) {
  if (!analysis) {
    return (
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
    );
  }

  const { report, evidence, warnings } = analysis;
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
    <section className="stack">
      <div className="hero-result">
        <div>
          <p className="kicker">确定性检查结果</p>
          <h2>当前成员药箱风险总览</h2>
          <p>风险徽章、剂量条和证据都直接来自本地引擎，不由聊天文本决定。</p>
          <small className="hero-meta">计算时间 {calculatedAt}</small>
        </div>
        <RiskBadge level={report.overallRisk} />
      </div>

      <div className="metric-grid">
        <article className="metric-card"><span>发现项</span><strong>{report.findings.length}</strong><small>结构化风险和覆盖缺口</small></article>
        <article className="metric-card"><span>日剂量组</span><strong>{report.dailyDoses.length}</strong><small>按活性成分累计</small></article>
        <article className="metric-card"><span>证据块</span><strong>{evidence.items.length}</strong><small>可追溯编号</small></article>
      </div>

      <div className="panel">
        <div className="panel-heading">
          <div><h3>两两组合结果</h3><p>只展示报告中的配对，未列出的组合不代表无冲突。</p></div>
          <span className="muted">按风险等级分组</span>
        </div>
        {pairsByRisk.size === 0 && <p className="muted">本次报告没有两两组合结果。</p>}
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
      </div>

      {otherFindings.length > 0 && (
        <div className="panel">
          <div className="panel-heading"><h3>覆盖缺口与其他发现</h3></div>
          <div className="finding-list">
            {otherFindings.map((finding) => <FindingCard key={finding.id} finding={finding} onDiscuss={onDiscuss} />)}
          </div>
        </div>
      )}

      <div className="panel">
        <div className="panel-heading">
          <div><p className="kicker">Daily dose</p><h3>同成分每日累计</h3></div>
          <span className="muted">未配置上限的成分显示为灰条</span>
        </div>
        {report.dailyDoses.length === 0 && <p className="muted">当前药箱还没有可累计的成分剂量。</p>}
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
              </small>
            </div>
          );
        })}
      </div>

      {warnings.length > 0 && (
        <div className="warning-card" role="status">
          <strong>需要留意</strong>
          {warnings.map((warning) => <p key={warning}>{warning}</p>)}
        </div>
      )}
    </section>
  );
}
