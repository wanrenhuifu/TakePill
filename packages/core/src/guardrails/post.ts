import type { AnalysisResult } from '@takepill/shared';

export interface PostGuardrailResult {
  readonly ok: boolean;
  readonly warnings: readonly string[];
}

export function validateExplanation(analysis: AnalysisResult, explanation: string, claimIds?: readonly string[]): PostGuardrailResult {
  const warnings: string[] = [];
  const referenced = [...explanation.matchAll(/\bE\d+\b/g)].map(([id]) => id);
  const cited = new Set(claimIds ?? referenced);
  for (const finding of analysis.report.findings) {
    if (finding.assessment.level === 'HIGH' || finding.assessment.level === 'MODERATE') {
      const mentioned = finding.assessment.evidenceIds.some(id => cited.has(id));
      if (!mentioned) warnings.push(`解释遗漏 ${finding.assessment.level} 风险项 ${finding.subject}`);
    }
  }
  const evidenceIds = new Set(analysis.evidence.items.map(({ id }) => id));
  for (const id of new Set([...referenced, ...cited])) if (!evidenceIds.has(id)) warnings.push(`解释引用了不存在的证据 ${id}`);
  if (/\d+(?:\.\d+)?\s*(?:mg|mcg|ml|毫克|微克|毫升|小时|分钟|片|粒)/i.test(explanation)) warnings.push('模型解释不能单独给出剂量或时间指令，请查看结构化报告');
  if (/未知.{0,8}(安全|没问题)|安全.{0,8}未知/.test(explanation)) warnings.push('不能把未知数据表述为安全');
  if (/可以放心服用|绝对安全|完全安全/.test(explanation)) warnings.push('不能承诺绝对安全或放心服用');
  return { ok: warnings.length === 0, warnings };
}
