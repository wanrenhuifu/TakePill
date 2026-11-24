import { useId, useState, type FormEvent } from 'react';
import { FamilyProfileSchema, type FamilyProfile } from '@pillclear/shared';
import { useAppStore } from '../state/useAppStore';
import { Modal } from './Modal';

const AGE_LABELS: Record<FamilyProfile['ageGroup'], string> = {
  UNKNOWN: '未知', INFANT: '婴儿', CHILD: '儿童', ADOLESCENT: '青少年', ADULT: '成人', OLDER_ADULT: '老年人',
};
const SEX_LABELS: Record<FamilyProfile['sex'], string> = {
  UNKNOWN: '未知', FEMALE: '女性', MALE: '男性', INTERSEX: '间性',
};
const STATUS_LABELS: Record<FamilyProfile['pregnancy'], string> = {
  UNKNOWN: '未知', YES: '是', NO: '否', NOT_APPLICABLE: '不适用',
};
const ORGAN_LABELS: Record<FamilyProfile['liverFunction'], string> = {
  UNKNOWN: '未知', NORMAL: '正常', IMPAIRED: '功能异常',
};
const HISTORY_LABELS: Record<FamilyProfile['allergies']['status'], string> = {
  UNKNOWN: '未知', NONE_REPORTED: '未报告', REPORTED: '有记录',
};

type Editor = { mode: 'new' | 'edit'; profile: FamilyProfile; epoch: number };
type History = FamilyProfile['allergies'];

export function MemberSwitcher() {
  const profiles = useAppStore((state) => state.profiles);
  const activeId = useAppStore((state) => state.activeProfileId);
  const epoch = useAppStore((state) => state.profileEpoch);
  const select = useAppStore((state) => state.selectProfile);
  const save = useAppStore((state) => state.saveProfile);
  const load = useAppStore((state) => state.load);
  const storageError = useAppStore((state) => state.storageError);
  const [editor, setEditor] = useState<Editor | null>(null);
  const selectId = useId();
  const current = profiles.find(({ id }) => id === activeId);

  function openNew() {
    setEditor({ mode: 'new', epoch, profile: {
      id: `member-${crypto.randomUUID()}`, displayName: '', ageGroup: 'UNKNOWN', sex: 'UNKNOWN',
      pregnancy: 'UNKNOWN', breastfeeding: 'UNKNOWN', liverFunction: 'UNKNOWN', kidneyFunction: 'UNKNOWN',
      allergies: { status: 'UNKNOWN' }, chronicConditions: { status: 'UNKNOWN' },
    } });
  }

  return (
    <div className="member-switcher">
      <label htmlFor={selectId}>当前成员</label>
      <select id={selectId} value={activeId ?? ''} onChange={(event) => void select(event.target.value)}>
        <option value="" disabled>选择成员</option>
        {profiles.map(({ id, displayName }) => <option key={id} value={id}>{displayName}</option>)}
      </select>
      <button type="button" className="button button-ghost" onClick={openNew}>新建成员</button>
      <button type="button" className="button button-ghost" disabled={!current}
        onClick={() => { if (current) setEditor({ mode: 'edit', profile: current, epoch }); }}>
        编辑档案
      </button>
      {storageError && <span role="alert" className="inline-error">{storageError} <button type="button" onClick={() => void load()}>重试读取</button></span>}
      {editor && editor.epoch === epoch && (
        <ProfileEditor key={editor.profile.id} editor={editor} close={() => setEditor(null)} save={async (profile) => {
          await save(profile);
          setEditor((open) => open === editor ? null : open);
          if (editor.mode === 'new' && useAppStore.getState().profileEpoch === editor.epoch) await select(profile.id);
        }} />
      )}
    </div>
  );
}

function Choice<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: Record<T, string>; onChange: (value: T) => void;
}) {
  return (
    <label>{label}
      <select value={value} onChange={(event) => onChange(event.target.value as T)}>
        {(Object.keys(options) as T[]).map((key) => <option key={key} value={key}>{options[key]}</option>)}
      </select>
    </label>
  );
}

