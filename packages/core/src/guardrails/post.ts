import type { AnalysisResult } from '@pillclear/shared';

export interface PostGuardrailResult {
  readonly ok: boolean;
  readonly warnings: readonly string[];
}

export function validateExplanation(analysis: AnalysisResult, explanation: string): PostGuardrailResult {
  const warnings: string[] = [];
  for (const finding of analysis.report.findings) {
    if (finding.assessment.level === 'HIGH' || finding.assessment.level === 'MODERATE') {
      const mentioned = finding.assessment.evidenceIds.some((id) => explanation.includes(`[${id}]`) || explanation.includes(id));
      if (!mentioned) warnings.push(`解释遗漏 ${finding.assessment.level} 风险项 ${finding.subject}`);
    }
  }
  const evidenceIds = new Set(analysis.evidence.items.map(({ id }) => id));
  const referenced = [...explanation.matchAll(/\bE\d+\b/g)].map(([id]) => id);
  for (const id of referenced) if (!evidenceIds.has(id as `E${number}`)) warnings.push(`解释引用了不存在的证据 ${id}`);
  if (/未知.{0,8}(安全|没问题)|安全.{0,8}未知/.test(explanation)) warnings.push('不能把未知数据表述为安全');
  return { ok: warnings.length === 0, warnings };
}
