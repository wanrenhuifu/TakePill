import * as Dialog from '@radix-ui/react-dialog';
import {
  BriefcaseMedical, FileText, FlaskConical, History, Menu, MessageSquareText, PanelLeftClose, PanelLeftOpen, Pill,
  Pencil, Plus, Settings, Stethoscope, Trash2, TriangleAlert, Users, X, type LucideIcon,
} from 'lucide-react';
import { memo, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { PersonaMode } from '@takepill/shared';

export type WorkspaceView = 'chat' | 'audit' | 'profiles';

type Session = { id: string; title: string };

type WorkspaceNavigationProps = {
  view: WorkspaceView;
  onNavigate: (view: WorkspaceView) => void;
  onNewChat: () => void;
  member: ReactNode;
  /** Plain-text member name, used for the compact sidebar badge. */
  memberName: string;
  sessions: readonly Session[];
  activeSessionId: string | null;
  onSelectSession: (id: string) => void;
  onRenameSession: (id: string, title: string) => void;
  onDeleteSession: (id: string) => void;
  demo: boolean;
  onToggleDemo?: () => void;
  personaMode?: PersonaMode;
  onTogglePersona?: () => void;
  onSettings: () => void;
  onOpenHandoff?: () => void;
  hasProfile?: boolean;
  highRiskCount: number;
  disabled?: boolean;
};

const views = [
  { id: 'chat', title: '安全问答', Icon: MessageSquareText },
  { id: 'audit', title: '家庭药箱', Icon: BriefcaseMedical },
  { id: 'profiles', title: '成员档案管理', Icon: Users },
] as const satisfies readonly { id: WorkspaceView; title: string; Icon: LucideIcon }[];

function Icon({ as: Glyph }: { as: LucideIcon }) {
  return <span className="pc-icon" aria-hidden="true"><Glyph size={18} strokeWidth={1.5} /></span>;
}

function Brand() {
  return <div className="pc-brand">
    <span className="brand-mark" aria-hidden="true"><Pill size={23} strokeWidth={2.25} /></span>
    <div className="pc-brand-text"><strong>TakePill</strong><span>家庭用药安全台</span></div>
  </div>;
}

function HistoryRow({ session, current, disabled, onSelect, onRename, onDelete, focusHistory }: {
  session: Session;
  current: boolean;
  disabled: boolean | undefined;
  onSelect: () => void;
  onRename: (title: string) => void;
  onDelete: () => void;
  focusHistory: () => void;
}) {
  const [action, setAction] = useState<'rename' | 'delete' | null>(null);
  const [draft, setDraft] = useState('');
  const renameButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const renameInput = useRef<HTMLInputElement>(null);
  const deleteCancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (action === 'rename') { renameInput.current?.focus(); renameInput.current?.select(); }
    if (action === 'delete') deleteCancel.current?.focus();
  }, [action]);

  function cancel() {
    setAction(null);
    (action === 'rename' ? renameButton : deleteButton).current?.focus();
  }

  return <li className="pc-history-item" onKeyDown={event => {
    if (event.key === 'Escape' && action) { event.stopPropagation(); cancel(); }
  }}>
    <div className="pc-history-row">
      <button type="button" className="pc-history-name" title={session.title} aria-current={current ? 'true' : undefined} disabled={disabled} onClick={onSelect}>{session.title}</button>
      <span className="pc-history-tools">
        <button ref={renameButton} type="button" className="pc-nav-icon" aria-label={`重命名「${session.title}」`} title="重命名" disabled={disabled} onClick={() => { setDraft(session.title); setAction('rename'); }}><Icon as={Pencil} /></button>
        <button ref={deleteButton} type="button" className="pc-nav-icon" aria-label={`删除「${session.title}」`} title="删除" disabled={disabled} onClick={() => setAction('delete')}><Icon as={Trash2} /></button>
      </span>
    </div>
    {action === 'rename' && <form className="pc-history-edit" onSubmit={event => {
      event.preventDefault();
      const title = draft.trim();
      if (disabled || !title) return;
      if (title !== session.title) onRename(title);
      cancel();
    }}>
      <input ref={renameInput} value={draft} onChange={event => setDraft(event.target.value)} aria-label="新的对话标题" required disabled={disabled} />
      <div className="pc-history-actions"><button className="button button-ghost" type="button" onClick={cancel}>取消</button><button className="button button-secondary" type="submit" disabled={disabled || !draft.trim()}>保存</button></div>
    </form>}
    {action === 'delete' && <div className="pc-history-edit">
      <p>删除「{session.title}」？此对话记录将无法恢复。</p>
      <div className="pc-history-actions"><button ref={deleteCancel} className="button button-ghost" type="button" onClick={cancel}>取消</button><button className="button pc-history-delete" type="button" disabled={disabled} onClick={() => { setAction(null); focusHistory(); onDelete(); }}>确认删除</button></div>
    </div>}
  </li>;
}

