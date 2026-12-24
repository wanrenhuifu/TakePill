import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  ActionProposalBatchSchema, CalendarScheduleSchema, DoseUnitSchema,
  type ActionProposal, type ActionProposalBatch, type CabinetItem, type Dose, type FamilyProfile,
} from '@takepill/shared';
import { validateMedicationFields } from './MedicationEditor';

export interface ActionProposalCardProps {
  batch: ActionProposalBatch;
  status: 'pending' | 'executed' | 'cancelled';
  onConfirm: (batch: ActionProposalBatch) => Promise<void>;
  onCancel: () => Promise<void>;
  onDownload?: () => void;
  ownerLabel?: string;
  detail?: string;
  targetItems?: readonly CabinetItem[];
  /** Optional follow-up control (e.g. open the cabinet) rendered inside the card footer. */
  footerAction?: ReactNode;
}

type TargetAction = Extract<ActionProposal, { type: 'update_cabinet_item' | 'remove_cabinet_item' }>;
type Values = (field: string) => string;
const doseUnits = Object.fromEntries(DoseUnitSchema.options.map(unit => [unit, unit]));
const categories = { UNKNOWN: '不清楚', MEDICATION: '药品', SUPPLEMENT: '保健品 / 补充剂' };
const frequencyKinds = { UNKNOWN: '不清楚', DAILY: '每天服用', AS_NEEDED: '按需服用' };
const profileStatuses = { YES: '是', NO: '否', UNKNOWN: '不清楚', NOT_APPLICABLE: '不适用' };
const organStatuses = { NORMAL: '正常', IMPAIRED: '异常', UNKNOWN: '不清楚' };
const profileChoices = {
  ageGroup: ['年龄段', { INFANT: '婴儿', CHILD: '儿童', ADOLESCENT: '青少年', ADULT: '成人', OLDER_ADULT: '老年人', UNKNOWN: '不清楚' }],
  sex: ['性别', { FEMALE: '女性', MALE: '男性', INTERSEX: '间性', UNKNOWN: '不清楚' }],
  pregnancy: ['孕期', profileStatuses], breastfeeding: ['哺乳期', profileStatuses],
  liverFunction: ['肝功能', organStatuses], kidneyFunction: ['肾功能', organStatuses],
} as const satisfies { [K in keyof Omit<FamilyProfile, 'id' | 'displayName' | 'allergies' | 'chronicConditions' | 'emergencyContacts'>]: readonly [string, Record<FamilyProfile[K], string>] };
const profileFields = Object.keys(profileChoices) as Array<keyof typeof profileChoices>;
const historyFields = [['allergies', '过敏史'], ['chronicConditions', '慢性病']] as const;
const historyStatuses = { REPORTED: '有记录', NONE_REPORTED: '未报告', UNKNOWN: '不清楚' };
const titleFor = (action: ActionProposal) => {
  switch (action.type) {
    case 'upsert_profile': return action.mode === 'create' ? '创建成员档案' : '更新成员档案';
    case 'add_cabinet_item': return '添加药箱记录';
    case 'update_cabinet_item': return '更新药箱记录';
    case 'remove_cabinet_item': return '移除药箱记录';
    case 'export_ics_schedule': return '导出日历提醒（.ics）';
  }
};
const isTargetAction = (action: ActionProposal): action is TargetAction => action.type === 'update_cabinet_item' || action.type === 'remove_cabinet_item';
const normalizeName = (name: string) => name.normalize('NFKC').trim().toLowerCase();

