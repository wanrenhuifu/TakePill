import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { FamilyProfileSchema, LocalWorkspaceBackupSchema, type FamilyProfile } from '@takepill/shared';
import { useAppStore } from '../state/useAppStore';
import { clearAllLocalData, exportLocalBackup, restoreLocalBackup } from '../storage/repository';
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

export function MemberSwitcher({ disabled = false }: { disabled?: boolean } = {}) {
  const profiles = useAppStore((state) => state.profiles);
  const activeId = useAppStore((state) => state.activeProfileId);
  const select = useAppStore((state) => state.selectProfile);
  const selectId = useId();

  return (
    <div className="member-switcher">
      <label htmlFor={selectId}>当前成员</label>
      <select id={selectId} value={activeId ?? ''} disabled={disabled || !profiles.length}
        onChange={(event) => void select(event.target.value)}>
        <option value="" disabled>{profiles.length ? '选择成员' : '尚无成员'}</option>
        {profiles.map(({ id, displayName }) => <option key={id} value={id}>{displayName}</option>)}
      </select>
    </div>
  );
}

export function ProfilesWorkspace({ demo, onExitDemo, disabled = false }: {
  demo: boolean; onExitDemo: () => void; disabled?: boolean;
}) {
  if (demo) return (
    <div className="profiles-toolbar" aria-label="演示模式下的家庭成员">
      <p>演示模式不会查看或修改正式家庭成员档案。退出演示后可新建、编辑或删除成员。</p>
      <div className="pc-actions"><button type="button" className="button button-secondary" disabled={disabled} onClick={onExitDemo}>退出演示，管理家庭成员</button></div>
    </div>
  );
  return <LocalProfilesWorkspace disabled={disabled} />;
}