function NavigationBody({ props, compact = false, afterAction, openSettings, openHistory, historyFocus, onExpand }: {
  props: WorkspaceNavigationProps;
  compact?: boolean;
  afterAction?: () => void;
  openSettings: () => void;
  openHistory?: () => void;
  historyFocus?: RefObject<HTMLHeadingElement | null>;
  onExpand?: () => void;
}) {
  const localHistoryHeading = useRef<HTMLHeadingElement>(null);
  const historyHeading = historyFocus ?? localHistoryHeading;
  const { view, disabled, highRiskCount, demo, member, memberName, sessions, activeSessionId } = props;
  function go(action: () => void) { action(); afterAction?.(); }
  const memberInitial = Array.from(memberName.trim())[0] ?? '我';

  return <>
    <div className="pc-nav-body">
      <button type="button" className="pc-nav-control pc-nav-new" title={compact ? '新对话' : undefined} aria-label="新对话" disabled={disabled} onClick={() => go(props.onNewChat)}><Icon as={Plus} /><span className="pc-nav-label">新对话</span></button>
      {compact
        ? <button type="button" className="pc-nav-member-initial" title={`当前成员：${memberName}`} aria-label={`当前成员：${memberName}，展开侧栏以切换`} disabled={disabled} onClick={onExpand}>{memberInitial}</button>
        : <fieldset className="pc-nav-member" disabled={disabled}>{member}</fieldset>}
      <nav className="pc-nav-links" aria-label="工作区">
        {views.map(item => {
          const risk = item.id === 'audit' && highRiskCount > 0;
          const label = risk ? `${item.title}，${highRiskCount} 项高风险` : item.title;
          return <button type="button" key={item.id} className="pc-nav-control" aria-label={label} aria-current={view === item.id ? 'page' : undefined} title={compact ? label : undefined} disabled={disabled} onClick={() => go(() => props.onNavigate(item.id))}>
            <Icon as={item.Icon} /><span className="pc-nav-label">{item.title}</span>
            {risk && <span className="pc-nav-risk" aria-hidden="true">{highRiskCount > 99 ? '99+' : highRiskCount}</span>}
          </button>;
        })}
      </nav>
      {compact ? <button type="button" className="pc-nav-control pc-nav-history-open" aria-label="展开对话历史" title="展开对话历史" onClick={openHistory}><Icon as={History} /></button>
        : <section className="pc-history" aria-label="对话历史">
          <h2 className="pc-history-title" tabIndex={-1} ref={historyHeading}>对话历史</h2>
          {sessions.length ? <ul className="pc-history-list">{sessions.map(session => <HistoryRow key={session.id} session={session} current={view === 'chat' && session.id === activeSessionId} disabled={disabled}
            onSelect={() => go(() => props.onSelectSession(session.id))} onRename={title => props.onRenameSession(session.id, title)} onDelete={() => props.onDeleteSession(session.id)} focusHistory={() => historyHeading.current?.focus()} />)}</ul>
            : <p className="pc-history-empty">{demo ? '演示对话不保存到历史' : '暂无对话'}</p>}
        </section>}
    </div>
    <div className="pc-nav-bottom">
      {props.onTogglePersona && (
        <button
          type="button"
          className="pc-nav-control pc-nav-persona"
          role="switch"
          aria-label="冷静专业模式"
          aria-checked={props.personaMode === 'clinical'}
          title={compact ? `冷静专业模式：${props.personaMode === 'clinical' ? '已开启' : '未开启'}` : undefined}
          disabled={disabled}
          onClick={() => go(props.onTogglePersona!)}
        >
          <Icon as={Stethoscope} />
          <span className="pc-nav-label">{props.personaMode === 'clinical' ? '冷静专业模式' : '恢复子模式'}</span>
          <span className="pc-nav-switch" aria-hidden="true" />
        </button>
      )}
      {props.onToggleDemo && (
        <button type="button" className="pc-nav-control pc-nav-demo" role="switch" aria-label="免 Key Demo" aria-checked={demo} title={compact ? `免 Key Demo：${demo ? '已开启' : '未开启'}` : undefined} disabled={disabled} onClick={() => go(props.onToggleDemo!)}><Icon as={FlaskConical} /><span className="pc-nav-label">免 Key Demo</span><span className="pc-nav-switch" aria-hidden="true" /></button>
      )}
      <button type="button" className="pc-nav-control" aria-label="模型与 MCP 设置" title={compact ? '模型与 MCP 设置' : undefined} disabled={disabled} onClick={openSettings}><Icon as={Settings} /><span className="pc-nav-label">模型与 MCP 设置</span></button>
    </div>
  </>;
}

