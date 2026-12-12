import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ConfirmedMedicationSchema, ExtractionDraftSchema, DoseUnitSchema, type ConfirmedMedication, type Dose, type ExtractionDraft } from '@takepill/shared';

type MedicationDetails = Pick<ConfirmedMedication, 'specification' | 'route'>;

export interface MedicationEditorProps {
  draft: ExtractionDraft;
  details?: MedicationDetails;
  onConfirm: (draft: ExtractionDraft, details?: MedicationDetails) => void | Promise<void>;
  /** The submit button caption. */
  label?: string;
}

type IngredientFields = {
  labelName: string;
  inn: string;
  rxcui: string;
  amount: string;
  unit: Dose['unit'] | '';
};
type IngredientRow = IngredientFields & { id: number };
type FieldErrors = Record<string, string>;
const emptyIngredient: IngredientFields = { labelName: '', inn: '', rxcui: '', amount: '', unit: '' };
const unitLabels: Record<Dose['unit'], string> = {
  ng: '纳克 (ng)', mcg: '微克 (mcg)', mg: '毫克 (mg)', g: '克 (g)', kg: '千克 (kg)',
  mL: '毫升 (mL)', L: '升 (L)', IU: '国际单位 (IU)', mmol: '毫摩尔 (mmol)', mEq: '毫当量 (mEq)',
  unit: '单位', tablet: '片', capsule: '粒', drop: '滴', sachet: '袋',
};
const numberText = /^\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const optionalText = (value: string) => value.trim() || null;

