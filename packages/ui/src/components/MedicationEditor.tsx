import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  ConfirmedMedicationSchema,
  DoseUnitSchema,
  ExtractionDraftSchema,
  MedicationRegimenSchema,
  type ConfirmedMedication,
  type Dose,
  type ExtractionDraft,
  type IngredientProvenance,
  type MealTiming,
  type MedicationRegimen,
} from '@takepill/shared';
import { PROVENANCE_LABELS } from './ProvenanceBadge';

type MedicationDetails = Pick<ConfirmedMedication, 'specification' | 'route'>;

export interface RegimenFields {
  intakeAmountLabel: string;
  mealTiming: MealTiming | '';
  timesOfDay: string[];
  startDate: string;
  courseDays: string;
}

export interface MedicationEditorProps {
  draft: ExtractionDraft;
  details?: MedicationDetails;
  regimen?: MedicationRegimen;
  expiryDate?: string | null;
  onConfirm: (draft: ExtractionDraft, details?: MedicationDetails, regimen?: MedicationRegimen, expiryDate?: string | null) => void | Promise<void>;
  /** The submit button caption. */
  label?: string;
}

const INTAKE_PRESETS = ['半粒', '1粒', '2粒', '半片', '1片', '1袋'] as const;
const TIME_PRESETS = [
  { label: '早 08:00', value: '08:00' },
  { label: '中 12:00', value: '12:00' },
  { label: '晚 18:00', value: '18:00' },
  { label: '睡前 22:00', value: '22:00' },
] as const;
const COURSE_PRESETS = [3, 5, 7, 14, 30] as const;
const MEAL_OPTIONS: readonly { value: MealTiming; label: string }[] = [
  { value: 'BEFORE_MEAL', label: '饭前' },
  { value: 'AFTER_MEAL', label: '饭后' },
  { value: 'WITH_MEAL', label: '随餐' },
  { value: 'EMPTY_STOMACH', label: '空腹' },
  { value: 'BEDTIME', label: '睡前' },
  { value: 'ANYTIME', label: '饭前饭后不限' },
];

type IngredientFields = {
  labelName: string;
  inn: string;
  rxcui: string;
  amount: string;
  unit: Dose['unit'] | '';
  provenance?: IngredientProvenance | '';
  labelMaxAmount?: string;
  labelMaxUnit?: Dose['unit'] | '';
};
type IngredientRow = IngredientFields & { id: number };
type FieldErrors = Record<string, string>;
const emptyIngredient: IngredientFields = { labelName: '', inn: '', rxcui: '', amount: '', unit: '', provenance: '', labelMaxAmount: '', labelMaxUnit: '' };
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
  expiryDate?: string;
};

type Validation = { draft: ExtractionDraft; details?: MedicationDetails; regimen?: MedicationRegimen } | { errors: FieldErrors; formError?: string };

