import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';

export type WorkspaceView = 'chat' | 'audit' | 'quick-check' | 'profiles';

type Session = { id: string; title: string };

type WorkspaceNavigationProps = {
  view: WorkspaceView;
  onNavigate: (view: WorkspaceView) => void;
  onNewChat: () => void;
  member: ReactNode;
  sessions: readonly Session[];
  activeSessionId: string | null;
  onSelectSession: (id: string) => void;
  onRenameSession: (id: string, title: string) => void;
  onDeleteSession: (id: string) => void;
  demo: boolean;
  onToggleDemo: () => void;
  onSettings: () => void;
  highRiskCount: number;
  disabled?: boolean;
};

const views = [
  { id: 'chat', title: '安全问答', icon: 'chat' },
  { id: 'audit', title: '家庭药箱与体检', icon: 'cabinet' },
  { id: 'quick-check', title: '买前查一查', icon: 'search' },
  { id: 'profiles', title: '成员档案管理', icon: 'people' },
] as const satisfies readonly { id: WorkspaceView; title: string; icon: string }[];

const paths = {
  chat: 'M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l1.8-3.7a8.5 8.5 0 1 1 15.2-4.8Z M8 10h8m-8 4h5',
  cabinet: 'M9 7V4h6v3 M4 7h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z M12 10v7m-3.5-3.5h7',
  search: 'M16 16l4 4 M17.5 11a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Z M8.5 11l1.7 1.7 3.3-3.3',
  people: 'M16 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2m18 0v-2a4 4 0 0 0-3-3.9M13 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM17 4.2a3.5 3.5 0 0 1 0 6.6',
  panel: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm5 0v16',
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'm6 6 12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  history: 'M3 11a9 9 0 1 1 2 6m-2-2v-4h4m5-4v5l3 2',
  rename: 'm13 6 5 5m-13 8 1-5L16 4a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L10 18l-5 1Z',
  trash: 'M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5',
  demo: 'M9 3h6m-5 0v7l-5 8a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-8V3M8 14h8',
  settings: 'M10 3h4l.6 2.4 2 .9 2.2-1.1 2 3.4-1.7 1.8v2.2l1.7 1.8-2 3.4-2.2-1.1-2 .9L14 20h-4l-.6-2.4-2-.9-2.2 1.1-2-3.4 1.7-1.8v-2.2L3.2 8.6l2-3.4 2.2 1.1 2-.9L10 3Z M14.5 11.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
  warning: 'M10.3 4.8a2 2 0 0 1 3.4 0l7.5 12.7a2 2 0 0 1-1.7 3H4.5a2 2 0 0 1-1.7-3l7.5-12.7ZM12 9v4m0 4h.01',
};

