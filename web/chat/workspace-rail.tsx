import { useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ChevronRight,
  Check,
  FolderOpen,
  MessageSquare,
  CalendarClock,
  Orbit,
  PanelLeftClose,
  Pencil,
  Plug,
  Search,
  Settings,
  Sparkles,
  SquarePen,
  Trash2,
  X,
} from 'lucide-react';
import { Brand, Button, Dialog, IconButton, TextField } from '../ui';

export type WorkspaceThreadItem = {
  id: string;
  title: string;
  updatedAt: number;
  archived?: boolean;
  project?: string;
  executionMode?: 'direct' | 'team';
  forkedFrom?: { conversation:string; point:string };
};

export type DirectProject = {id:string;label:string;cwd:string;sandbox:'read-only'|'workspace-write'};

type Localize = (en: string, zh: string) => string;

function formatRelativeTime(timestamp: number, L: Localize): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  const diff = Math.max(0, Date.now() - timestamp);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return L('Now', '刚刚');
  if (minutes < 60) return L(`${minutes}m`, `${minutes}分`);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return L(`${hours}h`, `${hours}小时`);
  const days = Math.floor(hours / 24);
  if (days === 1) return L('Yesterday', '昨天');
  if (days < 7) return L(`${days}d`, `${days}天`);
  const d = new Date(timestamp);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function isToday(timestamp: number): boolean {
  const d = new Date(timestamp);
  const now = new Date();
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

export function WorkspaceRail({
  L,
  open,
  mobile,
  onCollapse,
  activeMode,
  activeId,
  threads,
  switching,
  user,
  onNewDirectThread,
  onListProjects,
  onOpenRoppoHub,
  onSelectThread,
  onRenameThread,
  onDeleteThread,
}: {
  L: Localize;
  open: boolean;
  mobile: boolean;
  onCollapse: () => void;
  activeMode: 'direct' | 'team';
  activeId: string | null;
  threads: WorkspaceThreadItem[];
  switching: boolean;
  user: string;
  onNewDirectThread: (project?:string) => void;
  onListProjects: () => Promise<DirectProject[]>;
  onOpenRoppoHub: () => void;
  onSelectThread: (id: string) => void;
  onRenameThread: (id: string, title: string) => Promise<void>;
  onDeleteThread: (id: string) => Promise<void>;
}) {
  const [projectPicker,setProjectPicker]=useState(false);
  const [projects,setProjects]=useState<DirectProject[]|null>(null);
  const [projectError,setProjectError]=useState(false);
  const openProjects = async () => {
    setProjectPicker(true);
    setProjects(null);
    setProjectError(false);
    try { setProjects(await onListProjects()); } catch { setProjectError(true); }
  };
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [action, setAction] = useState<{kind: 'rename' | 'delete'; id: string; title: string} | null>(null);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const formId = useId();
  const actionForm = useRef<HTMLFormElement>(null);
  const actionButton = useRef<HTMLButtonElement>(null);
  const rail = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (action?.kind !== 'rename') return;
    const input = actionForm.current?.querySelector('input');
    input?.focus({preventScroll: true});
    input?.select();
  }, [action]);

  const directThreads = useMemo(() => {
    const q = query.trim().toLowerCase();
    return threads
      .filter((t) => (t.executionMode === 'direct' || t.forkedFrom) && !t.archived)
      .filter((t) => !q || (t.title || '').toLowerCase().includes(q));
  }, [threads, query]);

  const hubActive = activeMode === 'team' && !threads.find(t=>t.id===activeId)?.forkedFrom;
  const todayThreads = directThreads.filter((t) => isToday(t.updatedAt));
  const earlierThreads = directThreads.filter((t) => !isToday(t.updatedAt));

  function openAction(kind: 'rename' | 'delete', thread: WorkspaceThreadItem, title: string, button: HTMLButtonElement) {
    actionButton.current = button;
    setName(thread.title);
    setError('');
    setAction({kind, id:thread.id, title});
  }

  async function submitAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || saving || (action.kind === 'rename' && !name.trim())) return;
    setSaving(true);
    setError('');
    try {
      if (action.kind === 'rename') await onRenameThread(action.id, name.trim());
      else await onDeleteThread(action.id);
      setAction(null);
    } catch (issue) {
      if (issue instanceof Error && issue.message === 'conversation_busy') {
        setError(L('Stop the current work before deleting this conversation.', '请先停止当前任务，再删除会话。'));
      } else {
        setError(action.kind === 'rename'
          ? L('Couldn’t rename the conversation. Try again.', '重命名失败，请重试。')
          : L('Couldn’t delete the conversation. Try again.', '删除失败，请重试。'));
      }
    } finally {
      setSaving(false);
    }
  }

  const renderThreadRow = (thread: WorkspaceThreadItem) => {
    const selected = activeId === thread.id;
    const title = thread.title?.trim() || L('New thread', '新线程');
    if (action?.kind === 'rename' && action.id === thread.id) return (
      <form className="ws-thread-item ws-thread-rename" key={thread.id} ref={actionForm} onSubmit={submitAction}
        onKeyDown={event=>{if(event.key==='Escape' && !event.nativeEvent.isComposing && !saving)setAction(null)}}>
        <TextField label={L('Conversation name','会话名称')} required maxLength={100}
          disabled={saving} value={name} onChange={event=>setName(event.target.value)} />
        <IconButton type="submit" disabled={saving || !name.trim()} label={L('Save','保存')}><Check size={14}/></IconButton>
        <IconButton disabled={saving} label={L('Cancel','取消')} onClick={()=>setAction(null)}><X size={14}/></IconButton>
        {error && <p className="ws-thread-error" role="alert">{error}</p>}
      </form>
    );
    return (
      <div className="ws-thread-item" key={thread.id}>
        <button
          type="button"
          className="ws-thread-row"
          data-active={selected || undefined}
          aria-current={selected ? 'page' : undefined}
          onClick={() => {
            onSelectThread(thread.id);
            if (mobile) onCollapse();
          }}
        >
          <MessageSquare size={14} className="ws-thread-icon" aria-hidden="true" />
          <span className="ws-thread-title">{title}</span>
          <time className="ws-thread-time" dateTime={new Date(thread.updatedAt).toISOString()}>
            {formatRelativeTime(thread.updatedAt, L)}
          </time>
        </button>
        <div className="ws-thread-actions">
          <IconButton label={L('Rename ', '重命名 ') + title} onClick={event => openAction('rename', thread, title, event.currentTarget)}>
            <Pencil size={14} aria-hidden="true" />
          </IconButton>
          <IconButton className="ws-thread-delete" label={L('Delete ', '删除 ') + title} onClick={event => openAction('delete', thread, title, event.currentTarget)}>
            <Trash2 size={14} aria-hidden="true" />
          </IconButton>
        </div>
      </div>
    );
  };

  return (
    <aside
      ref={rail}
      id="workspace-rail"
      className="ws-rail roppo-ui"
      data-open={open || undefined}
      inert={!open}
      aria-hidden={!open || undefined}
      aria-label={L('Workspace navigation', '工作台导航')}
    >
      <div className="ws-rail-top">
        <a href="/chat" className="ws-rail-brand" aria-label="Roppo">
          <Brand />
        </a>
        <IconButton
          label={mobile ? L('Close sidebar', '关闭边栏') : L('Collapse sidebar', '收起边栏')}
          onClick={onCollapse}
        >
          {mobile ? <X size={17} /> : <PanelLeftClose size={17} />}
        </IconButton>
      </div>

      {/* Primary Action: New Direct Harness Thread */}
      <div className="ws-rail-actions">
        <button
          type="button"
          className="ws-new-thread"
          disabled={switching}
          onClick={() => {
            onNewDirectThread();
            if (mobile) onCollapse();
          }}
        >
          <SquarePen size={15} aria-hidden="true" />
          <span>{L('New thread', '新线程')}</span>
        </button>

        <button
          type="button"
          className="ws-hub-portal"
          data-active={hubActive || undefined}
          disabled={switching}
          aria-current={hubActive ? 'page' : undefined}
          onClick={() => {
            onOpenRoppoHub();
            if (mobile) onCollapse();
          }}
        >
          <Orbit size={17} aria-hidden="true" />
          <span>{L('Personal assistant', '个人助理')}</span>
          <ChevronRight size={14} className="ws-hub-chevron" aria-hidden="true" />
        </button>
      </div>

      {/* Quick Codex-style Workspace Links */}
      <nav className="ws-quick-nav" aria-label={L('Workspace tools', '工作区快捷入口')}>
        <button type="button" className="ws-quick-link" disabled={switching} onClick={()=>void openProjects()}>
          <FolderOpen size={15} aria-hidden="true" />
          <span>{L('Open existing project','打开已有项目')}</span>
        </button>
        <a href="/chat#schedules" className="ws-quick-link" onClick={mobile ? onCollapse : undefined}>
          <CalendarClock size={15} aria-hidden="true" />
          <span>{L('Scheduled tasks', '定时任务')}</span>
        </a>
        <a href="/configure#worker-templates" className="ws-quick-link" onClick={mobile ? onCollapse : undefined}>
          <Sparkles size={15} aria-hidden="true" />
          <span>{L('Templates & skills', '技能与模板')}</span>
        </a>
        <a href="/configure#connectors" className="ws-quick-link" onClick={mobile ? onCollapse : undefined}>
          <Plug size={15} aria-hidden="true" />
          <span>{L('Connectors', '连接与工具')}</span>
        </a>
      </nav>

      {/* Direct Harness Threads Section */}
      <div className="ws-threads-section">
        <div className="ws-threads-head">
          <span>{L('Threads', '线程')}</span>
          <button
            type="button"
            className="ws-threads-search-btn"
            aria-label={L('Filter threads', '筛选线程')}
            aria-pressed={searching}
            onClick={() => {
              setSearching((v) => !v);
              if (searching) setQuery('');
            }}
          >
            {searching ? <X size={13} /> : <Search size={13} />}
          </button>
        </div>

        {searching && (
          <div className="ws-threads-search">
            <Search size={13} aria-hidden="true" />
            <input
              type="text"
              value={query}
              autoFocus
              placeholder={L('Search threads…', '搜索线程…')}
              aria-label={L('Search threads', '搜索线程')}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}

        <div className="ws-threads-scroll">
          {todayThreads.length > 0 && (
            <div className="ws-threads-group">
              <h4>{L('Today', '今天')}</h4>
              {todayThreads.map(renderThreadRow)}
            </div>
          )}
          {earlierThreads.length > 0 && (
            <div className="ws-threads-group">
              <h4>{L('Earlier', '更早')}</h4>
              {earlierThreads.map(renderThreadRow)}
            </div>
          )}
          {directThreads.length === 0 && (
            <div className="ws-threads-empty">
              {query ? (
                <span>{L('No matching threads', '未找到匹配线程')}</span>
              ) : (
                <button type="button" className="ws-threads-start" disabled={switching} onClick={() => {
                  onNewDirectThread();
                  if (mobile) onCollapse();
                }}>
                  {L('Start your first thread', '新建第一个编程线程')}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Rail Footer */}
      <footer className="ws-rail-footer">
        <a href="/configure#general" className="ws-footer-settings" onClick={mobile ? onCollapse : undefined}>
          <Settings size={15} aria-hidden="true" />
          <span>{L('Settings', '设置')}</span>
        </a>
        <div className="studio-footer-row">
          <a href="/account" className="account-link" title={L('Account', '账户')}>
            <span className="account-initial">{Array.from(user)[0]?.toUpperCase() || 'R'}</span>
            <span>{user}</span>
          </a>
        </div>
      </footer>
      <Dialog open={projectPicker} className="ws-thread-dialog" title={L('Open existing project','打开已有项目')}
        closeLabel={L('Close','关闭')} onClose={()=>setProjectPicker(false)}>
        {projectError ? <p role="alert">{L('Could not load projects.','无法加载项目。')}</p>
          : projects===null ? <p role="status">{L('Loading projects…','正在加载项目…')}</p>
          : projects.length===0 ? <p>{L('No accessible project folders.','没有可打开的项目目录。')}</p>
          : projects.map(p=><button key={p.id} type="button" className="ws-project-option"
              onClick={()=>{setProjectPicker(false);onNewDirectThread(p.id);if(mobile)onCollapse();}}>
              <strong>{p.label}</strong><span>{p.sandbox==='read-only'?L('Read only','只读'):L('Writable','可写')}</span>
              <small>{p.cwd}</small>
            </button>)}
      </Dialog>
      <Dialog open={action?.kind === 'delete'} className="ws-thread-dialog"
        role="alertdialog" title={L('Delete conversation?', '删除会话？')}
        closeLabel={L('Close', '关闭')}
        onClose={() => { if (!saving) setAction(null); }}
        onAfterClose={() => {
          const opener = actionButton.current;
          const fallback = rail.current?.querySelector<HTMLButtonElement>('.ws-thread-row[data-active=true]') ??
            rail.current?.querySelector<HTMLButtonElement>('.ws-new-thread');
          (opener?.isConnected ? opener : fallback)?.focus({preventScroll: true});
        }}
        footer={<>
          <Button disabled={saving} onClick={() => setAction(null)}>{L('Cancel', '取消')}</Button>
          <Button className="ws-thread-delete" type="submit" form={formId} tone="secondary" busy={saving}>
            {L('Delete','删除')}
          </Button>
        </>}>
        {action?.kind === 'delete' && <form id={formId} onSubmit={submitAction}>
          <p>{L('“' + action.title + '” will be removed from the conversation list and its link will no longer open.',
              '「' + action.title + '」将从会话列表移除，原会话链接会失效。')}</p>
          {error && <p className="ws-thread-error" role="alert">{error}</p>}
        </form>}
      </Dialog>
    </aside>
  );
}
