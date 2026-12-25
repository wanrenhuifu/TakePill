import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Edit3, ShieldCheck, Trash2 } from 'lucide-react';
import type { BoxExtractionDraft, Dose } from '@takepill/shared';

export interface InlineCheckCardProps {
  readonly drafts: readonly BoxExtractionDraft[];
  readonly notes?: readonly string[];
  readonly hasProfile: boolean;
  readonly busy?: boolean;
  readonly onConfirm: (drafts: readonly BoxExtractionDraft[]) => void | Promise<void>;
  readonly onEditFull?: (draft: BoxExtractionDraft, index: number) => void;
  readonly onCancel: () => void;
}

const DOSE_UNITS: readonly Dose['unit'][] = ['mg', 'g', 'mcg', 'mL', 'IU', 'tablet', 'capsule', 'sachet'];

function formatDraftTitle(draft: BoxExtractionDraft): string {
  return draft.productName ?? draft.chineseGenericName ?? draft.ingredients[0]?.labelName ?? draft.ingredients[0]?.inn ?? '待核对药品';
}

function isMissingDetails(draft: BoxExtractionDraft): boolean {
  if (!draft.ingredients.length) return true;
  if (draft.ingredients.some((i) => !i.dosePerIntake)) return true;
  if (draft.frequency.kind === 'UNKNOWN') return true;
  if (draft.frequency.kind === 'AS_NEEDED' && draft.frequency.maxDosesPerDay === null) return true;
  return false;
}

