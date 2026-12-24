import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ExtractionDraftSchema, type ExtractionDraft } from '@takepill/shared';
import { formatMedicationSubmitError, MedicationEditor, validateMedicationFields } from '../src/components/MedicationEditor';

const emptyFields = {
  productName: '', chineseGenericName: '', category: 'UNKNOWN', frequency: 'UNKNOWN',
  dailyFrequency: '', maxFrequency: '', contraindicationExcerpts: [], ingredients: [],
} satisfies Parameters<typeof validateMedicationFields>[0];
const emptyRow = { id: 7, labelName: '', inn: '', rxcui: '', amount: '', unit: '' } as const;

describe('MedicationEditor confirmation fields', () => {
  it('keeps manually edited ingredients distinct and preserves the labels, units, and excerpts', () => {
    const expected: ExtractionDraft = {
      productName: '复方示例片', chineseGenericName: null, category: 'MEDICATION',
      frequency: { kind: 'DAILY', dosesPerDay: 2 },
      ingredients: [
        { labelName: '成分甲', inn: null, rxcui: null, dosePerIntake: { amount: 0.25, unit: 'g' } },
        { labelName: null, inn: 'Caffeine', rxcui: '1886', dosePerIntake: { amount: 25, unit: 'mg' } },
      ],
      contraindicationExcerpts: ['摘录甲', '摘录乙'],
    };
    const result = validateMedicationFields({
      ...emptyFields, productName: ' 复方示例片 ', category: 'MEDICATION', frequency: 'DAILY', dailyFrequency: '2',
      ingredients: [
        { ...emptyRow, labelName: ' 成分甲 ', amount: '.25', unit: 'g' },
        { ...emptyRow, id: 8, inn: ' Caffeine ', rxcui: '1886', amount: '25', unit: 'mg' },
      ],
      contraindicationExcerpts: ['摘录甲', '摘录乙'],
    });
    expect(result).toEqual({ draft: expected });
    expect(ExtractionDraftSchema.safeParse(expected).success).toBe(true);
  });

  it('keeps trimmed details separate from the strict draft and omits cleared fields', () => {
    const fields = { ...emptyFields, productName: '示例片' };
    const result = validateMedicationFields(fields, { specification: ' 10 mg/片 ', route: ' 口服 ' });
    if ('errors' in result) throw new Error('Expected valid medication fields');
    expect(ExtractionDraftSchema.safeParse(result.draft).success).toBe(true);
    expect(result.details).toStrictEqual({ specification: '10 mg/片', route: '口服' });
    expect(validateMedicationFields(fields, { specification: '  ', route: ' 外用 ' }))
      .toStrictEqual({ draft: result.draft, details: { route: '外用' } });
    expect(validateMedicationFields(fields, { specification: '  ', route: '\t' }))
      .toStrictEqual({ draft: result.draft });
  });

  it('flags details beyond the confirmed record limits', () => {
    expect(validateMedicationFields({ ...emptyFields, productName: '示例片' }, {
      specification: '甲'.repeat(501), route: '乙'.repeat(101),
    })).toMatchObject({ errors: { specification: expect.any(String), route: expect.any(String) } });
  });

  it('passes real gaps downstream rather than treating them as zero or as known', () => {
    const fields = { ...emptyFields, chineseGenericName: '待查药品', ingredients: [{ ...emptyRow, labelName: '待查成分' }] };
    const expected = {
      productName: null, chineseGenericName: '待查药品', category: 'UNKNOWN',
      ingredients: [{ labelName: '待查成分', inn: null, rxcui: null, dosePerIntake: null }], contraindicationExcerpts: [],
    };
    expect(validateMedicationFields({ ...fields, dailyFrequency: '8', maxFrequency: '9' })).toEqual({ draft: { ...expected, frequency: { kind: 'UNKNOWN' } } });
    expect(validateMedicationFields({ ...fields, frequency: 'AS_NEEDED', dailyFrequency: '8' })).toEqual({ draft: { ...expected, frequency: { kind: 'AS_NEEDED', maxDosesPerDay: null } } });
    expect(validateMedicationFields({ ...fields, frequency: 'AS_NEEDED', maxFrequency: '3' })).toEqual({ draft: { ...expected, frequency: { kind: 'AS_NEEDED', maxDosesPerDay: 3 } } });
  });

  it('reports missing identities and partly or incorrectly filled dose and frequency fields', () => {
    expect(validateMedicationFields(emptyFields)).toMatchObject({ errors: { productName: expect.any(String) } });
    const result = validateMedicationFields({
      ...emptyFields, frequency: 'DAILY', dailyFrequency: '0',
      ingredients: [
        { ...emptyRow, amount: '2' },
        { ...emptyRow, id: 42, inn: '中文填在标签名称中', rxcui: '00123', unit: 'mg' },
        { ...emptyRow, id: 99, labelName: '不接受非十进制格式', amount: '0x12', unit: 'mg' },
      ],
    });
    expect(result).toMatchObject({ errors: {
      dailyFrequency: expect.any(String),
      'ingredient-7-labelName': expect.any(String), 'ingredient-7-unit': expect.any(String),
      'ingredient-42-inn': expect.any(String), 'ingredient-42-rxcui': expect.any(String), 'ingredient-42-amount': expect.any(String),
      'ingredient-99-amount': expect.any(String),
    } });
    expect(validateMedicationFields({ ...emptyFields, productName: '示例片', frequency: 'AS_NEEDED', maxFrequency: '1e999' }))
      .toMatchObject({ errors: { maxFrequency: expect.any(String) } });
  });

  it('renders form labels and the chosen submit caption without submitting on mount', () => {
    const confirm = vi.fn();
    const markup = renderToStaticMarkup(
      <MedicationEditor draft={{
        productName: '示例片', chineseGenericName: null, category: 'MEDICATION',
        frequency: { kind: 'AS_NEEDED', maxDosesPerDay: null }, contraindicationExcerpts: [],
        ingredients: [{ labelName: '示例成分', inn: null, rxcui: null, dosePerIntake: { amount: 2, unit: 'tablet' } }],
      }} details={{ specification: '10 mg/片', route: '口服' }} onConfirm={confirm} label="确认并检查" />,
    );
    expect(markup).toContain('<form ');
    expect(markup).toMatch(/<label for="([^"]+-specification)">规格（可留空）<\/label><input id="\1" value="10 mg\/片"/);
    expect(markup).toMatch(/<label for="([^"]+-route)">给药途径（可留空）<\/label><input id="\1" value="口服"/);
    expect(markup).toContain('每日最多服用次数（可留空）');
    expect(markup).toContain('标签上的成分名');
    expect(markup).toContain('value="tablet" selected');
    expect(markup).toContain('确认并检查');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('surfaces safe Error.message details when confirmation rejects', () => {
    expect(formatMedicationSubmitError(new Error('药箱写入冲突'))).toContain('药箱写入冲突');
    expect(formatMedicationSubmitError('unknown')).toBe('暂时无法确认用药信息。已保留本次填写，请重试。');
    expect(formatMedicationSubmitError(new Error('x'.repeat(200))).length).toBeLessThan(160);
  });

  it('validates optional regimen fields and omits regimen when empty', () => {
    const fields = { ...emptyFields, productName: '阿莫西林胶囊' };
    const withoutRegimen = validateMedicationFields(fields, undefined, {
      intakeAmountLabel: '  ', mealTiming: '', timesOfDay: [], startDate: '', courseDays: '',
    });
    expect(withoutRegimen).not.toHaveProperty('regimen');

    const withRegimen = validateMedicationFields(fields, undefined, {
      intakeAmountLabel: '半粒',
      mealTiming: 'AFTER_MEAL',
      timesOfDay: ['20:00', '08:00', '08:00'],
      startDate: '2026-12-25',
      courseDays: '7',
    });
    expect(withRegimen).toMatchObject({
      regimen: {
        intakeAmountLabel: '半粒',
        mealTiming: 'AFTER_MEAL',
        timesOfDay: ['08:00', '20:00'],
        startDate: '2026-12-25',
        courseDays: 7,
      },
    });

    const invalid = validateMedicationFields(fields, undefined, {
      intakeAmountLabel: '', mealTiming: '', timesOfDay: ['25:00'], startDate: 'bad', courseDays: '0',
    });
    expect(invalid).toMatchObject({
      errors: {
        timesOfDay: expect.any(String),
        startDate: expect.any(String),
        courseDays: expect.any(String),
      },
    });
  });
});
