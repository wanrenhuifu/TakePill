import {
  ActionProposalBatchSchema,
  CabinetItemSchema,
  ConfirmedMedicationSchema,
  QuickCheckRequestSchema,
  QuickCheckResultSchema,
  type ActionProposalBatch,
  type CabinetItem,
  type ConfirmedMedication,
  type QuickCheckRequest,
  type QuickCheckResult,
} from '@takepill/shared';
import type { DatabaseReader } from '../types';
import { analyzeCabinet } from './conflict';

function nextCandidateId(requested: string | undefined, cardId: string, cabinetIds: ReadonlySet<string>): string {
  const base = requested ?? `quick-check-${cardId}`;
  if (!cabinetIds.has(base)) return base;
  let suffix = 1;
  while (cabinetIds.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

export function analyzeQuickCheck(
  rawRequest: QuickCheckRequest,
  rawCandidate: ConfirmedMedication,
  cabinetSnapshot: readonly CabinetItem[],
  db: DatabaseReader,
): QuickCheckResult {
  const request = QuickCheckRequestSchema.parse(rawRequest);
  const candidate = ConfirmedMedicationSchema.parse(rawCandidate);
  candidate.source = request.source;
  if (!candidate.ingredients.length || candidate.ingredients.some(i => !i.dosePerIntake) || candidate.frequency.kind === 'UNKNOWN' ||
      (candidate.frequency.kind === 'AS_NEEDED' && candidate.frequency.maxDosesPerDay === null)) {
    throw new Error('请先核对候选药的活性成分、剂量和频次，尚未生成买前结论。');
  }
  const validatedCabinet = cabinetSnapshot.map((item) => {
    const parsed = CabinetItemSchema.parse(item);
    if (parsed.profileId !== request.profileId) {
      throw new Error('正式药箱快照包含其他成员记录');
    }
    return parsed;
  });
  const cabinetIds = new Set(validatedCabinet.map((item) => item.id));
  const candidateId = nextCandidateId(request.candidateId, candidate.confirmation.cardId, cabinetIds);
  const sandboxCandidate: CabinetItem = CabinetItemSchema.parse({
    ...candidate,
    id: candidateId,
    profileId: request.profileId,
  });

  const { report, evidence, warnings } = analyzeCabinet(
    request.profileId,
    [...validatedCabinet, sandboxCandidate],
    db,
    request.calculatedAt,
    request.profile,
    request.trustPolicy,
  );
  return QuickCheckResultSchema.parse({
    report,
    evidence,
    candidateId,
    candidate,
    warnings,
  });
}

export function buildQuickCheckAddProposal(
  rawResult: QuickCheckResult,
  batchId: string,
  usageNote: string | null = null,
): ActionProposalBatch {
  const quickCheck = QuickCheckResultSchema.parse(rawResult);
  const { confirmation: _confirmation, usageNote: existingNote, source, specification, route, confidence, ...draft } = quickCheck.candidate;
  const label = quickCheck.candidate.productName ?? quickCheck.candidate.chineseGenericName ?? '买前检查候选药品';
  const warnings: string[] = [];
  if (quickCheck.report.overallRisk === 'HIGH') {
    warnings.push('买前检查存在高危红灯风险：确认记录仅代表如实录入你打算或正在咨询的药品，不代表推荐使用。');
  } else if (quickCheck.report.overallRisk === 'MODERATE') {
    warnings.push('买前检查存在黄灯注意项，加入药箱后请向医生或药师核对。');
  } else if (quickCheck.report.overallRisk === 'UNKNOWN') {
    warnings.push('买前检查存在资料不足项（灰灯），未知不等于安全。');
  }
  return ActionProposalBatchSchema.parse({
    batchId,
    summary: `将买前候选「${label}」转入当前成员药箱`,
    warnings: [...warnings, ...quickCheck.warnings].slice(0, 12).map(message => message.slice(0, 500)),
    checkRisks: true,
    actions: [{
      actionId: `add-${quickCheck.candidateId}`.slice(0, 80),
      selected: true,
      type: 'add_cabinet_item',
      member: { scope: 'current' },
      medication: draft, source, specification, route, confidence,
      usageNote: usageNote ?? existingNote ?? null,
    }],
  });
}