function LocalProfilesWorkspace({ disabled }: { disabled: boolean }) {
  const { profiles, activeProfileId, profileEpoch, selectProfile, saveProfile, removeProfile, load, loading, storageError } = useAppStore();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [deletion, setDeletion] = useState<{ profile: FamilyProfile; epoch: number } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupNotice, setBackupNotice] = useState('');
  const [backupError, setBackupError] = useState('');
  const savingEditorRef = useRef(false);
  const blocked = disabled || loading || deleting || backupBusy;

  useEffect(() => {
    if (!savingEditorRef.current) {
      setEditor(null);
      setDeletion(null);
    }
  }, [profileEpoch]);

  function openNew() {
    if (blocked) return;
    setEditor({ mode: 'new', epoch: useAppStore.getState().profileEpoch, profile: {
      id: `member-${crypto.randomUUID()}`, displayName: '', ageGroup: 'UNKNOWN', sex: 'UNKNOWN',
      pregnancy: 'UNKNOWN', breastfeeding: 'UNKNOWN', liverFunction: 'UNKNOWN', kidneyFunction: 'UNKNOWN',
      allergies: { status: 'UNKNOWN' }, chronicConditions: { status: 'UNKNOWN' },
    } });
  }

  async function confirmDelete() {
    if (blocked || !deletion || deletion.epoch !== useAppStore.getState().profileEpoch) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await removeProfile(deletion.profile.id);
      setDeletion(null);
    } catch {
      setDeleteError('无法删除本地成员档案，请重试。');
    } finally {
      setDeleting(false);
    }
  }

  async function handleExportBackup() {
    if (blocked) return;
    setBackupBusy(true);
    setBackupNotice('');
    setBackupError('');
    try {
      const backup = await exportLocalBackup();
      const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `takepill-backup-${backup.exportedAt.slice(0, 10)}.json`;
      document.body.append(link);
      try { link.click(); } finally { link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
      setBackupNotice(`已导出 ${backup.profiles.length} 份档案与 ${backup.cabinetItems.length} 条药箱记录（不包含 API Key 或模型配置）。`);
    } catch {
      setBackupError('导出本机备份失败，请重试。');
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleRestoreFile(file: File) {
    if (blocked) return;
    setBackupBusy(true);
    setBackupNotice('');
    setBackupError('');
    try {
      const raw: unknown = JSON.parse(await file.text());
      const parsed = LocalWorkspaceBackupSchema.safeParse(raw);
      if (!parsed.success) {
        setBackupError('备份文件格式不符合 TakePill 备份规范，未修改现有数据。');
        return;
      }
      if (!window.confirm(`确认从备份恢复 ${parsed.data.profiles.length} 份档案与 ${parsed.data.cabinetItems.length} 条药箱记录？这将替换当前本机档案、药箱和对话记录。`)) {
        return;
      }
      const restored = await restoreLocalBackup(parsed.data, 'replace');
      await load();
      setBackupNotice(`已恢复 ${restored.profiles} 份档案与 ${restored.cabinetItems} 条药箱记录。`);
    } catch {
      setBackupError('未能读取或恢复该备份文件，现有本地数据保持不变。');
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleClearAll() {
    if (blocked) return;
    if (!window.confirm('将清空本机所有家庭档案、药箱、对话与操作卡记录（保留模型设置）。建议先导出备份，确定继续清空？')) return;
    setBackupBusy(true);
    setBackupNotice('');
    setBackupError('');
    try {
      await clearAllLocalData({ includeSettings: false });
      await load();
      setBackupNotice('已清空本机所有家庭档案、药箱、对话与操作卡记录（模型设置已保留）。');
    } catch {
      setBackupError('清空本地资料时出错，请重试。');
    } finally {
      setBackupBusy(false);
    }
  }

  return (
    <div className="stack">
      <header className="profiles-toolbar" aria-label="家庭档案管理">
        <p>家庭成员档案仅保存在本机。切换当前成员后，药箱与安全问答将使用该成员的记录。</p>
        <div className="pc-actions">
          <button type="button" className="button button-primary" disabled={blocked} onClick={openNew}>新建成员</button>
          {storageError && <button type="button" className="button button-secondary" disabled={blocked} onClick={() => void load()}>重试读取</button>}
        </div>
      </header>
      <details className="pc-details">
        <summary>本机数据备份、恢复与清空</summary>
        <div className="stack">
          <p className="muted">家庭档案与药箱保存在当前浏览器本地存储（IndexedDB）。导出的 JSON 备份仅含档案与药箱，不包含 API Key 或模型配置。</p>
          <div className="pc-actions">
            <button type="button" className="button button-secondary" disabled={blocked} onClick={() => void handleExportBackup()}>
              导出本机备份 JSON
            </button>
            <label className="button button-secondary file-button">
              从备份 JSON 恢复
              <input type="file" accept="application/json,.json" disabled={blocked} onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) void handleRestoreFile(file);
              }} />
            </label>
            <button type="button" className="button button-ghost button-danger" disabled={blocked} onClick={() => void handleClearAll()}>
              清空本机所有档案与药箱
            </button>
          </div>
          {backupNotice && <p className="muted" role="status">{backupNotice}</p>}
          {backupError && <p className="inline-error" role="alert">{backupError}</p>}
        </div>
      </details>
      {storageError && <p role="alert" className="inline-error">{storageError}</p>}
      {!profiles.length && !storageError && <p className="muted">{loading ? '正在读取本地家庭档案…' : '还没有家庭成员，先为自己或家人建一份档案。'}</p>}
      {profiles.length > 0 && <ul className="profile-list">
        {profiles.map((profile) => {
          const current = profile.id === activeProfileId;
          const fields = [
            ['年龄段', AGE_LABELS[profile.ageGroup]], ['性别', SEX_LABELS[profile.sex]],
            ['孕期', STATUS_LABELS[profile.pregnancy]], ['哺乳期', STATUS_LABELS[profile.breastfeeding]],
            ['肝功能', ORGAN_LABELS[profile.liverFunction]], ['肾功能', ORGAN_LABELS[profile.kidneyFunction]],
            ['过敏史', describeHistory(profile.allergies)], ['慢性基础病', describeHistory(profile.chronicConditions)],
          ] as const;
          return (
            <li key={profile.id} className="profile-row">
              <div className="profile-row-head">
                <h2>{profile.displayName}</h2>
                {current && <span className="pill">当前成员</span>}
              </div>
              <dl>
                {fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
              </dl>
              <div className="profile-row-actions">
                {!current && <button type="button" className="button button-secondary" disabled={blocked}
                  onClick={() => void selectProfile(profile.id)}>设为当前成员</button>}
                <button type="button" className="button button-secondary" disabled={blocked}
                  onClick={() => setEditor({ mode: 'edit', profile, epoch: profileEpoch })}>编辑档案</button>
                <button type="button" className="button button-ghost button-danger" disabled={blocked} onClick={() => {
                  setDeleteError(''); setDeletion({ profile, epoch: profileEpoch });
                }}>删除成员</button>
              </div>
            </li>
          );
        })}
      </ul>}
      {editor && (
        <ProfileEditor key={editor.profile.id} editor={editor} disabled={blocked} close={() => setEditor(null)} save={async (profile) => {
          if (blocked || useAppStore.getState().profileEpoch !== editor.epoch) throw new Error('当前成员已切换。');
          savingEditorRef.current = true;
          try {
            await saveProfile(profile);
            if (editor.mode === 'new' && useAppStore.getState().activeProfileId !== profile.id) {
              await selectProfile(profile.id);
            }
            setEditor((open) => open === editor ? null : open);
          } finally {
            savingEditorRef.current = false;
          }
        }} />
      )}
      {deletion && deletion.epoch === profileEpoch && (
        <Modal title="确认删除成员" description={`确定删除「${deletion.profile.displayName}」的本地档案吗？`}
          onClose={() => { if (!deleting) setDeletion(null); }}>
          <div className="stack">
            <p className="warning-card">该成员的药箱、对话及相关操作提案也将一并删除。此操作无法撤销。</p>
            {deleteError && <p className="inline-error" role="alert">{deleteError}</p>}
            <div className="pc-actions">
              <button type="button" className="button button-secondary" disabled={deleting} onClick={() => setDeletion(null)}>取消</button>
              <button type="button" className="button button-ghost" disabled={blocked} onClick={() => void confirmDelete()}>
                {deleting ? '正在删除…' : '确认删除成员'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function describeHistory(value: History) {
  return value.status === 'REPORTED' ? value.entries.join('、') : HISTORY_LABELS[value.status];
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

function ProfileEditor({ editor, disabled, close, save }: {
  editor: Editor; disabled: boolean; close: () => void; save: (profile: FamilyProfile) => Promise<void>;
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
    if (saving || disabled) return;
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
        <fieldset className="form-grid" disabled={saving || disabled}>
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
        <button type="submit" className="button button-primary" disabled={saving || disabled}>{saving ? '保存中…' : '保存本地档案'}</button>
      </form>
    </Modal>
  );
}
