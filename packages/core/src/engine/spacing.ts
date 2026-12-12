import {
  ConflictReportSchema,
  SpacingRecommendationSchema,
  type ConflictReport,
  type SpacingRecommendation,
} from '@takepill/shared';

/**
 * Derives spacing recommendations strictly from validated MODERATE findings
 * that carry an explicit, evidence-backed spacing rule. Never invents hours.
 */
export function deriveSpacingRecommendations(rawReport: ConflictReport): SpacingRecommendation[] {
  const report = ConflictReportSchema.parse(rawReport);
  const recommendations: SpacingRecommendation[] = [];
  for (const finding of report.findings) {
    if (finding.assessment.level !== 'MODERATE' || !finding.spacing) continue;
    if (!finding.assessment.evidenceIds.includes(finding.spacing.evidenceId)) continue;
    recommendations.push(SpacingRecommendationSchema.parse({
      findingId: finding.id,
      evidenceId: finding.spacing.evidenceId,
      subject: finding.subject,
      itemIds: finding.itemIds,
      minimumGapHours: finding.spacing.minimumGapHours,
      morningNote: finding.spacing.morningNote,
      otherMedicationNote: finding.spacing.otherMedicationNote,
    }));
  }
  return recommendations;
}
