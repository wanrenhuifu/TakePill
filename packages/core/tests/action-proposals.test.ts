import { ActionProposalBatchSchema } from '@takepill/shared';
import { describe, expect, it, vi } from 'vitest';
import { isConsultationWrapUp, isManagementIntent, wantsHandoffCard, wantsRiskCheck } from '../src/browser';
import { createByokAdapter } from '../src/index';

const current = { scope: 'current' };
const remove = { type: 'remove_cabinet_item', actionId: 'remove', member: current, target: { name: '布洛芬' } };
const batch = { batchId: 'provider-id', summary: '待确认的管理操作', actions: [remove], warnings: [], checkRisks: false };
const mixedText = '从药箱删除布洛芬，顺便检查阿司匹林和其他药能不能一起吃';

function mockAdapter(...outputs: (object | string | number)[]) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => {
    const output = outputs.shift();
    if (typeof output === 'number') return new Response('upstream failure', { status: output });
    return Response.json({ choices: [{ index: 0, finish_reason: 'stop', message: {
      role: 'assistant', content: typeof output === 'string' ? output : JSON.stringify(output),
    } }] });
  });
  return { fetch, adapter: createByokAdapter({ baseURL: 'https://example.test/v1', apiKey: 'test-key', model: 'reasoning', visionModel: 'vision' }, { fetch }) };
}

describe('deterministic proposal routing', () => {
  it.each([
    ['给妈妈建个档案', true, false],
    ['把布洛芬加入药箱', true, false],
    ['把药箱里的布洛芬剂量改成200mg', true, false],
    ['导出服药日历提醒', true, false],
    ['每天早上提醒我吃布洛芬', true, false],
    [mixedText, true, true],
    ['布洛芬和阿司匹林能一起吃吗？', false, true],
    ['药箱里的东西会有相互作用吗？', false, true],
    ['可以介绍一下布洛芬吗？', false, false],
    ['Export a calendar reminder and check drug interactions', true, true],
  ])('classifies %s without a model', (text, management, risk) => {
    expect(isManagementIntent(text)).toBe(management);
    expect(wantsRiskCheck(text)).toBe(risk);
  });

  it.each([
    ['帮我整理一份就医一页纸给医生看', true, false],
    ['明天去复诊要带什么清单', true, true],
    ['生成用药摘要给药师看', true, false],
    ['Please prepare a summary for my doctor', true, false],
    ['差不多了，谢谢', false, true],
    ['大概明白了谢谢', false, true],
    ['明天去看病', false, true],
    ['布洛芬和阿司匹林能一起吃吗？', false, false],
  ])('classifies handoff/wrap-up intent for %s', (text, handoff, wrapUp) => {
    expect(wantsHandoffCard(text)).toBe(handoff);
    expect(isConsultationWrapUp(text)).toBe(wrapUp);
  });
});

describe('BYOK action drafts through the AI SDK', () => {
  it('sends only the current turn, asks for structured JSON, and never offers tools', async () => {
    const { adapter, fetch } = mockAdapter(batch);
    const draft = await adapter.proposeActions(mixedText);
    expect(draft).toEqual({ ...batch, batchId: 'draft', checkRisks: true, actions: [{ ...remove, selected: true }] });
    expect(fetch).toHaveBeenCalledTimes(1);
    const request = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
    expect(request.model).toBe('reasoning');
    expect(request.response_format.type).toBe('json_object');
    expect(request.tools).toBeUndefined();
    expect(request.tool_choice).toBeUndefined();
    expect(request.messages[0].content).toContain('"export_ics_schedule"');
    expect(request.messages.filter(({ role }: { role: string }) => role !== 'system')).toEqual([{ role: 'user', content: mixedText }]);
  });

  it('accepts all five shared actions, draft-only cross-references, and incomplete schedules', async () => {
    const member = { scope: 'created', actionId: 'profile' };
    const { adapter } = mockAdapter({ ...batch, checkRisks: true, actions: [
      { type: 'upsert_profile', actionId: 'profile', mode: 'create', profile: { displayName: '妈妈' } },
      { type: 'add_cabinet_item', actionId: 'add', member, medication: {
        productName: '维生素D', chineseGenericName: null, category: 'SUPPLEMENT', frequency: { kind: 'UNKNOWN' },
        contraindicationExcerpts: [], ingredients: [],
      }, usageNote: null },
      { type: 'update_cabinet_item', actionId: 'update', member: current, target: { name: '钙片' }, dosesPerDay: 2, selected: false },
      remove,
      { type: 'export_ics_schedule', actionId: 'export', member, schedule: { medication: '维生素D' } },
    ] });
    const draft = await adapter.proposeActions('给妈妈建档，加入维生素D，导出日历；记录钙片每天两次，删除布洛芬');
    expect(ActionProposalBatchSchema.parse(draft)).toEqual(draft);
    expect(draft.checkRisks).toBe(false); // A model cannot request a risk run.
    expect(draft.actions).toHaveLength(5);
    expect(draft.actions[2]?.selected).toBe(false);
    expect(draft.actions[4]).toMatchObject({ member, schedule: { medication: '维生素D' } });
  });

  it('retries malformed output and disallowed saved IDs without echoing either', async () => {
    const bad = { ...batch, actions: [{ ...remove, target: { name: '布洛芬', itemId: 'private-item' } }] };
    const { adapter, fetch } = mockAdapter('not-json', bad, batch);
    await expect(adapter.proposeActions('从药箱删除布洛芬')).resolves.toMatchObject({ batchId: 'draft' });
    expect(fetch).toHaveBeenCalledTimes(3);
    for (const [, init] of fetch.mock.calls) {
      expect(init?.body).not.toContain('private-item');
      expect(init?.body).not.toContain('not-json');
    }
  });

  it.each([
    ['extra top-level field', { ...batch, profileId: 'private-member' }],
    ['extra nested field', { ...batch, actions: [{ ...remove, member: { ...current, id: 'private-member' } }] }],
    ['duplicate action IDs', { ...batch, actions: [remove, remove] }],
    ['foreign dependency', { ...batch, actions: [{ ...remove, member: { scope: 'created', actionId: 'nonexistent' } }] }],
    ['missing update fields', { ...batch, actions: [{ ...remove, type: 'update_cabinet_item' }] }],
    ['invalid dose', { ...batch, actions: [{ ...remove, type: 'update_cabinet_item', dose: { amount: -1, unit: 'mg' } }] }],
    ['retryable provider error', 503],
  ])('fails closed after three total attempts for %s', async (_label, invalid) => {
    const { adapter, fetch } = mockAdapter(invalid, invalid, invalid, batch);
    await expect(adapter.proposeActions('从药箱删除布洛芬')).rejects.toThrow(/^ACTION_PROPOSAL_INVALID$/);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('blocks a medical red line before a mixed request can reach the provider', async () => {
    const { adapter, fetch } = mockAdapter(batch);
    await expect(adapter.proposeActions('我想私自停药，顺便从药箱删除布洛芬')).rejects.toThrow(/^ACTION_PROPOSAL_BLOCKED$/);
    expect(fetch).not.toHaveBeenCalled();
  });
});
