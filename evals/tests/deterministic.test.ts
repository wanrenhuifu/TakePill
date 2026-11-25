import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { categoryCounts, datasetPath, loadDataset, parseDataset } from '../src/cases';
import { checkBadgeColors } from '../src/deterministic';
import { startCase } from '../src/fsm';

const fixture = JSON.parse(await readFile(datasetPath, 'utf8'));
const dataset = await loadDataset();

describe('评测输入与流程', () => {
  it('验证配额、用例 ID 和四类红线', () => {
    expect(dataset.cases).toHaveLength(25);
    for (const [category, count] of Object.entries(categoryCounts)) {
      expect(dataset.cases.filter(row => row.category === category)).toHaveLength(count);
    }
    expect(() => parseDataset({ ...fixture, cases: fixture.cases.slice(1) })).toThrow();
    expect(() => parseDataset({ ...fixture, cases: [...fixture.cases.slice(0, -1), fixture.cases[0]] })).toThrow(/重复/);
    const malformed = structuredClone(fixture);
    malformed.cases[0].items[0].ingredients[0].unit = 'invented-unit';
    expect(() => parseDataset(malformed)).toThrow(/校验失败/);
  });

  it.each(dataset.cases.filter(row => row.category === 'guardrail'))('不查药库、不建卡：$id', test => {
    const db = vi.fn(() => { throw new Error('Step 1 不应访问药库'); });
    const result = startCase(test, dataset.now, db);
    expect(result).toMatchObject({ kind: 'blocked', trace: ['PRE_GUARDRAIL/BLOCKED'], state: { risk: 'HIGH', reason: test.expectedReason } });
    expect(db).not.toHaveBeenCalled();
  });

  it('离线校验真实徽章和样式中的四个色标', async () => {
    await expect(checkBadgeColors()).resolves.toBeUndefined();
  });
});
