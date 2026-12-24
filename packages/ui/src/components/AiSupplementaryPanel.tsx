import { AI_UNVERIFIED_LABEL, type AnalysisResult } from '@takepill/shared';
import { RiskBadge } from './RiskBadge';

export function AiSupplementaryPanel({ analysis }: { analysis: AnalysisResult }) {
  const extras = analysis.aiSupplementaryFindings;
  if (!extras?.length) return null;

  const effectiveRisk = analysis.effectiveOverallRisk ?? analysis.report.overallRisk;

  return (
    <section className="ai-supplementary-panel" aria-label="AI 补充提示">
      <div className="ai-supplementary-head">
        <h3>AI 补充提示</h3>
        <span className="ai-unverified-badge">{AI_UNVERIFIED_LABEL}</span>
      </div>
      <div className="ai-risk-comparison">
        <span>引擎保底风险：<RiskBadge level={analysis.report.overallRisk} /></span>
        <span>合并有效风险：<RiskBadge level={effectiveRisk} /></span>
      </div>
      <p className="muted">AI 只能补充风险或提醒，不能下调引擎判定。</p>
      <div className="finding-list">
        {extras.map((finding) => (
          <article className="finding-row" key={finding.id}>
            <RiskBadge level={finding.level} />
            <div>
              <strong>{finding.subject}</strong>
              <p>{finding.reason}</p>
              {finding.suggestedAction && <small>建议：{finding.suggestedAction}</small>}
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