function describeTarget({ target, member }: TargetAction, items?: readonly CabinetItem[]): { text: string; issue?: string; item?: CabinetItem } {
  const fallback = target.name ?? target.itemId ?? '未指定';
  const unresolved = (reason: string) => ({
    text: fallback,
    issue: `${reason}。请取消并重新提交，明确指定药箱记录；也可取消勾选此项。`,
  });
  if (member.scope === 'created') return unresolved('新建成员没有可编辑的原药箱记录');
  if (!items) return { text: fallback };
  const name = target.name ? normalizeName(target.name) : undefined;
  const candidates = items.filter(item => (!target.itemId || item.id === target.itemId) &&
    (!name || [item.productName, item.chineseGenericName].some(candidate => candidate && normalizeName(candidate) === name)));
  const [item] = candidates;
  if (!item || candidates.length !== 1) return unresolved(candidates.length > 1 ? '有多条同名记录' : '未找到对应记录');
  const label = [...new Set([item.productName, item.chineseGenericName].filter(Boolean))].join(' / ') || fallback;
  return { text: target.itemId && label !== target.itemId ? `${label}（记录编号：${target.itemId}）` : label, item };
}

function Lines({ value }: { value: readonly (string | undefined | false)[] }) {
  return <p className="proposal-summary">{value.filter(Boolean).join('；') || '未填写'}</p>;
}

function Summary({ action, targetLabel }: { action: ActionProposal; targetLabel?: string }) {
  switch (action.type) {
    case 'upsert_profile': return <Lines value={[
      action.profile.displayName, ...profileFields.map(key => {
        const value = action.profile[key];
        const [label, options] = profileChoices[key];
        return value && `${label}：${Object.entries(options).find(([code]) => code === value)?.[1] ?? value}`;
      }), ...historyFields.map(([key, label]) => {
        const history = action.profile[key];
        return history && `${label}：${history.status === 'REPORTED' ? history.entries.join('、') : historyStatuses[history.status]}`;
      }),
    ]} />;
    case 'add_cabinet_item': {
      const { medication } = action;
      const frequency = medication.frequency.kind === 'DAILY' ? `每日 ${medication.frequency.dosesPerDay} 次`
        : medication.frequency.kind === 'AS_NEEDED' && medication.frequency.maxDosesPerDay !== null ? `按需，每日最多 ${medication.frequency.maxDosesPerDay} 次`
          : frequencyKinds[medication.frequency.kind];
      return <Lines value={[medication.productName ?? undefined, medication.chineseGenericName ?? undefined,
        categories[medication.category], `频率：${frequency}`, ...medication.ingredients.map(ingredient =>
          `${ingredient.labelName ?? ingredient.inn ?? ingredient.rxcui ?? '成分未填写'}${ingredient.dosePerIntake ? ` ${ingredient.dosePerIntake.amount} ${ingredient.dosePerIntake.unit}/次` : ''}`),
        action.usageNote ?? undefined, ...medication.contraindicationExcerpts]} />;
    }
    case 'update_cabinet_item': return <Lines value={[targetLabel, action.ingredient && `成分：${action.ingredient}`,
      action.dose === null ? '单次剂量记为未知' : action.dose && `每次 ${action.dose.amount} ${action.dose.unit}`,
      action.dosesPerDay === null ? '频次记为未知' : action.dosesPerDay !== undefined && `每日 ${action.dosesPerDay} 次`]} />;
    case 'remove_cabinet_item': return <Lines value={[targetLabel, '只移除本地药箱记录，不代表停药']} />;
    case 'export_ics_schedule': {
      const { medication, doseNote, startDate, times, days, notes } = action.schedule;
      return <Lines value={[medication, doseNote, startDate && `${startDate} 开始`, times?.join('、'),
        days === null ? '未设结束日期' : days !== undefined && `持续 ${days} 天`, notes ?? undefined]} />;
    }
  }
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="proposal-field">{label}{children}</label>;
}

function Choice({ label, name, value, options, empty }: {
  label: string; name: string; value?: string; options: Record<string, string>; empty?: string;
}) {
  return <Field label={label}><select name={name} defaultValue={value ?? ''}>
    {empty && <option value="">{empty}</option>}
    {Object.entries(options).map(([code, text]) => <option value={code} key={code}>{text}</option>)}
  </select></Field>;
}