function positiveNumber(value: string): number | null {
  const text = value.trim();
  const parsed = Number(text);
  return numberText.test(text) && Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

const rowField = (id: number, field: keyof IngredientFields) => `ingredient-${id}-${field}`;

type MedicationFields = Pick<ExtractionDraft, 'category'> & {
  productName: string;
  chineseGenericName: string;
  frequency: ExtractionDraft['frequency']['kind'];
  dailyFrequency: string;
  maxFrequency: string;
  contraindicationExcerpts: string[];
  ingredients: IngredientRow[];
};

type Validation = { draft: ExtractionDraft; details?: MedicationDetails } | { errors: FieldErrors; formError?: string };

/** Translates form values without guessing missing amounts, frequencies, or identifiers. */
export function validateMedicationFields({
  productName, chineseGenericName, category, frequency, dailyFrequency, maxFrequency, contraindicationExcerpts, ingredients,
}: MedicationFields, details?: MedicationDetails): Validation {
  const errors: FieldErrors = {};
  const nextDetails: MedicationDetails = {};
  for (const field of ['specification', 'route'] as const) {
    const value = details?.[field]?.trim();
    if (!value) continue;
    if (ConfirmedMedicationSchema.shape[field].safeParse(value).success) nextDetails[field] = value;
    else errors[field] = field === 'specification' ? '规格不能超过 500 个字符。' : '给药途径不能超过 100 个字符。';
  }
  const nextProductName = optionalText(productName);
  const nextGenericName = optionalText(chineseGenericName);
  const nextIngredients = ingredients.map(({ id, labelName, inn, rxcui, amount, unit }) => {
    const identity = { labelName: optionalText(labelName), inn: optionalText(inn), rxcui: optionalText(rxcui) };
    if (Object.values(identity).every((value) => value === null)) {
      errors[rowField(id, 'labelName')] = '请填写成分名称、英文通用名或 RxCUI，或移除此项。';
    }
    const parsedAmount = positiveNumber(amount);
    if (amount.trim() && parsedAmount === null) {
      errors[rowField(id, 'amount')] = '单次剂量必须是大于 0 的数字。';
    } else if (unit && parsedAmount === null) {
      errors[rowField(id, 'amount')] = '请填写单次剂量，或清除剂量单位。';
    } else if (parsedAmount !== null && !unit) {
      errors[rowField(id, 'unit')] = '请为单次剂量选择单位。';
    }
    return { ...identity, dosePerIntake: unit && parsedAmount !== null ? { amount: parsedAmount, unit } : null };
  });
  if (!nextProductName && !nextGenericName && !nextIngredients.length) {
    errors.productName = '请填写商品名、中文通用名或至少一项活性成分。';
  }
  const dosesPerDay = frequency === 'DAILY' ? positiveNumber(dailyFrequency) : null;
  const maxDosesPerDay = frequency === 'AS_NEEDED' ? positiveNumber(maxFrequency) : null;
  if (frequency === 'DAILY' && dosesPerDay === null) {
    errors.dailyFrequency = '请填写大于 0 的每日次数；不清楚时请选择“不清楚”。';
  }
  if (frequency === 'AS_NEEDED' && maxFrequency.trim() && maxDosesPerDay === null) {
    errors.maxFrequency = '每日最多次数必须大于 0；不清楚时可留空。';
  }

  const parsed = ExtractionDraftSchema.safeParse({
    productName: nextProductName,
    chineseGenericName: nextGenericName,
    category,
    frequency: frequency === 'DAILY' ? { kind: frequency, dosesPerDay }
      : frequency === 'AS_NEEDED' ? { kind: frequency, maxDosesPerDay } : { kind: frequency },
    ingredients: nextIngredients,
    contraindicationExcerpts,
  });
  let formError: string | undefined;
  if (!parsed.success) {
    for (const { path } of parsed.error.issues) {
      const [section, index, field] = path;
      const row = section === 'ingredients' && typeof index === 'number' ? ingredients[index] : undefined;
      if (row && field === 'inn') errors[rowField(row.id, 'inn')] = '请填写英文通用名；中文成分名称可填在标签名称中。';
      else if (row && field === 'rxcui') errors[rowField(row.id, 'rxcui')] = 'RxCUI 应为不以 0 开头的数字；不清楚时可留空。';
      else if (section !== 'frequency') formError = '用药信息格式有误，请核对表单后重试。';
    }
  }
  if (!parsed.success || Object.keys(errors).length) return { errors, formError };
  return Object.keys(nextDetails).length ? { draft: parsed.data, details: nextDetails } : { draft: parsed.data };
}

function Field({ title, id, error, render }: {
  title: ReactNode;
  id: string;
  error?: string;
  render: (props: { id: string; 'aria-invalid'?: true; 'aria-describedby'?: string }) => ReactNode;
}) {
  const errorId = `${id}-error`;
  return (
    <div className="medication-editor-field">
      <label htmlFor={id}>{title}</label>
      {render({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': error ? errorId : undefined })}
      {error && <span id={errorId} className="medication-editor-error">{error}</span>}
    </div>
  );
}

export function MedicationEditor(props: MedicationEditorProps) {
  // A new source draft is a fresh confirmation session. Equivalent prop values keep local edits.
  const key = JSON.stringify([props.draft, props.details?.specification ?? '', props.details?.route ?? '']);
  return <MedicationForm key={key} {...props} />;
}

function MedicationForm({ draft, details, onConfirm, label = '确认用药信息' }: MedicationEditorProps) {
  const prefix = useId();
  const form = useRef<HTMLFormElement>(null);
  const focusAfterRender = useRef<string | null>(null);
  const submission = useRef(false);
  const nextIngredientId = useRef(draft.ingredients.length);
  const [productName, setProductName] = useState(draft.productName ?? '');
  const [chineseGenericName, setChineseGenericName] = useState(draft.chineseGenericName ?? '');
  const [specification, setSpecification] = useState(details?.specification ?? '');
  const [route, setRoute] = useState(details?.route ?? '');
  const [category, setCategory] = useState(draft.category);
  const [frequency, setFrequency] = useState(draft.frequency.kind);
  const [dailyFrequency, setDailyFrequency] = useState(draft.frequency.kind === 'DAILY' ? String(draft.frequency.dosesPerDay) : '');
  const [maxFrequency, setMaxFrequency] = useState(draft.frequency.kind === 'AS_NEEDED' && draft.frequency.maxDosesPerDay !== null ? String(draft.frequency.maxDosesPerDay) : '');
  const [excerpts, setExcerpts] = useState(draft.contraindicationExcerpts.join('\n'));
  const [ingredients, setIngredients] = useState<IngredientRow[]>(() => draft.ingredients.map((ingredient, id) => ({
    id,
    labelName: ingredient.labelName ?? '',
    inn: ingredient.inn ?? '',
    rxcui: ingredient.rxcui ?? '',
    amount: ingredient.dosePerIntake ? String(ingredient.dosePerIntake.amount) : '',
    unit: ingredient.dosePerIntake?.unit ?? '',
  })));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState('');
  const [pending, setPending] = useState(false);

  const fieldId = (name: string) => `${prefix}-${name}`;

  useEffect(() => {
    const target = focusAfterRender.current;
    if (target === null) return;
    focusAfterRender.current = null;
    const node = target === 'invalid'
      ? form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
      : form.current?.ownerDocument.getElementById(`${prefix}-${target}`);
    node?.focus();
  }, [errors, ingredients, prefix]);

  const clearErrors = (...fields: string[]) => {
    setSubmitError('');
    setErrors((previous) => {
      if (!fields.some((field) => previous[field] !== undefined)) return previous;
      const remaining = { ...previous };
      for (const field of fields) delete remaining[field];
      return remaining;
    });
  };

  const editIngredient = <K extends keyof IngredientFields>(id: number, key: K, value: IngredientFields[K]) => {
    setIngredients((previous) => previous.map((row) => row.id === id ? { ...row, [key]: value } : row));
    if (key === 'amount' || key === 'unit') {
      clearErrors(rowField(id, 'amount'), rowField(id, 'unit'));
    } else {
      clearErrors('productName', rowField(id, 'labelName'), rowField(id, key));
    }
  };

  const addIngredient = () => {
    const id = nextIngredientId.current++;
    focusAfterRender.current = rowField(id, 'labelName');
    setIngredients((previous) => [...previous, { id, ...emptyIngredient }]);
    clearErrors();
  };

  const removeIngredient = (id: number, index: number) => {
    const neighbor = ingredients[index + 1] ?? ingredients[index - 1];
    focusAfterRender.current = neighbor ? rowField(neighbor.id, 'labelName') : 'add-ingredient';
    setIngredients((previous) => previous.filter((row) => row.id !== id));
    clearErrors(...(Object.keys(emptyIngredient) as Array<keyof IngredientFields>).map((key) => rowField(id, key)));
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submission.current) return;
    setSubmitError('');

    const result = validateMedicationFields({
      productName, chineseGenericName, category, frequency, dailyFrequency, maxFrequency, ingredients,
      contraindicationExcerpts: excerpts === draft.contraindicationExcerpts.join('\n')
        ? draft.contraindicationExcerpts : excerpts.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
    }, { specification, route });
    if ('errors' in result) {
      if (Object.keys(result.errors).length > 0) focusAfterRender.current = 'invalid';
      setErrors(result.errors);
      setSubmitError(result.formError ?? '');
      return;
    }
    setErrors({});
    submission.current = true;
    setPending(true);
    try {
      await onConfirm(result.draft, result.details);
    } catch {
      setSubmitError('暂时无法确认用药信息。已保留本次填写，请重试。');
    } finally {
      submission.current = false;
      setPending(false);
    }
  };

  return (
    <form ref={form} className="medication-editor" onSubmit={(event) => { void submit(event); }} noValidate>
      <fieldset disabled={pending} className="medication-editor-fields">
        <legend className="sr-only">用药信息</legend>
        <div className="form-grid">
          <Field title="商品名" id={fieldId('productName')} error={errors.productName} render={(props) => (
            <input {...props} value={productName} onChange={(event) => { setProductName(event.target.value); clearErrors('productName'); }} />
          )} />
          <Field title="中文通用名" id={fieldId('chineseGenericName')} render={(props) => (
            <input {...props} value={chineseGenericName} onChange={(event) => { setChineseGenericName(event.target.value); clearErrors('productName'); }} />
          )} />
          <Field title="规格（可留空）" id={fieldId('specification')} error={errors.specification} render={(props) => (
            <input {...props} value={specification} onChange={(event) => { setSpecification(event.target.value); clearErrors('specification'); }} />
          )} />
          <Field title="给药途径（可留空）" id={fieldId('route')} error={errors.route} render={(props) => (
            <input {...props} value={route} onChange={(event) => { setRoute(event.target.value); clearErrors('route'); }} />
          )} />
          <Field title="类型" id={fieldId('category')} render={(props) => (
            <select {...props} value={category} onChange={(event) => { setCategory(event.target.value as ExtractionDraft['category']); clearErrors(); }}>
              <option value="UNKNOWN">不清楚</option>
              <option value="MEDICATION">药品</option>
              <option value="SUPPLEMENT">保健品 / 补充剂</option>
            </select>
          )} />
          <Field title="服用频率" id={fieldId('frequency')} render={(props) => (
            <select {...props} value={frequency} onChange={(event) => {
              setFrequency(event.target.value as ExtractionDraft['frequency']['kind']);
              clearErrors('dailyFrequency', 'maxFrequency');
            }}>
              <option value="UNKNOWN">不清楚</option>
              <option value="DAILY">每天服用</option>
              <option value="AS_NEEDED">按需服用</option>
            </select>
          )} />
          {frequency === 'DAILY' && <Field title="每日服用次数" id={fieldId('dailyFrequency')} error={errors.dailyFrequency} render={(props) => (
            <input {...props} inputMode="decimal" value={dailyFrequency} onChange={(event) => { setDailyFrequency(event.target.value); clearErrors('dailyFrequency'); }} />
          )} />}
          {frequency === 'AS_NEEDED' && <Field title="每日最多服用次数（可留空）" id={fieldId('maxFrequency')} error={errors.maxFrequency} render={(props) => (
            <input {...props} inputMode="decimal" value={maxFrequency} onChange={(event) => { setMaxFrequency(event.target.value); clearErrors('maxFrequency'); }} />
          )} />}
        </div>
        <fieldset className="medication-editor-ingredients">
          <legend>活性成分</legend>
          {ingredients.map((row, index) => (
            <fieldset className="medication-editor-ingredient" key={row.id}>
              <legend>成分 {index + 1}</legend>
              <div className="form-grid">
                {([
                  ['labelName', '标签上的成分名'], ['inn', '英文通用名（INN）'], ['rxcui', '成分编号（RxCUI）'], ['amount', '单次剂量'],
                ] as const).map(([key, title]) => (
                  <Field key={key} title={title} id={fieldId(rowField(row.id, key))} error={errors[rowField(row.id, key)]} render={(props) => (
                    <input {...props} inputMode={key === 'amount' ? 'decimal' : key === 'rxcui' ? 'numeric' : undefined}
                      value={row[key]} onChange={(event) => editIngredient(row.id, key, event.target.value)} />
                  )} />
                ))}
                <Field title="剂量单位" id={fieldId(rowField(row.id, 'unit'))} error={errors[rowField(row.id, 'unit')]} render={(props) => (
                  <select {...props} value={row.unit} onChange={(event) => editIngredient(row.id, 'unit', event.target.value as IngredientFields['unit'])}>
                    <option value="">未填写</option>
                    {DoseUnitSchema.options.map((unit) => <option key={unit} value={unit}>{unitLabels[unit]}</option>)}
                  </select>
                )} />
              </div>
              <div className="medication-editor-ingredient-actions">
                <button type="button" className="button button-secondary" aria-label={`移除成分 ${index + 1}`}
                  onClick={() => removeIngredient(row.id, index)}>移除</button>
              </div>
            </fieldset>
          ))}
          <div className="medication-editor-ingredient-actions">
            <button id={fieldId('add-ingredient')} type="button" className="button button-secondary" onClick={addIngredient}>添加成分</button>
          </div>
        </fieldset>
        <Field title="说明书禁忌摘录（每行一条，可留空）" id={fieldId('excerpts')} render={(props) => (
          <textarea {...props} value={excerpts} rows={3} onChange={(event) => { setExcerpts(event.target.value); clearErrors(); }} />
        )} />
      </fieldset>
      {submitError && <p className="medication-editor-error" role="alert">{submitError}</p>}
      <div className="medication-editor-actions" aria-live="polite">
        <button type="submit" className="button button-primary" disabled={pending}>{pending ? '正在确认…' : label}</button>
      </div>
    </form>
  );
}
