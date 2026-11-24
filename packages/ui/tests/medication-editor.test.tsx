import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ExtractionDraftSchema, type ExtractionDraft } from '@pillclear/shared';
import { MedicationEditor, validateMedicationFields } from '../src/components/MedicationEditor';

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
      }} onConfirm={confirm} label="确认并检查" />,
    );
    expect(markup).toContain('<form ');
    expect(markup).toContain('每日最多服用次数（可留空）');
    expect(markup).toContain('标签上的成分名');
    expect(markup).toContain('value="tablet" selected');
    expect(markup).toContain('确认并检查');
    expect(confirm).not.toHaveBeenCalled();
  });
});