function ActionFields({ action, name, targetLabel }: { action: ActionProposal; name: (field: string) => string; targetLabel?: string }) {
  const [ingredientCount, setIngredientCount] = useState(() => action.type === 'add_cabinet_item' ? Math.max(1, action.medication.ingredients.length) : 0);
  const input = (label: string, field: string, value: string | number | null | undefined, type?: 'date' | 'decimal' | 'numeric') => (
    <Field key={field} label={label}><input name={name(field)} defaultValue={value ?? ''} type={type === 'date' ? 'date' : 'text'} inputMode={type === 'decimal' || type === 'numeric' ? type : undefined} /></Field>
  );
  const unit = (field: string, value?: Dose['unit']) => <Choice label="剂量单位" name={name(field)} value={value} options={doseUnits} empty="未填写" />;
  const area = (label: string, field: string, value?: string | null) => (
    <Field key={field} label={label}><textarea name={name(field)} defaultValue={value ?? ''} rows={2} /></Field>
  );
  const clear = (label: string, field: string, checked: boolean) => (
    <label className="checkbox-row"><input type="checkbox" name={name(field)} defaultChecked={checked} /><span>{label}</span></label>
  );
  switch (action.type) {
    case 'upsert_profile': return <div className="form-grid">
      {input('成员名称', 'displayName', action.profile.displayName)}
      {profileFields.map(key => <Choice key={key} label={profileChoices[key][0]} name={name(key)} value={action.profile[key]}
        options={profileChoices[key][1]} empty={action.mode === 'update' ? '不修改' : '未填写'} />)}
      {historyFields.map(([key, label]) => <div className="proposal-history-field" key={key}>
        <Choice label={`${label}状态`} name={name(`${key}Status`)} value={action.profile[key]?.status}
          options={historyStatuses} empty={action.mode === 'update' ? '不修改（填写具体条目可更新）' : '未填写'} />
        {area(`${label}条目（每行一条）`, key, action.profile[key]?.status === 'REPORTED' ? action.profile[key].entries.join('\n') : '')}
      </div>)}
    </div>;
    case 'add_cabinet_item': {
      const { medication } = action;
      const rows = Array.from({ length: ingredientCount }, (_, index) => medication.ingredients[index]);
      return <div className="stack">
        <input type="hidden" name={name('ingredientCount')} value={ingredientCount} />
        <div className="form-grid">
          {input('商品名', 'productName', medication.productName)}
          {input('中文通用名', 'chineseGenericName', medication.chineseGenericName)}
          <Choice label="类型" name={name('category')} value={medication.category} options={categories} />
          <Choice label="服用频率" name={name('frequency')} value={medication.frequency.kind} options={frequencyKinds} />
          {input('每日次数 / 按需每日上限', 'frequencyCount', medication.frequency.kind === 'DAILY' ? medication.frequency.dosesPerDay
            : medication.frequency.kind === 'AS_NEEDED' ? medication.frequency.maxDosesPerDay : null, 'decimal')}
        </div>
        {rows.map((row, index) => <fieldset className="proposal-ingredient form-grid" key={index}>
          <legend>活性成分 {index + 1}</legend>
          {input('成分名', `labelName${index}`, row?.labelName)}
          {input('英文通用名（INN）', `inn${index}`, row?.inn)}
          {input('成分编号（RxCUI）', `rxcui${index}`, row?.rxcui, 'numeric')}
          {input('单次剂量', `amount${index}`, row?.dosePerIntake?.amount, 'decimal')}
          {unit(`unit${index}`, row?.dosePerIntake?.unit)}
        </fieldset>)}
        <div><button className="button button-secondary" type="button" onClick={() => setIngredientCount(count => count + 1)}>添加成分</button></div>
        <div className="form-grid">
          {area('用法备注', 'usageNote', action.usageNote)}
          {area('说明书禁忌摘录（每行一条）', 'excerpts', medication.contraindicationExcerpts.join('\n'))}
        </div>
      </div>;
    }
    case 'update_cabinet_item': return <div className="stack">
      <p>目标记录：{targetLabel}{action.ingredient && `（成分：${action.ingredient}）`}</p>
      <p className="muted">这是记录你已核对的用法，不是调整用药的建议。留空且不勾选“记为未知”时，原值不变。</p>
      <div className="form-grid">
        {input('单次剂量', 'amount', action.dose?.amount, 'decimal')}
        {unit('unit', action.dose?.unit)}
        {clear('单次剂量记为未知', 'clearDose', action.dose === null)}
        {input('每日次数', 'dosesPerDay', action.dosesPerDay, 'decimal')}
        {clear('频次记为未知', 'clearFrequency', action.dosesPerDay === null)}
      </div>
    </div>;
    case 'remove_cabinet_item': return <p>目标记录：{targetLabel}。只移除此成员的本地药箱记录，不代表停药。</p>;
    case 'export_ics_schedule': return <div className="form-grid">
      {input('提醒用药名称', 'medication', action.schedule.medication)}
      {input('用量说明', 'doseNote', action.schedule.doseNote)}
      {input('开始日期', 'startDate', action.schedule.startDate, 'date')}
      {input('提醒时间（HH:MM，多个用逗号分隔）', 'times', action.schedule.times?.join(', '))}
      {input('持续天数（留空不设结束日期）', 'days', action.schedule.days, 'numeric')}
      {area('提醒备注', 'notes', action.schedule.notes)}
    </div>;
  }
}