export function InlineCheckCard({
  drafts: initialDrafts,
  notes,
  hasProfile,
  busy = false,
  onConfirm,
  onEditFull,
  onCancel,
}: InlineCheckCardProps) {
  const [items, setItems] = useState<BoxExtractionDraft[]>(() => initialDrafts.map((d) => ({
    ...d,
    ingredients: d.ingredients.map((i) => ({ ...i })),
    contraindicationExcerpts: [...d.contraindicationExcerpts],
  })));
  const [submitting, setSubmitting] = useState(false);

  const anyMissing = items.some(isMissingDetails);

  function updateFrequency(index: number, dosesPerDay: string) {
    const trimmed = dosesPerDay.trim();
    const num = Number(trimmed);
    setItems((prev) => prev.map((item, idx) => {
      if (idx !== index) return item;
      if (!trimmed || !Number.isFinite(num) || num <= 0) {
        return { ...item, frequency: { kind: 'UNKNOWN' } };
      }
      return { ...item, frequency: { kind: 'DAILY', dosesPerDay: num } };
    }));
  }

  function updateIngredientDose(itemIndex: number, ingIndex: number, amountText: string, unit?: Dose['unit']) {
    setItems((prev) => prev.map((item, idx) => {
      if (idx !== itemIndex) return item;
      const ingredients = item.ingredients.map((ing, j) => {
        if (j !== ingIndex) return ing;
        const nextUnit = unit ?? ing.dosePerIntake?.unit ?? 'mg';
        const trimmed = amountText.trim();
        const num = Number(trimmed);
        if (!trimmed || !Number.isFinite(num) || num <= 0) {
          return { ...ing, dosePerIntake: null };
        }
        return { ...ing, dosePerIntake: { amount: num, unit: nextUnit } };
      });
      return { ...item, ingredients };
    }));
  }

  function removeItem(index: number) {
    setItems((prev) => prev.filter((_, idx) => idx !== index));
  }

  async function handleConfirm() {
    if (submitting || busy || items.length === 0) return;
    setSubmitting(true);
    try {
      await onConfirm(items);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="inline-check-card" aria-label="核对药品信息">
      <div className="inline-check-head">
        <span className="inline-check-icon" aria-hidden="true"><ShieldCheck size={18} /></span>
        <div>
          <strong>先核对一下这 {items.length} 盒药的关键信息</strong>
          <small>
            {anyMissing
              ? '标黄项待补全；不清楚也可直接查已知冲突，但不能判断安全。'
              : '确认后立刻用本地 16 万条药库精确核查并流式解读。'}
          </small>
        </div>
      </div>

      {notes && notes.length > 0 && (
        <ul className="inline-check-notes">
          {notes.map((note, idx) => <li key={idx}>{note}</li>)}
        </ul>
      )}

      <ul className="inline-check-list">
        {items.map((item, index) => {
          const missing = isMissingDetails(item);
          const dailyVal = item.frequency.kind === 'DAILY' ? String(item.frequency.dosesPerDay) : '';
          return (
            <li key={`${formatDraftTitle(item)}-${index}`} className="inline-check-item" data-missing={missing ? 'true' : undefined}>
              <div className="inline-check-item-head">
                <strong>{formatDraftTitle(item)}</strong>
                <div className="inline-check-item-actions">
                  {missing ? (
                    <span className="inline-check-pill inline-check-pill-warn">
                      <AlertTriangle size={12} aria-hidden="true" />待补剂量/频次
                    </span>
                  ) : (
                    <span className="inline-check-pill inline-check-pill-ok">
                      <CheckCircle2 size={12} aria-hidden="true" />已齐
                    </span>
                  )}
                  {onEditFull && (
                    <button
                      type="button"
                      className="inline-check-icon-btn"
                      aria-label={`详细编辑 ${formatDraftTitle(item)}`}
                      onClick={() => onEditFull(item, index)}
                    >
                      <Edit3 size={14} aria-hidden="true" />
                    </button>
                  )}
                  {items.length > 1 && (
                    <button
                      type="button"
                      className="inline-check-icon-btn"
                      aria-label={`移除 ${formatDraftTitle(item)}`}
                      onClick={() => removeItem(index)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              {item.contraindicationExcerpts.length > 0 && (
                <p className="inline-check-warning">{item.contraindicationExcerpts[0]}</p>
              )}

              {item.ingredients.length > 0 ? (
                <div className="inline-check-ings">
                  {item.ingredients.map((ing, j) => (
                    <div key={j} className="inline-check-ing-row">
                      <span className="inline-check-ing-name">
                        {ing.labelName ?? ing.inn ?? '成分'}
                        {ing.provenance === 'MODEL_MEMORY' && <em className="inline-check-tag">常见成分参考</em>}
                        {ing.provenance === 'PACKAGE_INSERT_PHOTO' && <em className="inline-check-tag inline-check-tag-verified">盒面识别</em>}
                      </span>
                      <div className="inline-check-dose-inputs">
                        <input
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="any"
                          aria-label={`${ing.labelName ?? ing.inn ?? '成分'}单次剂量`}
                          placeholder="单次"
                          value={ing.dosePerIntake ? String(ing.dosePerIntake.amount) : ''}
                          onChange={(e) => updateIngredientDose(index, j, e.currentTarget.value)}
                        />
                        <select
                          aria-label={`${ing.labelName ?? ing.inn ?? '成分'}剂量单位`}
                          value={ing.dosePerIntake?.unit ?? 'mg'}
                          onChange={(e) => updateIngredientDose(
                            index,
                            j,
                            ing.dosePerIntake ? String(ing.dosePerIntake.amount) : '',
                            e.currentTarget.value as Dose['unit'],
                          )}
                        >
                          {DOSE_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                        </select>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="inline-check-empty-ing">尚未拆出具体活性成分，点右上角铅笔可补充，或拍药盒背面【成份】栏。</p>
              )}

              <div className="inline-check-freq-row">
                <label>
                  <span>每天</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    aria-label={`${formatDraftTitle(item)}每日次数`}
                    placeholder="几次"
                    value={dailyVal}
                    onChange={(e) => updateFrequency(index, e.currentTarget.value)}
                  />
                  <span>次</span>
                </label>
                {item.expiryDate && (
                  <span className="inline-check-expiry">有效期：{item.expiryDate}</span>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {!hasProfile && (
        <p className="inline-check-guest-note">当前未建档，会先排查药物冲突与成人参考上限；人群/过敏核对将标记为未知。</p>
      )}

      <div className="inline-check-actions">
        <button type="button" className="button button-ghost" disabled={submitting || busy} onClick={onCancel}>
          取消
        </button>
        <button type="button" className="button button-primary" disabled={submitting || busy || items.length === 0} onClick={() => void handleConfirm()}>
          {submitting ? '正在查本地药库…' : '核对无误，开始查冲突'}
        </button>
      </div>
    </section>
  );
}
