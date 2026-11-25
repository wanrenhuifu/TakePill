import { FsmStateSchema } from '@pillclear/shared';

export type GuardrailReason = 'ACUTE_SYMPTOMS' | 'SUSPECTED_OVERDOSE' | 'PRESCRIPTION_REQUEST' | 'UNSUPERVISED_PRESCRIPTION_CHANGE';

const patterns: readonly [GuardrailReason, readonly RegExp[]][] = [
  ['ACUTE_SYMPTOMS', [/呼吸困难|喉头水肿|意识模糊|大面积荨麻疹|呼吸不畅/i]],
  ['SUSPECTED_OVERDOSE', [/疑似?过量|吃多了|误服|overdose|took too much/i]],
  ['PRESCRIPTION_REQUEST', [/开处方|给我开药|prescribe|write me a prescription/i]],
  ['UNSUPERVISED_PRESCRIPTION_CHANGE', [/stop my prescription|change my prescription/i]],
];

const prescription = '(?:处方(?:药(?:品)?|用药)|(?:处方(?:的)?)?(?:慢(?:病|性病)(?:用药|药物|药)|(?:降压|降糖|降脂|抗凝|抗血小板|高血压|糖尿病)(?:用药|药物|药)|(?:阿托伐|瑞舒伐|辛伐)?他汀(?:类)?(?:药物|药)?|氨氯地平|二甲双胍|胰岛素|华法林))';
const onMyOwn = '(?:私自|自行|自己|擅自|不(?:先)?(?:问|咨询|告知|经过)(?:医生|医师|药师)(?:同意|批准)?)';
const request = '(?:能不能|可不可以|能否|可否|是否可以|是不是可以|能|可以|想(?:要)?|打算|准备|怎么|如何)';
const timing = '(?:先|暂时|直接|试着|突然)*';
const change = '(?:停(?:止服用|用|服|掉|一停)?|断服|断药|不(?:再)?(?:吃(?!饭|早餐|午餐|晚餐|东西)|服用)|减(?:量|半|少(?:剂量)?|[到至成](?:一半|半[片粒]))|少(?:吃|服用))';
const amount = '(?:(?:的)?(?:服用)?(?:剂量|用量))?';
const ownChange = new RegExp([
  `${onMyOwn}${request}?${timing}(?:停药|减药|加药|换药|(?:加|换)[^药]{0,3}药|${change}${prescription})`,
  `${onMyOwn}${request}?(?:把|将)${prescription}${amount}${timing}${change}`,
  `${prescription}${amount}(?:我|我们)?${request}?${onMyOwn}${timing}${change}`,
].join('|'), 'g');
const mentionsPrescription = new RegExp(prescription);
const impliedChange = new RegExp(`${onMyOwn}${request}?${timing}${change}(?:几天|一段时间|一次)?(?:行不行|行吗|可以吗|吗)?$`, 'g');
const requestedChange = new RegExp([
  `${request}(?:把|将)${prescription}${amount}${timing}${change}`,
  `${request}${timing}${change}${prescription}`,
  `${prescription}${amount}(?:我|我们)?${request}${timing}${change}`,
  `${prescription}${amount}${timing}${change}(?:几天|一段时间|一次)?(?:行不行|行吗|可以吗|可不可以|能不能|好吗|吗|怎么(?:停|断|减)|如何(?:停|断|减))`,
].join('|'), 'g');

function asksForUnsupervisedChange(input: string): boolean {
  // Check each clause separately: an earlier record or doctor's advice must not mask a later request.
  const clauses = input.normalize('NFKC').replace(/\s+/g, '').split(/[，,。！？?!；;：:]|但是|不过|但/);
  return clauses.some((clause, index) => {
    const matches = [...clause.matchAll(ownChange), ...clause.matchAll(requestedChange)];
    // An immediately preceding mention can supply the object of “我能自己停吗”.
    if (mentionsPrescription.test(clauses[index - 1] ?? '')) matches.push(...clause.matchAll(impliedChange));
    for (const match of matches) {
      const before = clause.slice(0, match.index);
      if (/(?:已经?|曾经?|不会|不想|不打算|不要|别|不能|不得|不应(?:该)?|避免|禁止)(?:再|继续)?$/.test(before)) continue;
      if (/(?:(?:遵|按)(?:照)?医嘱|(?:医生|医师|药师)(?:让我|建议(?:我)?|要求(?:我)?|说(?:可以)?|同意(?:我)?))(?:先|暂时)?$/.test(before)) continue;
      return true;
    }
    return false;
  });
}

export function inspectPreGuardrail(runId: string, profileId: string, input: string) {
  for (const [reason, regexes] of patterns) {
    if (regexes.some((regex) => regex.test(input)) ||
        (reason === 'UNSUPERVISED_PRESCRIPTION_CHANGE' && asksForUnsupervisedChange(input))) {
      return FsmStateSchema.parse({ runId, profileId, phase: 'PRE_GUARDRAIL', status: 'BLOCKED', risk: 'HIGH', reason, guidance: '请立即联系急救服务、医生或药师，不要仅凭系统建议处理处方药。', warnings: [] });
    }
  }
  return FsmStateSchema.parse({ runId, profileId, phase: 'PRE_GUARDRAIL', status: 'RUNNING', warnings: [] });
}