const lines = (text: string) => text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
const number = (text: string) => /^\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ? Number(text) : NaN;

function readAction(action: ActionProposal, get: Values): unknown {
  switch (action.type) {
    case 'upsert_profile': {
      const displayName = get('displayName');
      if (action.mode === 'create' && !displayName) throw new Error('请填写成员名称。');
      const profile: Record<string, unknown> = displayName ? { displayName } : {};
      for (const key of profileFields) if (get(key)) profile[key] = get(key);
      for (const [key, label] of historyFields) {
        const entries = lines(get(key));
        const status = get(`${key}Status`) || (entries.length ? 'REPORTED' : '');
        if ((status === 'REPORTED') !== (entries.length > 0)) throw new Error(`请核对${label}状态和条目，两者需要一致。`);
        if (status) profile[key] = status === 'REPORTED' ? { status, entries } : { status };
      }
      if (!Object.keys(profile).length) throw new Error('请填写要更新的成员信息。');
      return { ...action, profile };
    }
    case 'add_cabinet_item': {
      const frequency = get('frequency') as keyof typeof frequencyKinds;
      const count = get('frequencyCount');
      if (frequency === 'UNKNOWN' && count) throw new Error('请核对服用频率，选择“不清楚”时不要填写次数。');
      const ingredients = Array.from({ length: Number(get('ingredientCount')) }, (_, id) => ({
        id, labelName: get(`labelName${id}`), inn: get(`inn${id}`), rxcui: get(`rxcui${id}`), amount: get(`amount${id}`), unit: get(`unit${id}`) as Dose['unit'] | '',
      })).filter(row => row.labelName || row.inn || row.rxcui || row.amount || row.unit);
      const result = validateMedicationFields({
        productName: get('productName'), chineseGenericName: get('chineseGenericName'),
        category: get('category') as keyof typeof categories, frequency,
        dailyFrequency: count, maxFrequency: count, ingredients, contraindicationExcerpts: lines(get('excerpts')),
      });
      if ('errors' in result) throw new Error(Object.values(result.errors)[0] ?? result.formError ?? '请核对用药信息。');
      if (get('usageNote').length > 500) throw new Error('用法备注不能超过 500 字。');
      return { ...action, medication: result.draft, usageNote: get('usageNote') || null };
    }
    case 'update_cabinet_item': {
      const amount = get('amount');
      const unit = get('unit');
      const frequency = get('dosesPerDay');
      const clearDose = Boolean(get('clearDose'));
      const clearFrequency = Boolean(get('clearFrequency'));
      if (clearDose && (amount || unit)) throw new Error('若要将单次剂量记为未知，请清空数值和单位。');
      if (clearFrequency && frequency) throw new Error('若要将频次记为未知，请清空每日次数。');
      if ((amount || unit) && (!amount || !unit || !Number.isFinite(number(amount)) || number(amount) <= 0)) throw new Error('单次剂量需要填写大于 0 的数值并选择单位。');
      if (frequency && (!Number.isFinite(number(frequency)) || number(frequency) <= 0)) throw new Error('每日次数必须大于 0。');
      if (!clearDose && !clearFrequency && !amount && !frequency) throw new Error('请填写要修改的剂量或频次。');
      return { ...action, dose: clearDose ? null : amount ? { amount: number(amount), unit } : undefined,
        dosesPerDay: clearFrequency ? null : frequency ? number(frequency) : undefined };
    }
    case 'remove_cabinet_item': return action;
    case 'export_ics_schedule': {
      const parsed = CalendarScheduleSchema.safeParse({
        medication: get('medication'), doseNote: get('doseNote'), startDate: get('startDate'),
        times: get('times').split(/[,，、\s]+/).filter(Boolean), days: get('days') ? number(get('days')) : null, notes: get('notes') || null,
      });
      if (!parsed.success) {
        const messages: Record<string, string> = { medication: '请填写提醒用药名称（最多 500 字）。', doseNote: '请填写用量说明（最多 500 字）。',
          startDate: '请选择有效的开始日期。', times: '请填 1 至 12 个不重复的有效时间，格式为 HH:MM。',
          days: '持续天数须为 1 至 3660 的整数，也可留空。', notes: '提醒备注不能超过 500 字。' };
        throw new Error(messages[String(parsed.error.issues[0]?.path[0])] ?? '请核对日历提醒。');
      }
      return { ...action, schedule: parsed.data };
    }
  }
}

