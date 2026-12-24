import { useState } from 'react';
import { Copy, ShieldQuestion } from 'lucide-react';
import { buildUncertaintyFallbackGuidance } from '@takepill/core/browser';
import type { AnalysisResult } from '@takepill/shared';

export interface UncertaintyGuidanceCardProps {
  analysis: AnalysisResult;
  onCopy?: (text: string) => void;
  collapsible?: boolean;
}

export function UncertaintyGuidanceCard({ analysis, onCopy, collapsible = false }: UncertaintyGuidanceCardProps) {
  const [copyStatus, setCopyStatus] = useState('');
  const hasUnknown = analysis.report.overallRisk === 'UNKNOWN'
    || analysis.effectiveOverallRisk === 'UNKNOWN'
    || analysis.report.findings.some((finding) => finding.assessment.level === 'UNKNOWN')
    || analysis.report.dailyDoses.some((dose) => dose.status === 'UNKNOWN');

  if (!hasUnknown) return null;

  const guidance = buildUncertaintyFallbackGuidance(analysis);
  const questionsText = guidance.pharmacistQuestions
    .map((question, index) => `${index + 1}. ${question}`)
    .join('\n');

  async function handleCopy() {
    if (onCopy) {
      onCopy(questionsText);
      setCopyStatus('已复制 3 句问药师话术。');
      return;
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(questionsText);
        setCopyStatus('已复制 3 句问药师话术。');
      } else {
        setCopyStatus('当前环境不支持自动复制，请直接长按选择上方 3 句话。');
      }
    } catch {
      setCopyStatus('未能自动复制，请直接选择上方 3 句话。');
    }
  }

  const body = (
    <>
      <p><strong>最稳妥保底动作：</strong>{guidance.safestFallbackAction}</p>
      <ol className="pharmacist-questions">
        {guidance.pharmacistQuestions.map((question, index) => (
          <li key={index}>{question}</li>
        ))}
      </ol>
      <div className="uncertainty-actions">
        <button type="button" className="button button-secondary" onClick={() => void handleCopy()}>
          <Copy size={15} aria-hidden="true" />
          复制这 3 句问药师话术
        </button>
        {copyStatus && <span className="muted" role="status">{copyStatus}</span>}
      </div>
    </>
  );

  if (collapsible) {
    return (
      <details className="pc-details uncertainty-guidance uncertainty-guidance-compact">
        <summary><ShieldQuestion size={16} aria-hidden="true" />灰灯保底建议与问药师话术（3 句）</summary>
        <div className="uncertainty-body">{body}</div>
      </details>
    );
  }

  return (
    <section className="uncertainty-guidance" aria-label="灰灯保底建议与问药师话术">
      <div className="panel-heading">
        <h3><ShieldQuestion size={16} aria-hidden="true" />灰灯保底建议与问药师话术</h3>
      </div>
      {body}
    </section>
  );
}