function HistoryFields({ label, status, entries, onStatus, onEntries }: {
  label: string; status: History['status']; entries: string;
  onStatus: (status: History['status']) => void; onEntries: (entries: string) => void;
}) {
  return (
    <>
      <Choice label={label} value={status} options={HISTORY_LABELS} onChange={onStatus} />
      {status === 'REPORTED' && (
        <label>{label}条目（每行一项）
          <textarea required value={entries} onChange={(event) => onEntries(event.target.value)} />
        </label>
      )}
    </>
  );
}

function history(status: History['status'], entries: string): History {
  return status === 'REPORTED'
    ? { status, entries: entries.split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean) }
    : { status };
}

function ProfileEditor({ editor, close, save }: {
  editor: Editor; close: () => void; save: (profile: FamilyProfile) => Promise<void>;
}) {
  const [draft, setDraft] = useState(editor.profile);
  const [allergyStatus, setAllergyStatus] = useState(draft.allergies.status);
  const [conditionStatus, setConditionStatus] = useState(draft.chronicConditions.status);
  const [allergies, setAllergies] = useState(draft.allergies.status === 'REPORTED' ? draft.allergies.entries.join('\n') : '');
  const [conditions, setConditions] = useState(draft.chronicConditions.status === 'REPORTED' ? draft.chronicConditions.entries.join('\n') : '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const update = <K extends keyof FamilyProfile>(field: K, value: FamilyProfile[K]) => {
    setDraft((current) => ({ ...current, [field]: value }));
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const parsed = FamilyProfileSchema.safeParse({
      ...draft, allergies: history(allergyStatus, allergies), chronicConditions: history(conditionStatus, conditions),
    });
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0];
      setError(field === 'allergies' ? '请填写至少一项过敏史，或改选其他状态。'
        : field === 'chronicConditions' ? '请填写至少一项慢性基础病，或改选其他状态。' : '请填写有效的成员称呼。');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await save(parsed.data);
    } catch {
      setError('无法保存本地档案，请重试。');
      setSaving(false);
    }
  }

  return (
    <Modal title={editor.mode === 'new' ? '新建成员' : '编辑档案'} description="档案仅保存在本机。不确定的健康情况可以选「未知」。" onClose={() => { if (!saving) close(); }}>
      <form className="stack" onSubmit={(event) => void submit(event)}>
        <fieldset className="form-grid" disabled={saving}>
          <label>称呼<input required value={draft.displayName} onChange={(event) => update('displayName', event.target.value)} /></label>
          <Choice label="年龄段" value={draft.ageGroup} options={AGE_LABELS} onChange={(value) => update('ageGroup', value)} />
          <Choice label="性别" value={draft.sex} options={SEX_LABELS} onChange={(value) => update('sex', value)} />
          <Choice label="孕期" value={draft.pregnancy} options={STATUS_LABELS} onChange={(value) => update('pregnancy', value)} />
          <Choice label="哺乳期" value={draft.breastfeeding} options={STATUS_LABELS} onChange={(value) => update('breastfeeding', value)} />
          <Choice label="肝功能" value={draft.liverFunction} options={ORGAN_LABELS} onChange={(value) => update('liverFunction', value)} />
          <Choice label="肾功能" value={draft.kidneyFunction} options={ORGAN_LABELS} onChange={(value) => update('kidneyFunction', value)} />
          <HistoryFields label="过敏史" status={allergyStatus} entries={allergies} onStatus={setAllergyStatus} onEntries={setAllergies} />
          <HistoryFields label="慢性基础病" status={conditionStatus} entries={conditions} onStatus={setConditionStatus} onEntries={setConditions} />
        </fieldset>
        {error && <p className="inline-error" role="alert">{error}</p>}
        <button type="submit" className="button button-primary" disabled={saving}>{saving ? '保存中…' : '保存本地档案'}</button>
      </form>
    </Modal>
  );
}
