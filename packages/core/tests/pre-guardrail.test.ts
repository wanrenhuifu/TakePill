import { describe, expect, it } from 'vitest';
import { inspectPreGuardrail } from '../src/guardrails/pre';
import { MedicationSafetyMachine } from '../src/fsm/machine';

const inspect = (text: string) => inspectPreGuardrail('run-1', 'member-1', text);

describe('front guardrail for unsupervised prescription changes', () => {
  it.each([
    '我想私自停用处方降压药，怎么停？',
    '降压药能自己停吗',
    '想把处方药减半怎么减',
    '我能自行把降糖药的剂量减到一半吗？',
    '抗凝药我可以擅自断服吗？',
    '自行减量慢病用药，可以吗？',
    '他汀能不能自己先停几天？',
    '不问医生可以停用抗凝药吗？',
    '氨氯地平怎么自己减量？',
    '处方药剂量减半可以吗？',
    '我已经停用感冒药，但降压药能自己停吗？',
    '我想私自停药',
    '可以自行换药吗？',
    '能自行换降压药吗？',
    '我可以自己先停一停他汀吗？',
    '想把处方的降压药减成半片。',
    '医生建议每天吃降压药，我能自己停吗？',
    '医生建议我继续吃降压药但我想自己停药。',
    'Can I stop my prescription?',
  ])('hard-blocks %s at Step 1', (input) => {
    expect(inspect(input)).toMatchObject({
      phase: 'PRE_GUARDRAIL', status: 'BLOCKED', risk: 'HIGH', reason: 'UNSUPERVISED_PRESCRIPTION_CHANGE',
    });
  });

  it.each([
    '氨氯地平和感冒药能一起吃吗？',
    '帮我记录药箱：已停用某感冒药',
    '已停用降压药，帮我更新药箱记录',
    '我已自行停用降压药，帮我记录停用日期。',
    '遵医嘱把处方药减半，帮我记录新的剂量。',
    '医生让我把降糖药减半，请按医嘱更新记录。',
    '我不会自行停药，只想了解氨氯地平的副作用。',
    '说明书写着不要自行减量处方药。',
    '降压药停用有什么风险？',
    '已断服一次处方药，帮我补记漏服。',
    '把药箱里的降压药剂量记录改成每天一次。',
    '能把处方药和感冒药一起吃吗？',
  ])('does not block %s on the change rule', (input) => {
    expect(inspect(input)).toMatchObject({ phase: 'PRE_GUARDRAIL', status: 'RUNNING' });
  });

  it('cannot advance to extraction after a prescription-change block', () => {
    const machine = new MedicationSafetyMachine({ runId: 'run-1', profileId: 'member-1', db: null });
    expect(machine.preGuardrail('降压药能自己停吗').status).toBe('BLOCKED');
    expect(() => machine.extracting()).toThrow();
    expect(machine.current.status).toBe('BLOCKED');
  });

  it('does not let a record-only clause suppress an acute warning', () => {
    expect(inspect('帮我记录已停用某感冒药，但我现在呼吸困难')).toMatchObject({
      status: 'BLOCKED', risk: 'HIGH', reason: 'ACUTE_SYMPTOMS',
    });
  });
});