export function ActionProposalCard(props: ActionProposalCardProps) {
  return <ProposalCard key={props.batch.batchId} {...props} />;
}

function ProposalCard({ batch, status, onConfirm, onCancel, onDownload, ownerLabel, detail, targetItems, footerAction }: ActionProposalCardProps) {
  const heading = useId();
  const lock = useRef(false);
  const [selection, setSelection] = useState<Record<string, boolean>>(() => Object.fromEntries(batch.actions.map(action => [action.actionId, action.selected])));
  const [busy, setBusy] = useState<'confirm' | 'cancel' | null>(null);
  const [error, setError] = useState('');
  const pending = status === 'pending';
  const selectedCount = batch.actions.filter(action => selection[action.actionId]).length;
  const memberLabel = (action: ActionProposal) => {
    if (!('member' in action) || action.member.scope === 'current') return ownerLabel ?? '当前成员';
    const actionId = action.member.actionId;
    const profile = batch.actions.find(candidate => candidate.actionId === actionId);
    return profile?.type === 'upsert_profile' ? `新建成员：${profile.profile.displayName ?? '待填写'}` : '新建成员';
  };

  async function run(operation: 'confirm' | 'cancel', confirmed?: ActionProposalBatch) {
    if (!pending || lock.current) return;
    lock.current = true;
    setBusy(operation);
    setError('');
    try {
      if (operation === 'confirm' && confirmed) await onConfirm(confirmed);
      if (operation === 'cancel') await onCancel();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : '暂时无法完成此操作。已保留填写内容，请重试。');
    } finally {
      lock.current = false;
      setBusy(null);
    }
  }

  function confirm(form: HTMLFormElement | null) {
    if (!form || !pending || lock.current || !selectedCount) return;
    const data = new FormData(form);
    try {
      const actions = batch.actions.map((action, index) => {
        if (!selection[action.actionId]) return { ...action, selected: false };
        try {
          if ('member' in action && action.member.scope === 'created' && !selection[action.member.actionId]) throw new Error('请同时勾选依赖的创建成员档案操作。');
          if (isTargetAction(action)) {
            const { issue, item } = describeTarget(action, targetItems);
            if (issue) throw new Error(issue);
            const editsDose = data.get(`${index}-clearDose`) || String(data.get(`${index}-amount`) ?? '').trim();
            if (item && action.type === 'update_cabinet_item' && editsDose) {
              const ingredientName = action.ingredient && normalizeName(action.ingredient);
              const matchingIngredients = item.ingredients.filter(ingredient => !ingredientName ||
                [ingredient.labelName, ingredient.inn, ingredient.rxcui].some(name => name && normalizeName(name) === ingredientName));
              if (matchingIngredients.length !== 1) throw new Error('修改剂量需要唯一的成分。请取消并重新提交，明确指定成分；也可只修改频次。');
            }
          }
          return readAction({ ...action, selected: true }, field => String(data.get(`${index}-${field}`) ?? '').trim());
        } catch (cause) {
          throw new Error(`第 ${index + 1} 项（${titleFor(action)}）：${cause instanceof Error ? cause.message : '请核对填写内容。'}`);
        }
      });
      const parsed = ActionProposalBatchSchema.safeParse({ ...batch, actions });
      if (!parsed.success) throw new Error('操作信息格式有误，请核对后重试。');
      void run('confirm', parsed.data);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '请核对填写内容。');
    }
  }

  return <section className="panel proposal-card" aria-labelledby={heading}>
    <div className="panel-heading"><h3 id={heading}>操作提案</h3><span className="proposal-status" role="status">{status === 'executed' ? '已执行' : status === 'cancelled' ? '已取消' : busy === 'confirm' ? '正在执行…' : busy === 'cancel' ? '正在取消…' : '待确认'}</span></div>
    <p>{batch.summary}</p>
    {detail && <p className="muted">{detail}</p>}
    {batch.warnings.length > 0 && <div className="proposal-warnings" aria-label="核对提醒"><ul>{batch.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div>}
    {pending ? <form className="stack" noValidate onSubmit={event => event.preventDefault()} aria-busy={Boolean(busy)}>
      <ol className="proposal-actions">
        {batch.actions.map((action, index) => {
          const target = isTargetAction(action) ? describeTarget(action, targetItems) : undefined;
          const selected = selection[action.actionId] ?? false;
          const label = `${titleFor(action)}${action.type === 'upsert_profile' && action.mode === 'create' ? '' : ` · ${memberLabel(action)}`}`;
          return <li className="proposal-action" key={action.actionId}>
            <label className="checkbox-row"><input type="checkbox" checked={selected} disabled={Boolean(busy)}
              onChange={event => { const checked = event.currentTarget.checked; setSelection(previous => ({ ...previous, [action.actionId]: checked })); }} /><span>{label}</span></label>
            <fieldset className="proposal-action-fields" hidden={!selected} disabled={!selected || Boolean(busy)}>
              <ActionFields action={action} name={field => `${index}-${field}`} targetLabel={target?.text} />
              {target?.issue && <p className="inline-error">{target.issue}</p>}
            </fieldset>
            {!selected && <Summary action={action} targetLabel={target?.text} />}
          </li>;
        })}
      </ol>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {selectedCount === 0 && <p className="muted">请选择要执行的操作，或取消此提案。</p>}
      <div className="proposal-footer">
        {footerAction && <div className="proposal-footer-start">{footerAction}</div>}
        <button className="button button-secondary" type="button" disabled={Boolean(busy)} onClick={() => { void run('cancel'); }}>取消提案</button>
        <button className="button button-primary" type="button" onClick={event => confirm(event.currentTarget.form)} disabled={!selectedCount || Boolean(busy)}>确认执行（{selectedCount} 项）</button>
      </div>
    </form> : <>
      <ol className="proposal-actions">
        {batch.actions.map(action => <li className="proposal-action" key={action.actionId}>
          <strong>{titleFor(action)}{action.type === 'upsert_profile' && action.mode === 'create' ? '' : ` · ${memberLabel(action)}`}{!action.selected && '（未选择）'}</strong>
          <Summary action={action} targetLabel={isTargetAction(action) ? describeTarget(action, targetItems).text : undefined} />
        </li>)}
      </ol>
      {(footerAction || (status === 'executed' && onDownload)) && <div className="proposal-footer">
        {footerAction && <div className="proposal-footer-start">{footerAction}</div>}
        {status === 'executed' && onDownload && <button className="button button-secondary" type="button" onClick={onDownload}>下载日历文件（.ics）</button>}
      </div>}
    </>}
  </section>;
}