function Icon({ name }: { name: keyof typeof paths }) {
  return <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

function Brand() {
  return <div className="pc-brand">
    <span className="brand-mark" aria-hidden="true"><img src="/icons/icon-192.png" alt="" /></span>
    <div className="pc-brand-text"><strong>PillClear</strong><span>家庭用药安全台</span></div>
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
      <button ref={renameButton} type="button" className="pc-nav-icon" aria-label={`重命名「${session.title}」`} title="重命名" disabled={disabled} onClick={() => { setDraft(session.title); setAction('rename'); }}><Icon name="rename" /></button>
      <button ref={deleteButton} type="button" className="pc-nav-icon" aria-label={`删除「${session.title}」`} title="删除" disabled={disabled} onClick={() => setAction('delete')}><Icon name="trash" /></button>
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

function NavigationBody({ props, compact = false, afterAction, openSettings, openHistory, historyFocus }: {
  props: WorkspaceNavigationProps;
  compact?: boolean;
  afterAction?: () => void;
  openSettings: () => void;
  openHistory?: () => void;
  historyFocus?: RefObject<HTMLHeadingElement | null>;
}) {
  const localHistoryHeading = useRef<HTMLHeadingElement>(null);
  const historyHeading = historyFocus ?? localHistoryHeading;
  const { view, disabled, highRiskCount, demo, member, sessions, activeSessionId } = props;
  function go(action: () => void) { action(); afterAction?.(); }

  return <>
    <div className="pc-nav-body">
      <button type="button" className="pc-nav-control pc-nav-new" title={compact ? '新对话' : undefined} aria-label="新对话" disabled={disabled} onClick={() => go(props.onNewChat)}><Icon name="plus" /><span className="pc-nav-label">新对话</span></button>
      {!compact && <fieldset className="pc-nav-member" disabled={disabled}>{member}</fieldset>}
      <nav className="pc-nav-links" aria-label="工作区">
        {views.map(item => {
          const risk = item.id === 'audit' && highRiskCount > 0;
          const label = risk ? `${item.title}，${highRiskCount} 项高风险` : item.title;
          return <button type="button" key={item.id} className="pc-nav-control" aria-label={label} aria-current={view === item.id ? 'page' : undefined} title={compact ? label : undefined} disabled={disabled} onClick={() => go(() => props.onNavigate(item.id))}>
            <Icon name={item.icon} /><span className="pc-nav-label">{item.title}</span>
            {risk && <span className="pc-nav-risk" aria-hidden="true">{highRiskCount > 99 ? '99+' : highRiskCount}</span>}
          </button>;
        })}
      </nav>
      {compact ? <button type="button" className="pc-nav-control pc-nav-history-open" aria-label="展开对话历史" title="展开对话历史" onClick={openHistory}><Icon name="history" /></button>
        : <section className="pc-history" aria-label="对话历史">
          <h2 className="pc-history-title" tabIndex={-1} ref={historyHeading}>对话历史</h2>
          {sessions.length ? <ul className="pc-history-list">{sessions.map(session => <HistoryRow key={session.id} session={session} current={view === 'chat' && session.id === activeSessionId} disabled={disabled}
            onSelect={() => go(() => props.onSelectSession(session.id))} onRename={title => props.onRenameSession(session.id, title)} onDelete={() => props.onDeleteSession(session.id)} focusHistory={() => historyHeading.current?.focus()} />)}</ul>
            : <p className="pc-history-empty">{demo ? '演示对话不保存到历史' : '暂无对话'}</p>}
        </section>}
    </div>
    <div className="pc-nav-bottom">
      <button type="button" className="pc-nav-control pc-nav-demo" role="switch" aria-label="免 Key Demo" aria-checked={demo} title={compact ? `免 Key Demo：${demo ? '已开启' : '未开启'}` : undefined} disabled={disabled} onClick={() => go(props.onToggleDemo)}><Icon name="demo" /><span className="pc-nav-label">免 Key Demo</span><span className="pc-nav-switch" aria-hidden="true" /></button>
      <button type="button" className="pc-nav-control" aria-label="模型与 MCP 设置" title={compact ? '模型与 MCP 设置' : undefined} disabled={disabled} onClick={openSettings}><Icon name="settings" /><span className="pc-nav-label">模型与 MCP 设置</span></button>
    </div>
  </>;
}

export function WorkspaceNavigation(props: WorkspaceNavigationProps) {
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
    <aside className="pc-sidebar" data-compact={compact} aria-label="PillClear 侧栏">
      <div className="pc-sidebar-heading">
        <Brand />
        <button ref={sidebarToggle} type="button" className="pc-nav-icon" aria-label={compact ? '展开侧栏' : '折叠侧栏'} title={compact ? '展开侧栏' : '折叠侧栏'} aria-controls={sidebarId} aria-expanded={!compact} onClick={() => setCompact(value => !value)}><Icon name="panel" /></button>
      </div>
      <div className="pc-sidebar-content" id={sidebarId}>
        <NavigationBody props={props} compact={compact} openSettings={props.onSettings} historyFocus={desktopHistoryHeading} openHistory={() => { focusHistoryOnExpand.current = true; setCompact(false); }} />
      </div>
    </aside>
    <Dialog.Root open={menuOpen} onOpenChange={setMenuOpen}>
      <header className="pc-mobile-header">
        <Dialog.Trigger asChild><button ref={mobileTrigger} type="button" className="pc-nav-icon" aria-label="打开菜单"><Icon name="menu" /></button></Dialog.Trigger>
        <Brand />
        {props.highRiskCount > 0 && <button type="button" className="pc-mobile-risk" aria-label={`药箱有 ${props.highRiskCount} 项高风险，查看药箱体检`} disabled={props.disabled} onClick={() => props.onNavigate('audit')}><Icon name="warning" /><span>高风险 {props.highRiskCount > 99 ? '99+' : props.highRiskCount}</span></button>}
      </header>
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
            <Dialog.Close asChild><button type="button" className="pc-nav-icon" aria-label="关闭菜单"><Icon name="close" /></button></Dialog.Close>
            <Dialog.Title className="pc-menu-title">PillClear 工作区</Dialog.Title>
          </div>
          <NavigationBody props={props} afterAction={() => setMenuOpen(false)} openSettings={() => { settingsAfterMenuClose.current = true; setMenuOpen(false); }} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </>;
}