export const WorkspaceNavigation = memo(function WorkspaceNavigation(props: WorkspaceNavigationProps) {
  const [compact, setCompact] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const sidebarId = useId();
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const mobileTrigger = useRef<HTMLButtonElement>(null);
  const desktopHistoryHeading = useRef<HTMLHeadingElement>(null);
  const focusHistoryOnExpand = useRef(false);
  const settingsAfterMenuClose = useRef(false);

  useEffect(() => {
    if (!compact && focusHistoryOnExpand.current) {
      focusHistoryOnExpand.current = false;
      desktopHistoryHeading.current?.focus();
    }
  }, [compact]);

  useEffect(() => { setMenuOpen(false); }, [props.view]);

  useEffect(() => {
    const desktop = window.matchMedia('(width > 720px)');
    const onResize = () => { if (desktop.matches) setMenuOpen(false); };
    desktop.addEventListener('change', onResize);
    return () => desktop.removeEventListener('change', onResize);
  }, []);

  return <>
    <aside className="pc-sidebar" data-compact={compact} aria-label="TakePill 侧栏">
      <div className="pc-sidebar-heading">
        <Brand />
        <button ref={sidebarToggle} type="button" className="pc-nav-icon" aria-label={compact ? '展开侧栏' : '折叠侧栏'} title={compact ? '展开侧栏' : '折叠侧栏'} aria-controls={sidebarId} aria-expanded={!compact} onClick={() => setCompact(value => !value)}><Icon as={compact ? PanelLeftOpen : PanelLeftClose} /></button>
      </div>
      <div className="pc-sidebar-content" id={sidebarId}>
        <NavigationBody props={props} compact={compact} openSettings={props.onSettings} historyFocus={desktopHistoryHeading} openHistory={() => { focusHistoryOnExpand.current = true; setCompact(false); }} onExpand={() => setCompact(false)} />
      </div>
    </aside>
    <Dialog.Root open={menuOpen} onOpenChange={setMenuOpen}>
      <header className="pc-mobile-header">
        <Dialog.Trigger asChild><button ref={mobileTrigger} type="button" className="pc-nav-icon pc-mobile-icon-btn" aria-label="打开菜单"><Icon as={Menu} /></button></Dialog.Trigger>
        <Brand />
        <div className="pc-mobile-header-right">
          {props.highRiskCount > 0 ? (
            <button type="button" className="pc-mobile-risk" aria-label={`药箱有 ${props.highRiskCount} 项高风险，查看药箱体检`} disabled={props.disabled} onClick={() => props.onNavigate('audit')}>
              <TriangleAlert size={13} strokeWidth={2.2} aria-hidden="true" />
              <span>高风险 {props.highRiskCount > 99 ? '99+' : props.highRiskCount}</span>
            </button>
          ) : (
            <button type="button" className="pc-mobile-member-pill" aria-label={`当前成员：${props.memberName}`} disabled={props.disabled} onClick={() => props.onNavigate('profiles')}>
              <span className="pc-mobile-member-dot" aria-hidden="true">{Array.from(props.memberName.trim())[0] ?? '我'}</span>
              <span>{props.memberName}</span>
            </button>
          )}
          <button type="button" className="pc-nav-icon pc-mobile-icon-btn" aria-label="打开设置" title="模型与 MCP 设置" disabled={props.disabled} onClick={props.onSettings}>
            <Icon as={Settings} />
          </button>
        </div>
      </header>
      <nav className="pc-mobile-tabbar" aria-label="底部导航">
        <button
          type="button"
          className="pc-tabbar-item"
          aria-current={props.view === 'chat' ? 'page' : undefined}
          disabled={props.disabled}
          onClick={() => props.onNavigate('chat')}
        >
          <span className="pc-tabbar-pill" aria-hidden="true"><MessageSquareText size={20} strokeWidth={1.9} /></span>
          <span className="pc-tabbar-label">问答</span>
        </button>
        <button
          type="button"
          className="pc-tabbar-item"
          aria-current={props.view === 'audit' ? 'page' : undefined}
          aria-label={props.highRiskCount > 0 ? `家庭药箱，${props.highRiskCount} 项高风险` : '家庭药箱'}
          disabled={props.disabled}
          onClick={() => props.onNavigate('audit')}
        >
          <span className="pc-tabbar-pill" aria-hidden="true">
            <BriefcaseMedical size={20} strokeWidth={1.9} />
            {props.highRiskCount > 0 && <span className="pc-tabbar-badge">{props.highRiskCount > 99 ? '99+' : props.highRiskCount}</span>}
          </span>
          <span className="pc-tabbar-label">药箱</span>
        </button>
        {props.onOpenHandoff && (
          <button
            type="button"
            className="pc-tabbar-item"
            aria-label={props.hasProfile ? '打开就医一页纸' : '建立成员档案以生成就医一页纸'}
            disabled={props.disabled}
            onClick={props.onOpenHandoff}
          >
            <span className="pc-tabbar-pill" aria-hidden="true"><FileText size={20} strokeWidth={1.9} /></span>
            <span className="pc-tabbar-label">就医卡</span>
          </button>
        )}
        <button
          type="button"
          className="pc-tabbar-item"
          aria-current={props.view === 'profiles' ? 'page' : undefined}
          disabled={props.disabled}
          onClick={() => props.onNavigate('profiles')}
        >
          <span className="pc-tabbar-pill" aria-hidden="true"><Users size={20} strokeWidth={1.9} /></span>
          <span className="pc-tabbar-label">家人</span>
        </button>
      </nav>
      <Dialog.Portal>
        <Dialog.Overlay className="pc-menu-overlay" />
        <Dialog.Content className="pc-menu" aria-describedby={undefined} onCloseAutoFocus={event => {
          event.preventDefault();
          const trigger = mobileTrigger.current;
          (trigger?.getClientRects().length ? trigger : sidebarToggle.current)?.focus({ preventScroll: true });
          if (settingsAfterMenuClose.current) {
            settingsAfterMenuClose.current = false;
            props.onSettings();
          }
        }}>
          <div className="pc-sidebar-heading">
            <Dialog.Close asChild><button type="button" className="pc-nav-icon" aria-label="关闭菜单"><Icon as={X} /></button></Dialog.Close>
            <Dialog.Title className="pc-menu-title">TakePill 工作区</Dialog.Title>
          </div>
          <NavigationBody props={props} afterAction={() => setMenuOpen(false)} openSettings={() => { settingsAfterMenuClose.current = true; setMenuOpen(false); }} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </>;
});
