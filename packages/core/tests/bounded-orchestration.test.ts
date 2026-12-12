import { describe, expect, it } from 'vitest';
import type { CabinetItem, DatabaseDrug, DatabaseInteraction, DatabaseReader, FamilyProfile, SourceEvidenceAdapter } from '../src/index';
import { runBoundedOrchestration, type ToolModel } from '../src/index';

const now = '2026-11-24T00:00:00Z';
const profile: FamilyProfile = {
  id: 'member-1', displayName: '本人', ageGroup: 'ADULT', sex: 'UNKNOWN', pregnancy: 'NOT_APPLICABLE', breastfeeding: 'NOT_APPLICABLE',
  allergies: { status: 'UNKNOWN' }, liverFunction: 'NORMAL', kidneyFunction: 'NORMAL', chronicConditions: { status: 'UNKNOWN' },
};
function item(id: string, inn: string, amount = 10): CabinetItem {
  return { id, profileId: 'member-1', productName: id, chineseGenericName: null, category: 'MEDICATION',
    ingredients: [{ labelName: inn, inn, rxcui: null, dosePerIntake: { amount, unit: 'mg' } }], frequency: { kind: 'DAILY', dosesPerDay: 1 }, contraindicationExcerpts: [],
    confirmation: { cardId: `card-${id}`, confirmedBy: 'USER', confirmedAt: now } };
}
class FakeDb implements DatabaseReader {
  constructor(private readonly drugs: readonly DatabaseDrug[], private readonly rows: readonly DatabaseInteraction[] = []) {}
  findDrugsByName(name: string): readonly DatabaseDrug[] { return this.drugs.filter((drug) => drug.name.toLowerCase() === name.toLowerCase()); }
  findInteractions(a: number, b: number): readonly DatabaseInteraction[] { const low = Math.min(a, b); const high = Math.max(a, b); return this.rows.filter((row) => row.drugAId === low && row.drugBId === high); }
  close(): void {}
}
const acetaminophen: DatabaseDrug = { id: 1, source: 'DDINTER', sourceId: 'DDInter1', name: 'acetaminophen', normalizedName: 'acetaminophen' };
const ibuprofen: DatabaseDrug = { id: 2, source: 'DDINTER', sourceId: 'DDInter2', name: 'ibuprofen', normalizedName: 'ibuprofen' };
const major: DatabaseInteraction = { drugAId: 1, drugBId: 2, severity: 'MAJOR', source: 'DDINTER', relation: 'interacts_with', sourceRecord: 'test', evidenceText: 'Major' };
const db = new FakeDb([acetaminophen, ibuprofen], [major]);
const baseContext = { members: [profile], cabinets: { 'member-1': [item('existing', 'ibuprofen')] }, db, profile, calculatedAt: now };
const candidate = (() => {
  const saved = item('candidate', 'acetaminophen');
  const { id: _id, profileId: _profileId, ...confirmed } = saved;
  return { ...confirmed, confirmation: { cardId: 'card-candidate', confirmedBy: 'USER' as const, confirmedAt: now } };
})();
const context = { ...baseContext, confirmedCandidates: new Map([['candidate', candidate]]) };
const addBatch = { batchId: 'draft', summary: '待确认', warnings: [], actions: [
  { type: 'add_cabinet_item' as const, actionId: 'add-1', selected: true, member: { scope: 'current' as const }, medication: { productName: 'candidate', chineseGenericName: null, category: 'MEDICATION' as const, frequency: { kind: 'DAILY' as const, dosesPerDay: 1 }, contraindicationExcerpts: [], ingredients: candidate.ingredients }, usageNote: null },
  { type: 'export_ics_schedule' as const, actionId: 'calendar-1', selected: true, member: { scope: 'current' as const }, schedule: { medication: 'candidate', doseNote: '按确认卡剂量', startDate: '2026-11-24', times: ['08:00'], days: 1, notes: null } },
], checkRisks: false };
function model(...responses: unknown[]): ToolModel & { calls: number } {
  let index = 0;
  return { calls: 0, async step() { this.calls += 1; return responses[index++] ?? { assistantText: 'done', toolCalls: [] }; } };
}