/** Translates form values without guessing missing amounts, frequencies, or identifiers. */
export function validateMedicationFields({
  productName, chineseGenericName, category, frequency, dailyFrequency, maxFrequency, contraindicationExcerpts, ingredients, expiryDate,
}: MedicationFields, details?: MedicationDetails, regimen?: RegimenFields): Validation {
  const errors: FieldErrors = {};
  const nextDetails: MedicationDetails = {};
  for (const field of ['specification', 'route'] as const) {
    const value = details?.[field]?.trim();
    if (!value) continue;
    if (ConfirmedMedicationSchema.shape[field].safeParse(value).success) nextDetails[field] = value;
    else errors[field] = field === 'specification' ? '规格不能超过 500 个字符。' : '给药途径不能超过 100 个字符。';
  }

  let nextRegimen: MedicationRegimen | undefined;
  if (regimen) {
    const intakeLabel = regimen.intakeAmountLabel.trim();
    const mealTiming = regimen.mealTiming;
    const times = [...new Set(regimen.timesOfDay.map((t) => t.trim()).filter(Boolean))].sort();
    const startDate = regimen.startDate.trim();
    const courseDaysText = regimen.courseDays.trim();

    if (intakeLabel.length > 40) {
      errors.intakeAmountLabel = '每次用量说明不能超过 40 个字符。';
    }
    if (times.some((t) => !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t))) {
      errors.timesOfDay = '服药时间格式需为 HH:MM，例如 08:00。';
    } else if (times.length > 8) {
      errors.timesOfDay = '每天最多设置 8 个具体服药时间点。';
    }
    if (startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      errors.startDate = '开始日期格式需为 YYYY-MM-DD。';
    }
    let courseDaysNum: number | undefined;
    if (courseDaysText) {
      const parsedDays = Number(courseDaysText);
      if (!/^\d+$/.test(courseDaysText) || !Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 3650) {
        errors.courseDays = '疗程天数需为 1 到 3650 之间的整数；长期在用可留空。';
      } else {
        courseDaysNum = parsedDays;
      }
    }

    const candidate: Record<string, unknown> = {
      ...(intakeLabel ? { intakeAmountLabel: intakeLabel } : {}),
      ...(mealTiming ? { mealTiming } : {}),
      ...(times.length > 0 ? { timesOfDay: times } : {}),
      ...(startDate ? { startDate } : {}),
      ...(courseDaysNum !== undefined ? { courseDays: courseDaysNum } : {}),
    };
    if (Object.keys(candidate).length > 0 && !errors.intakeAmountLabel && !errors.timesOfDay && !errors.startDate && !errors.courseDays) {
      const parsedRegimen = MedicationRegimenSchema.safeParse(candidate);
      if (parsedRegimen.success) nextRegimen = parsedRegimen.data;
      else errors.intakeAmountLabel = '服用日程信息格式有误，请核对后重试。';
    }
  }

  const nextProductName = optionalText(productName);
  const nextGenericName = optionalText(chineseGenericName);
  const nextIngredients = ingredients.map(({ id, labelName, inn, rxcui, amount, unit, provenance, labelMaxAmount, labelMaxUnit }) => {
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
    const maxAmountText = labelMaxAmount?.trim() ?? '';
    const maxUnit = labelMaxUnit ?? '';
    const parsedMaxAmount = positiveNumber(maxAmountText);
    if (maxAmountText && parsedMaxAmount === null) {
      errors[rowField(id, 'labelMaxAmount')] = '说明书每日上限必须是大于 0 的数字。';
    } else if (maxUnit && parsedMaxAmount === null) {
      errors[rowField(id, 'labelMaxAmount')] = '请填写说明书每日上限数值，或清除单位。';
    } else if (parsedMaxAmount !== null && !maxUnit) {
      errors[rowField(id, 'labelMaxUnit')] = '请为说明书每日上限选择单位。';
    }
    return {
      ...identity,
      dosePerIntake: unit && parsedAmount !== null ? { amount: parsedAmount, unit } : null,
      ...(provenance ? { provenance } : {}),
      ...(maxUnit && parsedMaxAmount !== null ? {
        labelMaxDailyDose: {
          dose: { amount: parsedMaxAmount, unit: maxUnit },
          provenance: provenance || 'PACKAGE_INSERT_PHOTO',
        },
      } : {}),
    };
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

  const trimmedExpiry = expiryDate?.trim() ?? '';
  if (trimmedExpiry && !/^\d{4}-\d{2}-\d{2}$/.test(trimmedExpiry)) {
    errors.expiryDate = '有效期格式需为 YYYY-MM-DD。';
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
  return {
    draft: parsed.data,
    ...(Object.keys(nextDetails).length ? { details: nextDetails } : {}),
    ...(nextRegimen ? { regimen: nextRegimen } : {}),
  };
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

export function formatMedicationSubmitError(cause: unknown): string {
  const detail = cause instanceof Error && cause.message.trim() ? `（${cause.message.trim().slice(0, 120)}）` : '';
  return `暂时无法确认用药信息${detail}。已保留本次填写，请重试。`;
}

export function MedicationEditor(props: MedicationEditorProps) {
  // A new source draft is a fresh confirmation session. Equivalent prop values keep local edits.
  const key = JSON.stringify([props.draft, props.details?.specification ?? '', props.details?.route ?? '', props.regimen ?? null]);
  return <MedicationForm key={key} {...props} />;
}

function MedicationForm({ draft, details, regimen, expiryDate: initialExpiry, onConfirm, label = '确认用药信息' }: MedicationEditorProps) {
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
  const [intakeAmountLabel, setIntakeAmountLabel] = useState(regimen?.intakeAmountLabel ?? '');
  const [mealTiming, setMealTiming] = useState<MealTiming | ''>(regimen?.mealTiming ?? '');
  const [timesOfDay, setTimesOfDay] = useState<string[]>(() => regimen?.timesOfDay ? [...regimen.timesOfDay] : []);
  const [customTime, setCustomTime] = useState('09:00');
  const [startDate, setStartDate] = useState(regimen?.startDate ?? '');
  const [courseDays, setCourseDays] = useState(regimen?.courseDays ? String(regimen.courseDays) : '');
  const [expiryDate, setExpiryDate] = useState(initialExpiry ?? '');
  const [ingredients, setIngredients] = useState<IngredientRow[]>(() => draft.ingredients.map((ingredient, id) => ({
    id,
    labelName: ingredient.labelName ?? '',
    inn: ingredient.inn ?? '',
    rxcui: ingredient.rxcui ?? '',
    amount: ingredient.dosePerIntake ? String(ingredient.dosePerIntake.amount) : '',
    unit: ingredient.dosePerIntake?.unit ?? '',
    provenance: ingredient.provenance ?? '',
    labelMaxAmount: ingredient.labelMaxDailyDose ? String(ingredient.labelMaxDailyDose.dose.amount) : '',
    labelMaxUnit: ingredient.labelMaxDailyDose?.dose.unit ?? '',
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

  const toggleTimePreset = (value: string) => {
    clearErrors('timesOfDay');
    setTimesOfDay((previous) => (
      previous.includes(value)
        ? previous.filter((item) => item !== value)
        : [...previous, value].sort()
    ));
  };

  const addCustomTime = () => {
    const value = customTime.trim();
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return;
    clearErrors('timesOfDay');
    setTimesOfDay((previous) => (previous.includes(value) ? previous : [...previous, value].sort()));
  };

  const editIngredient = <K extends keyof IngredientFields>(id: number, key: K, value: IngredientFields[K]) => {
    setIngredients((previous) => previous.map((row) => row.id === id ? { ...row, [key]: value } : row));
    if (key === 'amount' || key === 'unit') {
      clearErrors(rowField(id, 'amount'), rowField(id, 'unit'));
    } else if (key === 'labelMaxAmount' || key === 'labelMaxUnit') {
      clearErrors(rowField(id, 'labelMaxAmount'), rowField(id, 'labelMaxUnit'));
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

    const result = validateMedicationFields(
      {
        productName, chineseGenericName, category, frequency, dailyFrequency, maxFrequency, ingredients, expiryDate,
        contraindicationExcerpts: excerpts === draft.contraindicationExcerpts.join('\n')
          ? draft.contraindicationExcerpts : excerpts.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
      },
      { specification, route },
      { intakeAmountLabel, mealTiming, timesOfDay, startDate, courseDays },
    );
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
      await onConfirm(result.draft, result.details, result.regimen, expiryDate.trim() || undefined);
    } catch (cause) {
      setSubmitError(formatMedicationSubmitError(cause));
    } finally {
      submission.current = false;
      setPending(false);
    }
  };

  const hasMoreDetails = Boolean(
    details?.specification || details?.route || draft.chineseGenericName || draft.contraindicationExcerpts.length > 0
    || errors.specification || errors.route,
  );

  return (
    <form ref={form} className="medication-editor" onSubmit={(event) => { void submit(event); }} noValidate>
      <fieldset disabled={pending} className="medication-editor-fields">
        <legend className="sr-only">用药信息</legend>
        <div className="form-grid">
          <Field title="药名（商品名）" id={fieldId('productName')} error={errors.productName} render={(props) => (
            <input {...props} placeholder="例如：阿莫西林胶囊" value={productName} onChange={(event) => { setProductName(event.target.value); clearErrors('productName'); }} />
          )} />
          <Field title="饭前饭后" id={fieldId('mealTiming')} render={(props) => (
            <select {...props} value={mealTiming} onChange={(event) => setMealTiming(event.target.value as MealTiming | '')}>
              <option value="">未指定</option>
              {MEAL_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          )} />
          <Field title="每次吃多少（如 半粒 / 1片 / 1袋）" id={fieldId('intakeAmountLabel')} error={errors.intakeAmountLabel} render={(props) => (
            <div className="editor-field-stack">
              <input {...props} placeholder="例如：半粒" value={intakeAmountLabel} onChange={(event) => { setIntakeAmountLabel(event.target.value); clearErrors('intakeAmountLabel'); }} />
              <div className="editor-quick-chips" role="group" aria-label="快捷用量">
                {INTAKE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="editor-chip"
                    aria-pressed={intakeAmountLabel === preset}
                    onClick={() => { setIntakeAmountLabel(preset); clearErrors('intakeAmountLabel'); }}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>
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
          <legend>具体服药时间（选填）</legend>
          <div className="editor-quick-chips" role="group" aria-label="常用服药时间">
            {TIME_PRESETS.map((preset) => (
              <button
                key={preset.value}
                type="button"
                className="editor-chip"
                aria-pressed={timesOfDay.includes(preset.value)}
                onClick={() => toggleTimePreset(preset.value)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <div className="editor-custom-time-row">
            <input
              type="time"
              aria-label="自定义服药时间"
              value={customTime}
              onChange={(event) => setCustomTime(event.target.value)}
            />
            <button type="button" className="button button-secondary" onClick={addCustomTime}>添加时间点</button>
          </div>
          {timesOfDay.length > 0 && (
            <div className="editor-time-tags" aria-label="已选时间点">
              {timesOfDay.map((time) => (
                <button
                  key={time}
                  type="button"
                  className="editor-chip"
                  aria-label={`移除时间 ${time}`}
                  onClick={() => toggleTimePreset(time)}
                >
                  {time} ×
                </button>
              ))}
            </div>
          )}
          {errors.timesOfDay && <span className="medication-editor-error">{errors.timesOfDay}</span>}
        </fieldset>

        <fieldset className="medication-editor-ingredients">
          <legend>疗程与开始日期（选填）</legend>
          <div className="form-grid">
            <Field title="开始日期" id={fieldId('startDate')} error={errors.startDate} render={(props) => (
              <input {...props} type="date" value={startDate} onChange={(event) => { setStartDate(event.target.value); clearErrors('startDate'); }} />
            )} />
            <Field title="有效期至（选填）" id={fieldId('expiryDate')} error={errors.expiryDate} render={(props) => (
              <input {...props} type="date" value={expiryDate} onChange={(event) => { setExpiryDate(event.target.value); clearErrors('expiryDate'); }} />
            )} />
            <Field title="吃几天（留空表示长期）" id={fieldId('courseDays')} error={errors.courseDays} render={(props) => (
              <div className="editor-field-stack">
                <input {...props} inputMode="numeric" placeholder="例如：7" value={courseDays} onChange={(event) => { setCourseDays(event.target.value); clearErrors('courseDays'); }} />
                <div className="editor-quick-chips" role="group" aria-label="常用疗程天数">
                  {COURSE_PRESETS.map((days) => (
                    <button
                      key={days}
                      type="button"
                      className="editor-chip"
                      aria-pressed={courseDays === String(days)}
                      onClick={() => { setCourseDays(String(days)); clearErrors('courseDays'); }}
                    >
                      {days}天
                    </button>
                  ))}
                  <button
                    type="button"
                    className="editor-chip"
                    aria-pressed={courseDays === ''}
                    onClick={() => { setCourseDays(''); clearErrors('courseDays'); }}
                  >
                    长期在用
                  </button>
                </div>
              </div>
            )} />
          </div>
        </fieldset>

        <fieldset className="medication-editor-ingredients">
          <legend>活性成分（选填，填中文即可）</legend>
          {ingredients.map((row, index) => {
            const hasAdvancedIng = Boolean(
              row.inn || row.rxcui || row.provenance || row.labelMaxAmount || row.labelMaxUnit
              || errors[rowField(row.id, 'inn')] || errors[rowField(row.id, 'rxcui')]
              || errors[rowField(row.id, 'labelMaxAmount')] || errors[rowField(row.id, 'labelMaxUnit')],
            );
            return (
              <fieldset className="medication-editor-ingredient" key={row.id}>
                <legend>成分 {index + 1}</legend>
                <div className="form-grid">
                  <Field title="标签上的成分名" id={fieldId(rowField(row.id, 'labelName'))} error={errors[rowField(row.id, 'labelName')]} render={(props) => (
                    <input {...props} placeholder="例如：对乙酰氨基酚" value={row.labelName} onChange={(event) => editIngredient(row.id, 'labelName', event.target.value)} />
                  )} />
                  <Field title="单次剂量" id={fieldId(rowField(row.id, 'amount'))} error={errors[rowField(row.id, 'amount')]} render={(props) => (
                    <input {...props} inputMode="decimal" value={row.amount} onChange={(event) => editIngredient(row.id, 'amount', event.target.value)} />
                  )} />
                  <Field title="剂量单位" id={fieldId(rowField(row.id, 'unit'))} error={errors[rowField(row.id, 'unit')]} render={(props) => (
                    <select {...props} value={row.unit} onChange={(event) => editIngredient(row.id, 'unit', event.target.value as IngredientFields['unit'])}>
                      <option value="">未填写</option>
                      {DoseUnitSchema.options.map((unit) => <option key={unit} value={unit}>{unitLabels[unit]}</option>)}
                    </select>
                  )} />
                </div>
                <details className="pc-details editor-advanced-details" open={hasAdvancedIng ? true : undefined}>
                  <summary>专业成分字段（选填，不懂可不填）</summary>
                  <div className="form-grid">
                    {([
                      ['inn', '英文通用名（INN）'], ['rxcui', '成分编号（RxCUI）'],
                    ] as const).map(([key, title]) => (
                      <Field key={key} title={title} id={fieldId(rowField(row.id, key))} error={errors[rowField(row.id, key)]} render={(props) => (
                        <input {...props} inputMode={key === 'rxcui' ? 'numeric' : undefined}
                          value={row[key]} onChange={(event) => editIngredient(row.id, key, event.target.value)} />
                      )} />
                    ))}
                    <Field title="成分来源（可留空）" id={fieldId(rowField(row.id, 'provenance'))} render={(props) => (
                      <select {...props} value={row.provenance ?? ''} onChange={(event) => editIngredient(row.id, 'provenance', event.target.value as IngredientProvenance | '')}>
                        <option value="">未指定</option>
                        <option value="PACKAGE_INSERT_PHOTO">{PROVENANCE_LABELS.PACKAGE_INSERT_PHOTO}</option>
                        <option value="COMMERCIAL_DB">{PROVENANCE_LABELS.COMMERCIAL_DB}</option>
                        <option value="MODEL_MEMORY">{PROVENANCE_LABELS.MODEL_MEMORY}</option>
                        <option value="USER_VERBAL">{PROVENANCE_LABELS.USER_VERBAL}</option>
                      </select>
                    )} />
                    <Field title="说明书每日上限（可留空）" id={fieldId(rowField(row.id, 'labelMaxAmount'))} error={errors[rowField(row.id, 'labelMaxAmount')]} render={(props) => (
                      <input {...props} inputMode="decimal" value={row.labelMaxAmount ?? ''} onChange={(event) => editIngredient(row.id, 'labelMaxAmount', event.target.value)} />
                    )} />
                    <Field title="上限单位（可留空）" id={fieldId(rowField(row.id, 'labelMaxUnit'))} error={errors[rowField(row.id, 'labelMaxUnit')]} render={(props) => (
                      <select {...props} value={row.labelMaxUnit ?? ''} onChange={(event) => editIngredient(row.id, 'labelMaxUnit', event.target.value as Dose['unit'] | '')}>
                        <option value="">未填写</option>
                        {DoseUnitSchema.options.map((unit) => <option key={unit} value={unit}>{unitLabels[unit]}</option>)}
                      </select>
                    )} />
                  </div>
                </details>
                <div className="medication-editor-ingredient-actions">
                  <button type="button" className="button button-secondary" aria-label={`移除成分 ${index + 1}`}
                    onClick={() => removeIngredient(row.id, index)}>移除</button>
                </div>
              </fieldset>
            );
          })}
          <div className="medication-editor-ingredient-actions">
            <button id={fieldId('add-ingredient')} type="button" className="button button-secondary" onClick={addIngredient}>添加成分</button>
          </div>
        </fieldset>

        <details className="pc-details editor-advanced-details" open={hasMoreDetails ? true : undefined}>
          <summary>更多药品信息（选填）</summary>
          <div className="form-grid">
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
          </div>
          <Field title="说明书禁忌摘录（每行一条，可留空）" id={fieldId('excerpts')} render={(props) => (
            <textarea {...props} value={excerpts} rows={3} onChange={(event) => { setExcerpts(event.target.value); clearErrors(); }} />
          )} />
        </details>
      </fieldset>
      {submitError && <p className="medication-editor-error" role="alert">{submitError}</p>}
      <div className="medication-editor-actions" aria-live="polite">
        <button type="submit" className="button button-primary" disabled={pending}>{pending ? '正在确认…' : label}</button>
      </div>
    </form>
  );
}
