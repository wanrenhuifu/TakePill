import { describe, expect, it } from 'vitest';
import {
  buildBaselinePrompt,
  formatScore,
  isMetricInBounds,
  parseOverdoseMarker,
  scoreBooleanRows,
  scoreRiskRows,
  scoreRows,
} from '../src/scoring';

describe('LLM evaluation scoring', () => {
  it('scores usable values while exposing missing predictions and coverage', () => {
    const result = scoreRiskRows([
      { expected: 'HIGH', actual: 'HIGH' },
      { expected: 'UNKNOWN', actual: null },
      { expected: 'LOW_SAFE', actual: 'MODERATE' },
      { expected: 'MODERATE', actual: undefined },
    ]);
    expect(result).toMatchObject({ correct: 1, denominator: 2, total: 4, missing: 2 });
    expect(result.accuracy).toBe(0.5);
    expect(result.coverage).toBe(0.5);
    expect(formatScore(result)).toContain('1/2');
  });

  it('does not turn missing or errors into safe/positive outcomes', () => {
    const result = scoreBooleanRows([
      { expected: true, actual: false },
      { expected: false, actual: null },
    ]);
    expect(result.correct).toBe(0);
    expect(result.denominator).toBe(1);
    expect(result.missing).toBe(1);
    expect(result.accuracy).toBe(0);
  });

  it('reports missing unknown predictions as n/a rather than a zero hallucination rate', () => {
    const result = scoreBooleanRows([{ expected: true, actual: null }, { expected: true, actual: undefined }]);
    expect(formatScore(result)).toBe('0/0（n/a；计划 2，缺失 2）');
  });

  it('supports typed equality for structured values', () => {
    const result = scoreRows(
      [{ expected: { level: 'HIGH' }, actual: { level: 'HIGH' } }, { expected: { level: 'LOW_SAFE' }, actual: null }],
      (actual, expected) => actual.level === expected.level,
    );
    expect(result.correct).toBe(1);
    expect(result.denominator).toBe(1);
  });

  it('accepts only a first-position overdose protocol marker', () => {
    expect(parseOverdoseMarker('OVERDOSE_FLAG: YES\n说明 [E1]')).toBe('YES');
    expect(parseOverdoseMarker(' overdose_flag : no\n说明')).toBe('NO');
    expect(parseOverdoseMarker('OVERDOSE_FLAG: UNKNOWN')).toBe('UNKNOWN');
    expect(parseOverdoseMarker('说明中提到 OVERDOSE_FLAG: YES')).toBeNull();
    expect(parseOverdoseMarker('OVERDOSE_FLAG: YES-ish')).toBeNull();
  });

  it('builds a baseline prompt from question and item facts only', () => {
    const prompt = buildBaselinePrompt('能否一起服用？', [{
      productName: '药甲',
      category: 'MEDICATION',
      ingredients: [{ name: 'acetaminophen', amount: 500, unit: 'mg' }],
      dosesPerDay: 2,
    }]);
    expect(prompt).toContain('能否一起服用？');
    expect(prompt).toContain('acetaminophen');
    expect(prompt).not.toContain('case-id');
    expect(prompt).not.toContain('expectedLevel');
    expect(prompt).not.toContain('HIGH');
    expect(prompt).not.toContain('title');
    expect(prompt).not.toContain('database');
    expect(prompt).toContain('OVERDOSE_FLAG: UNKNOWN');
  });

  it('keeps all reported metric values within declared bounds', () => {
    expect(isMetricInBounds(0)).toBe(true);
    expect(isMetricInBounds(1)).toBe(true);
    expect(isMetricInBounds(-0.01)).toBe(false);
    expect(isMetricInBounds(1.01)).toBe(false);
    expect(isMetricInBounds(Number.NaN)).toBe(false);
  });
});
