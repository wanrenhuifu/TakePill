import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import {
  createWebDavSyncAdapter,
  decryptWorkspaceBackup,
  DEFAULT_WEBDAV_SYNC_FILENAME,
  encryptWorkspaceBackup,
} from '@takepill/core/browser';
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
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const labelId = useId();
  const listboxId = useId();

  const activeProfile = profiles.find((profile) => profile.id === activeId);
  const activeName = activeProfile?.displayName ?? (profiles.length ? '选择成员' : '尚无成员');
  const avatarText = activeProfile ? (Array.from(activeProfile.displayName.trim())[0] ?? '我') : '—';
  const isDisabled = disabled || !profiles.length;

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (isDisabled && open) setOpen(false);
  }, [isDisabled, open]);

  return (
    <div className="member-switcher member-switcher-custom" ref={containerRef}>
      <span id={labelId} className="sr-only">当前成员</span>
      <button
        ref={triggerRef}
        type="button"
        className="member-trigger"
        disabled={isDisabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-labelledby={labelId}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="member-avatar" aria-hidden="true">{avatarText}</span>
        <span className="member-trigger-meta">
          <span className="member-trigger-label">当前成员</span>
          <span className="member-trigger-name">{activeName}</span>
        </span>
        <ChevronDown
          size={16}
          strokeWidth={1.75}
          className={`member-chevron${open ? ' member-chevron-open' : ''}`}
          aria-hidden="true"
        />
      </button>
      {open && (
        <ul id={listboxId} className="member-popover" role="listbox" aria-label="切换家庭成员">
          {profiles.map(({ id, displayName }) => {
            const selected = id === activeId;
            return (
              <li key={id} role="presentation">
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={`member-option${selected ? ' member-option-selected' : ''}`}
                  onClick={() => {
                    setOpen(false);
                    if (!selected) void select(id);
                    triggerRef.current?.focus();
                  }}
                >
                  <span className="member-option-name">{displayName}</span>
                  {selected && <Check size={16} strokeWidth={2} className="member-option-check" aria-hidden="true" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function ProfilesWorkspace({ demo, onExitDemo, disabled = false, webDavFetch }: {
  demo: boolean; onExitDemo: () => void; disabled?: boolean; webDavFetch?: typeof globalThis.fetch;
}) {
  if (demo) return (
    <div className="profiles-toolbar" aria-label="演示模式下的家庭成员">
      <p>演示模式不会查看或修改正式家庭成员档案。退出演示后可新建、编辑或删除成员。</p>
      <div className="pc-actions"><button type="button" className="button button-secondary" disabled={disabled} onClick={onExitDemo}>退出演示，管理家庭成员</button></div>
    </div>
  );
  return <LocalProfilesWorkspace disabled={disabled} webDavFetch={webDavFetch} />;
}

function LocalProfilesWorkspace({ disabled, webDavFetch }: { disabled: boolean; webDavFetch?: typeof globalThis.fetch }) {
  const { profiles, activeProfileId, profileEpoch, selectProfile, saveProfile, removeProfile, load, loading, storageError } = useAppStore();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [deletion, setDeletion] = useState<{ profile: FamilyProfile; epoch: number } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupNotice, setBackupNotice] = useState('');
  const [backupError, setBackupError] = useState('');
  const [syncPassphrase, setSyncPassphrase] = useState('');
  const [webDavUrl, setWebDavUrl] = useState('');
  const [webDavUser, setWebDavUser] = useState('');
  const [webDavPassword, setWebDavPassword] = useState('');
  const [webDavFileName, setWebDavFileName] = useState(DEFAULT_WEBDAV_SYNC_FILENAME);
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

  async function handleExportEncryptedBackup() {
    if (blocked) return;
    setBackupBusy(true);
    setBackupNotice('');
    setBackupError('');
    try {
      const backup = await exportLocalBackup();
      const envelope = await encryptWorkspaceBackup(backup, syncPassphrase);
      const url = URL.createObjectURL(new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `takepill-backup-${backup.exportedAt.slice(0, 10)}.enc.json`;
      document.body.append(link);
      try { link.click(); } finally { link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
      setBackupNotice(`已导出加密备份（${backup.profiles.length} 份档案与 ${backup.cabinetItems.length} 条药箱记录，AES-256-GCM 端到端加密，不含 API Key）。`);
    } catch (error) {
      setBackupError(error instanceof Error ? error.message : '导出加密备份失败，请重试。');
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleRestoreEncryptedFile(file: File) {
    if (blocked) return;
    setBackupBusy(true);
    setBackupNotice('');
    setBackupError('');
    try {
      const raw: unknown = JSON.parse(await file.text());
      const backup = await decryptWorkspaceBackup(raw, syncPassphrase);
      if (!window.confirm(`确认从加密备份恢复 ${backup.profiles.length} 份档案与 ${backup.cabinetItems.length} 条药箱记录？这将替换当前本机档案、药箱和对话记录。`)) {
        return;
      }
      const restored = await restoreLocalBackup(backup, 'replace');
      await load();
      setBackupNotice(`已解密并恢复 ${restored.profiles} 份档案与 ${restored.cabinetItems} 条药箱记录。`);
    } catch (error) {
      setBackupError(error instanceof Error ? error.message : '无法读取或解密该加密备份文件，现有本地数据保持不变。');
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleWebDavPush() {
    if (blocked) return;
    setBackupBusy(true);
    setBackupNotice('');
    setBackupError('');
    try {
      const backup = await exportLocalBackup();
      const envelope = await encryptWorkspaceBackup(backup, syncPassphrase);
      const adapter = createWebDavSyncAdapter({
        endpointUrl: webDavUrl,
        fileName: webDavFileName || DEFAULT_WEBDAV_SYNC_FILENAME,
        ...(webDavUser ? { username: webDavUser } : {}),
        ...(webDavPassword ? { password: webDavPassword } : {}),
      }, webDavFetch ? { fetch: webDavFetch } : undefined);
      const receipt = await adapter.pushEncryptedSnapshot(envelope);
      setBackupNotice(`已加密上传至 WebDAV（${receipt.syncedAt}，版本：${receipt.remoteRevision.slice(0, 16)}）。`);
    } catch (error) {
      setBackupError(error instanceof Error ? error.message : 'WebDAV 加密上传失败，请检查网络或配置。');
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleWebDavPull() {
    if (blocked) return;
    setBackupBusy(true);
    setBackupNotice('');
    setBackupError('');
    try {
      const adapter = createWebDavSyncAdapter({
        endpointUrl: webDavUrl,
        fileName: webDavFileName || DEFAULT_WEBDAV_SYNC_FILENAME,
        ...(webDavUser ? { username: webDavUser } : {}),
        ...(webDavPassword ? { password: webDavPassword } : {}),
      }, webDavFetch ? { fetch: webDavFetch } : undefined);
      const remote = await adapter.pullEncryptedSnapshot();
      if (!remote) {
        setBackupNotice('远端 WebDAV 尚未找到对应的加密备份文件。');
        return;
      }
      const backup = await decryptWorkspaceBackup(remote.envelope, syncPassphrase);
      if (!window.confirm(`确认从 WebDAV 加密备份恢复 ${backup.profiles.length} 份档案与 ${backup.cabinetItems.length} 条药箱记录？这将替换当前本机档案、药箱和对话记录。`)) {
        return;
      }
      const restored = await restoreLocalBackup(backup, 'replace');
      await load();
      setBackupNotice(`已从 WebDAV 拉取并恢复 ${restored.profiles} 份档案与 ${restored.cabinetItems} 条药箱记录。`);
    } catch (error) {
      setBackupError(error instanceof Error ? error.message : 'WebDAV 拉取或解密失败，现有本地数据保持不变。');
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
          <div className="backup-encrypted-section stack">
            <h3>端到端加密备份（.enc.json）</h3>
            <p className="muted">使用口令在本地执行 AES-256-GCM 加密，仅保存档案与药箱，不含 API Key 或模型配置。口令仅在当前内存使用，不写入本机存储。</p>
            <div className="form-grid">
              <label>
                加密备份口令（至少 8 位，仅本机使用）
                <input
                  type="password"
                  autoComplete="new-password"
                  value={syncPassphrase}
                  disabled={blocked}
                  onChange={(event) => setSyncPassphrase(event.target.value)}
                  placeholder="输入至少 8 位加密口令"
                />
              </label>
            </div>
            <div className="pc-actions">
              <button type="button" className="button button-secondary" disabled={blocked} onClick={() => void handleExportEncryptedBackup()}>
                导出加密备份（.enc.json）
              </button>
              <label className="button button-secondary file-button">
                从加密备份恢复（.enc.json）
                <input type="file" accept="application/json,.json" disabled={blocked} onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  if (file) void handleRestoreEncryptedFile(file);
                }} />
              </label>
            </div>
          </div>
          <details className="pc-details sync-webdav-panel">
            <summary>自带网盘端到端加密同步（WebDAV，可选）</summary>
            <div className="stack">
              <p className="muted">所有数据在上传前先用上方口令在本地 AES-GCM 加密，网盘厂商看不到明文；网盘密码与加密口令仅在本次操作期间保存在内存，不落盘，也不会自动上传。</p>
              <div className="form-grid">
                <label>
                  WebDAV 目录地址
                  <input
                    type="url"
                    value={webDavUrl}
                    disabled={blocked}
                    onChange={(event) => setWebDavUrl(event.target.value)}
                    placeholder="https://dav.example.com/takepill"
                    spellCheck={false}
                  />
                </label>
                <label>
                  WebDAV 用户名（可留空）
                  <input
                    value={webDavUser}
                    disabled={blocked}
                    onChange={(event) => setWebDavUser(event.target.value)}
                    spellCheck={false}
                  />
                </label>
                <label>
                  WebDAV 应用密码（仅内存使用）
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={webDavPassword}
                    disabled={blocked}
                    onChange={(event) => setWebDavPassword(event.target.value)}
                  />
                </label>
                <label>
                  同步文件名
                  <input
                    value={webDavFileName}
                    disabled={blocked}
                    onChange={(event) => setWebDavFileName(event.target.value)}
                    placeholder={DEFAULT_WEBDAV_SYNC_FILENAME}
                    spellCheck={false}
                  />
                </label>
              </div>
              <div className="pc-actions">
                <button type="button" className="button button-secondary" disabled={blocked || !webDavUrl.trim()} onClick={() => void handleWebDavPush()}>
                  加密上传到 WebDAV
                </button>
                <button type="button" className="button button-secondary" disabled={blocked || !webDavUrl.trim()} onClick={() => void handleWebDavPull()}>
                  从 WebDAV 拉取并解密恢复
                </button>
              </div>
            </div>
          </details>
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
            ['紧急联系人', profile.emergencyContacts?.length ? profile.emergencyContacts.map(c => c.phone ? `${c.name}（${c.phone}）` : `${c.name}（微信）`).join('、') : '未填写'],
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
  const [contacts, setContacts] = useState(() => (draft.emergencyContacts ?? []).map((contact) => ({
    name: contact.name,
    relation: contact.relation ?? '',
    phone: contact.phone ?? '',
    wechatNote: contact.wechatNote ?? '',
  })));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const update = <K extends keyof FamilyProfile>(field: K, value: FamilyProfile[K]) => {
    setDraft((current) => ({ ...current, [field]: value }));
  };

  function updateContact(index: number, field: 'name' | 'relation' | 'phone' | 'wechatNote', value: string) {
    setContacts((current) => current.map((row, idx) => idx === index ? { ...row, [field]: value } : row));
    setError(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || disabled) return;
    const cleanedContacts = contacts
      .filter((row) => row.name.trim() || row.relation.trim() || row.phone.trim() || row.wechatNote.trim())
      .map((row) => ({
        name: row.name.trim(),
        ...(row.relation.trim() ? { relation: row.relation.trim() } : {}),
        ...(row.phone.trim() ? { phone: row.phone.trim() } : {}),
        ...(row.wechatNote.trim() ? { wechatNote: row.wechatNote.trim() } : {}),
      }));
    const { emergencyContacts: _ignored, ...baseDraft } = draft;
    const parsed = FamilyProfileSchema.safeParse({
      ...baseDraft,
      allergies: history(allergyStatus, allergies),
      chronicConditions: history(conditionStatus, conditions),
      ...(cleanedContacts.length > 0 ? { emergencyContacts: cleanedContacts } : {}),
    });
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0];
      setError(field === 'allergies' ? '请填写至少一项过敏史，或改选其他状态。'
        : field === 'chronicConditions' ? '请填写至少一项慢性基础病，或改选其他状态。'
          : field === 'emergencyContacts' ? '每位紧急联系人需填写姓名，且至少提供电话或微信联系说明。'
            : '请填写有效的成员称呼。');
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
        <fieldset className="stack" disabled={saving || disabled}>
          <legend>紧急联系人（选填，急症交接卡使用，最多 5 位）</legend>
          {contacts.map((contact, index) => (
            <div key={index} className="form-grid emergency-contact-row">
              <label>姓名<input value={contact.name} onChange={(event) => updateContact(index, 'name', event.target.value)} placeholder="如：妈妈" /></label>
              <label>关系<input value={contact.relation} onChange={(event) => updateContact(index, 'relation', event.target.value)} placeholder="如：配偶/女儿" /></label>
              <label>电话<input value={contact.phone} onChange={(event) => updateContact(index, 'phone', event.target.value)} placeholder="电话号码" /></label>
              <label>微信备注<input value={contact.wechatNote} onChange={(event) => updateContact(index, 'wechatNote', event.target.value)} placeholder="如：微信置顶" /></label>
              <div className="pc-actions">
                <button type="button" className="button button-ghost" onClick={() => setContacts((current) => current.filter((_, idx) => idx !== index))}>移除此联系人</button>
              </div>
            </div>
          ))}
          {contacts.length < 5 && (
            <div className="pc-actions">
              <button type="button" className="button button-secondary" onClick={() => setContacts((current) => [...current, { name: '', relation: '', phone: '', wechatNote: '' }])}>
                添加紧急联系人
              </button>
            </div>
          )}
        </fieldset>
        {error && <p className="inline-error" role="alert">{error}</p>}
        <button type="submit" className="button button-primary" disabled={saving || disabled}>{saving ? '保存中…' : '保存本地档案'}</button>
      </form>
    </Modal>
  );
}
