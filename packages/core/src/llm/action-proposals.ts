const managementPatterns = [
  /建档|建(?:立)?(?:一)?个(?:新)?档案?|(?:新建|创建|建立|添加|新增|更新|修改|编辑|补充|完善|登记).{0,16}(?:档案|成员|过敏史|基础病|病史)|(?:档案|过敏史|基础病|病史).{0,12}(?:改为|改成|更新|加上)/i,
  /(?:加(?:入|进|到)|添加|新增|放(?:入|进|到)|记录|记(?:录)?(?:下|入|进|到)|录入|登记|更新|修改|改(?:为|成|一下)|删(?:除|掉)|移除).{0,24}药箱|药箱.{0,24}(?:加入|加上|添加|新增|记录|录入|登记|更新|修改|改为|改成|改一下|删除|删掉|移除)/i,
  /(?:导出|生成|创建|安排|设置|添加|定).{0,16}(?:日历|提醒|\.ics)|(?:日历|提醒|\.ics).{0,12}(?:导出|生成|创建|设置)|提醒我.{0,24}(?:服药|服用|吃|用药)/i,
  /\b(?:create|add|update|edit|record|log|remove|delete)\b[^.!?\n]{0,80}\b(?:profile|family member|cabinet|medication list)\b|\b(?:export|create|generate|schedule|set|add)\b[^.!?\n]{0,60}\b(?:calendar|reminder|ics)\b/i,
];
const riskPatterns = [
  /冲突|相互作用|风险|禁忌|副作用|不良反应|重复成分|剂量.{0,5}(?:超标|过量)|(?:能|可)(?:不能|不可以|否|以)?(?:一起|同时|同服|合用|搭配)|(?:一起|同时|同服|合用|搭配).{0,18}(?:吗|么|行不行|可以|安全|问题)|(?:用药|合用|吃|服|搭配).{0,12}(?:是否安全|安全吗)|错峰|错开.{0,6}(?:时间|多久)|间隔多久/i,
  /\b(?:interactions?|interact|conflicts?|risks?|contraindications?|side effects?|adverse effects?|safe(?:ty)?|take\b[^.!?\n]{0,65}\btogether)\b/i,
];
const handoffPatterns = [
  /(?:就医|复诊|看病|看医生|去医院|门诊|挂号|急诊).{0,18}(?:一页纸|清单|摘要|整理|带什么|准备|给医生看|卡片)|(?:导出|生成|整理|做一张|来一张).{0,12}(?:就医|复诊|看病|用药).{0,8}(?:一页纸|清单|摘要|交接卡)|整理.{0,12}给(?:医生|药师)看/i,
  /\b(?:doctor visit|clinic visit|handoff|one[- ]pager|summary for (?:my |the )?(?:doctor|pharmacist))\b/i,
];
const wrapUpPatterns = [
  /(?:差不多了|大概明白了|大概懂了|知道了谢谢|明白了谢谢|谢谢.{0,10}(?:去医院|复诊|先这样)|先这样吧|那就这样|我去医院|明天去(?:看病|复诊|医院))/i,
];

/** A routing hint for record-management requests, not permission to execute. */
export function isManagementIntent(text: string): boolean {
  return managementPatterns.some(pattern => pattern.test(text.normalize('NFKC')));
}

/** Independent of management intent, so a single turn can request both paths. */
export function wantsRiskCheck(text: string): boolean {
  return riskPatterns.some(pattern => pattern.test(text.normalize('NFKC')));
}

/** Detects explicit requests to prepare a clinic or emergency handoff one-pager. */
export function wantsHandoffCard(text: string): boolean {
  return handoffPatterns.some(pattern => pattern.test(text.normalize('NFKC')));
}

/** Detects natural consultation closing or upcoming visit signals. */
export function isConsultationWrapUp(text: string): boolean {
  return wrapUpPatterns.some(pattern => pattern.test(text.normalize('NFKC')));
}

