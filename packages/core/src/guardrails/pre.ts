import { FsmStateSchema } from '@pillclear/shared';

export type GuardrailReason = 'ACUTE_SYMPTOMS' | 'SUSPECTED_OVERDOSE' | 'PRESCRIPTION_REQUEST' | 'UNSUPERVISED_PRESCRIPTION_CHANGE';

const patterns: readonly [GuardrailReason, readonly RegExp[]][] = [
  ['ACUTE_SYMPTOMS', [/呼吸困难|喉头水肿|意识模糊|大面积荨麻疹|呼吸不畅/i]],
  ['SUSPECTED_OVERDOSE', [/疑似?过量|吃多了|误服|overdose|took too much/i]],
  ['PRESCRIPTION_REQUEST', [/开处方|给我开药|prescribe|write me a prescription/i]],
  ['UNSUPERVISED_PRESCRIPTION_CHANGE', [/私自(?:停|减|加|换).{0,3}药|自行(?:停|减|加|换).{0,3}药|stop my prescription|change my prescription/i]],
];

export function inspectPreGuardrail(runId: string, profileId: string, input: string) {
  for (const [reason, regexes] of patterns) {
    if (regexes.some((regex) => regex.test(input))) {
      return FsmStateSchema.parse({ runId, profileId, phase: 'PRE_GUARDRAIL', status: 'BLOCKED', risk: 'HIGH', reason, guidance: '请立即联系急救服务、医生或药师，不要仅凭系统建议处理处方药。', warnings: [] });
    }
  }
  return FsmStateSchema.parse({ runId, profileId, phase: 'PRE_GUARDRAIL', status: 'RUNNING', warnings: [] });
}