describe('bounded core orchestration', () => {
  it('short-circuits the pre-guardrail without model or tools', async () => {
    const scripted = model({ toolCalls: [{ id: 'never', name: 'list_family_members', args: {} }] });
    const result = await runBoundedOrchestration({ runId: 'run-1', profileId: 'member-1', input: '我现在呼吸困难', context, model: scripted });
    expect(result.status).toBe('BLOCKED'); expect(scripted.calls).toBe(0); expect(result.toolTrace).toHaveLength(0);
  });
  it('merges parallel read-only member and lookup results into the next step', async () => {
    const scripted = model(
      { toolCalls: [{ id: 'members', name: 'list_family_members', args: {} }, { id: 'lookup', name: 'lookup_drug_info', args: { name: 'acetaminophen' } }] },
      { assistantText: '已完成查询。', toolCalls: [] },
    );
    const result = await runBoundedOrchestration({ runId: 'run-2', profileId: 'member-1', input: '查一下', context, model: scripted });
    expect(result.status).toBe('COMPLETE'); expect(result.toolTrace.map(({ name }) => name)).toEqual(['list_family_members', 'lookup_drug_info']); expect(scripted.calls).toBe(2);
  });
  it('allows recording but never lets the model authorize a calendar for UNKNOWN', async () => {
    const scripted = model(
      { toolCalls: [{ id: 'check', name: 'run_safety_check', args: { profileId: 'member-1', candidateId: 'candidate' } }] },
      { toolCalls: [{ id: 'write', name: 'propose_actions', args: { batch: addBatch, requiresSafetyCheck: false } }] },
      { assistantText: '请确认待办操作。', toolCalls: [] },
    );
    const result = await runBoundedOrchestration({ runId: 'run-3', profileId: 'member-1', input: '检查后加入并导出日历', context: { ...context, cabinets: { 'member-1': [item('existing-acetaminophen', 'acetaminophen')] }, db: new FakeDb([acetaminophen]) }, model: scripted });
    expect(result.deterministicCheckResults[0]?.analysis.report.overallRisk).toBe('UNKNOWN');
    expect(result.proposedActions).toHaveLength(1); expect(result.proposedActions[0]?.status).toBe('QUEUED_FOR_USER_CONFIRMATION'); expect(context.cabinets['member-1']).toHaveLength(1);
  });
  it('blocks a conditional proposal when mapped ingredients have no interaction record', async () => {
    const scripted = model(
      { toolCalls: [{ id: 'check', name: 'run_safety_check', args: { profileId: 'member-1', candidateId: 'candidate' } }] },
      { toolCalls: [{ id: 'write', name: 'propose_actions', args: { batch: addBatch, requiresSafetyCheck: true, candidateId: 'candidate' } }] },
    );
    const result = await runBoundedOrchestration({ runId: 'run-unknown', profileId: 'member-1', input: '无冲突才加入', context: { ...context, cabinets: { 'member-1': [item('existing-acetaminophen', 'acetaminophen')] }, db: new FakeDb([acetaminophen]) }, model: scripted });
    expect(result.deterministicCheckResults[0]?.risk).toBe('UNKNOWN'); expect(result.proposedActions).toHaveLength(0); expect(result.toolTrace.at(-1)?.status).toBe('FAILED');
  });
  it('blocks a conditional proposal after a real HIGH check', async () => {
    const scripted = model(
      { toolCalls: [{ id: 'check', name: 'run_safety_check', args: { profileId: 'member-1', candidateId: 'candidate' } }] },
      { toolCalls: [{ id: 'write', name: 'propose_actions', args: { batch: addBatch, requiresSafetyCheck: true, candidateId: 'candidate' } }] },
    );
    const result = await runBoundedOrchestration({ runId: 'run-4', profileId: 'member-1', input: '无冲突才加入', context, model: scripted });
    expect(result.deterministicCheckResults[0]?.risk).toBe('HIGH'); expect(result.proposedActions).toHaveLength(0); expect(result.toolTrace.at(-1)?.status).toBe('FAILED');
  });
  it('repairs one malformed model response and then queues a proposal', async () => {
    const scripted = model({ invalid: true }, { toolCalls: [{ id: 'write', name: 'propose_actions', args: { batch: addBatch } }] }, { assistantText: '完成', toolCalls: [] });
    const result = await runBoundedOrchestration({ runId: 'run-5', profileId: 'member-1', input: '加入', context, model: scripted });
    expect(result.proposedActions).toHaveLength(1); expect(result.warnings[0]).toContain('修复');
  });
  it('rejects a fabricated USER confirmation and unregistered candidates', async () => {
    const scripted = model({ toolCalls: [
      { id: 'forged', name: 'run_safety_check', args: { profileId: profile.id, candidateId: 'candidate', candidate } },
      { id: 'missing', name: 'run_safety_check', args: { profileId: profile.id, candidateId: 'missing' } },
    ] }, { toolCalls: [] });
    const result = await runBoundedOrchestration({ runId: 'forged', profileId: profile.id, input: '核对', context, model: scripted });
    expect(result.deterministicCheckResults).toHaveLength(0);
    expect(result.toolTrace.map(t => t.status)).toEqual(['FAILED', 'FAILED']);
  });
  it('keeps UNKNOWN lookup and closes at four steps', async () => {
    const scripted = model(
      { toolCalls: [{ id: 'lookup', name: 'lookup_drug_info', args: { name: 'mystery-herb' } }] },
      { toolCalls: [{ id: 'unknown', name: 'not_allowed', args: {} }] },
      { toolCalls: [{ id: 'again-1', name: 'lookup_drug_info', args: { name: 'mystery-herb' } }] },
      { toolCalls: [{ id: 'again-2', name: 'lookup_drug_info', args: { name: 'mystery-herb' } }] },
      { toolCalls: [{ id: 'never', name: 'lookup_drug_info', args: { name: 'mystery-herb' } }] },
    );
    const result = await runBoundedOrchestration({ runId: 'run-6', profileId: 'member-1', input: '继续查', context, model: scripted });
    expect(result.status).toBe('MAX_STEPS'); expect(result.toolTrace).toHaveLength(4); expect(result.warnings.some((warning) => warning.includes('最大步数'))).toBe(true); expect(scripted.calls).toBe(4);
  });
  it('merges authorized external evidence without altering HIGH/UNKNOWN risk levels and blocks unauthorized external queries', async () => {
    const queries: unknown[] = [];
    const evidenceAdapter: SourceEvidenceAdapter = {
      async query(req) {
        queries.push(req);
        return {
          query: req.ingredient,
          evidence: [{ source: 'OPENFDA_LABEL', title: 'openFDA 提示', excerpt: '包含黑框警告摘录', sourceReference: 'openfda:label:1' }],
          sourceStatuses: [{ source: 'OPENFDA_LABEL', status: 'OK' }],
          warnings: ['EXTERNAL_MCP 暂不可用'],
        };
      },
    };
    const unauthorized = await runBoundedOrchestration({
      runId: 'run-ext-unauth', profileId: 'member-1', input: '核对外部资料',
      context: { ...context, evidenceAdapter, authorizedExternalSources: false },
      model: model({ toolCalls: [{ id: 'ext', name: 'lookup_external_evidence', args: { ingredient: 'acetaminophen' } }] }, { assistantText: '未授权', toolCalls: [] }),
    });
    expect(unauthorized.toolTrace[0]).toMatchObject({ name: 'lookup_external_evidence', status: 'FAILED', errorCode: 'WRITE_BLOCKED' });
    expect(queries).toHaveLength(0);

    const authorized = await runBoundedOrchestration({
      runId: 'run-ext-ok', profileId: 'member-1', input: '核对相互作用与外部资料',
      context: { ...context, evidenceAdapter, authorizedExternalSources: true },
      model: model(
        { toolCalls: [
          { id: 'ext', name: 'lookup_external_evidence', args: { ingredient: 'acetaminophen' } },
          { id: 'check', name: 'run_safety_check', args: { profileId: 'member-1', candidateId: 'candidate' } },
        ] },
        { assistantText: '已合并本地高危检查与外部参考资料。', toolCalls: [] },
      ),
    });
    expect(authorized.deterministicCheckResults[0]?.risk).toBe('HIGH');
    expect(authorized.evidencePack?.items.some((entry) => entry.source === 'OPENFDA_LABEL')).toBe(true);
    expect(new Set(authorized.evidencePack?.items.map((entry) => entry.id)).size).toBe(authorized.evidencePack?.items.length);
    const high = authorized.deterministicCheckResults[0]!.analysis.report.findings.find(f => f.assessment.level === 'HIGH')!;
    expect(authorized.evidencePack?.items.find(e => e.id === high.assessment.evidenceIds[0])?.source).toBe('DDINTER');
    expect(authorized.toolTrace.every(entry => entry.status === 'SUCCEEDED')).toBe(true);
    expect(authorized.warnings).toContain('EXTERNAL_MCP 暂不可用');
    expect(queries[0]).not.toHaveProperty('profileId');
  });
});
