import { InputControl } from '../ui/controls.tsx';
import { useState } from 'react';
import {
  Activity,
  Inbox,
  ListChecks,
  BookOpen,
  UserRoundCog,
  ArrowLeft,
  Boxes,
  Brain,
  Cable,
  ChartColumn,
  ChevronRight,
  Database,
  FileDiff,
  FileSliders,
  FolderKanban,
  Gauge,
  Globe,
  Keyboard,
  LayoutGrid,
  LayoutPanelLeft,
  Link2,
  MessageSquareText,
  MessagesSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Radio,
  Search,
  Server,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Users,
  Workflow,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  Brand,
  CheckField,
  ChoiceGroup,
  IconButton,
  NavLink,
  Popover,
  SelectionIndicator,
  SwitchView,
} from '../ui';
import { setWorkerDiffPreference, useWorkerDiffPreference } from './worker-diff-preference.ts';
import { AgentAvatar } from './agent-avatar.tsx';
import { SidebarSeparator } from './sidebar-separator.tsx';
import { workspaceGroups } from './workspace-settings.tsx';
import { spaceRequest, type ChatSpace } from './chat-settings.tsx';
import { modifierEnterLabel, parseSendShortcut, type SendShortcut } from './send-shortcut.ts';
import { useAppearance, useAppearanceMode } from './appearance-store.ts';

type L = (en: string, zh: string) => string;
type Agent = { id: string; label: string; kind: 'worker' | 'router' };
type Entry = { key: string; name: string; icon: LucideIcon; match?: (path: string) => boolean; keywords?: string };

/**
 * Reorganized into 5 clear functional domains while preserving every existing
 * #hash route and deep-link compatibility.
 */
function sections(L: L, views: { id: string; label: string }[], query: string) {
  const row = (key: string, name: string, icon: LucideIcon, match?: Entry['match'], keywords?: string): Entry => ({
    key,
    name,
    icon,
    match,
    keywords,
  });
  const workspaceItems = workspaceGroups(L).flatMap((group) => group.items);
  return [
    {
      name: L('Experience & Preferences', '外观与体验'),
      rows: [
        row(
          'general',
          L('General', '通用'),
          SlidersHorizontal,
          (hash) => hash === 'general' || hash === 'advanced/chat',
          L(
            'Send message keyboard shortcut Enter Chat display Detailed Simple Task progress reporting File changes diff language',
            '发送消息 快捷键 回车 Enter 对话显示 详细 简洁 任务进度汇报 文件改动 差异 diff 语言 个性化',
          ),
        ),
        row('appearance', L('Appearance', '外观'), Sun, undefined, L('Theme colors fonts motion dark light glass', '主题 颜色 字体 动效 浅色 深色')),
        row('advanced/memory', L('Memory & prefs', '记忆与偏好'), Brain, undefined, L('Memory learning profile context', '记忆 学习 偏好')),
        ...(query
          ? [
              row(
                'advanced/chat',
                L('Conversations and context', '对话与上下文'),
                MessagesSquare,
                undefined,
                L('Chat preferences reset', '对话设置 清空'),
              ),
            ]
          : []),
      ],
    },
    {
      name: L('Agents & Models', '智能体与模型'),
      rows: [
        row(
          'team',
          L('Agent team', 'Agent 团队'),
          Users,
          (h) => h === 'team' || h.startsWith('team/') || h.startsWith('execution/configuration'),
          L('Router workers roles', '团队 路由器 执行者'),
        ),
        row('worker-templates', L('Worker templates', 'Worker 模板'), UserRoundCog),
        row('models', L('Model connections', '模型连接'), Boxes, undefined, L('Providers API keys LLM', '模型 服务商 API')),
        row('prompts', L('Behavior rules', '行为规则'), FileSliders, undefined, L('System prompts instructions', '提示词 规则')),
        row(
          'advanced/configuration',
          L('Run & routing config', '运行与决策配置'),
          Gauge,
          undefined,
          L('Configuration editor decision layer Jev routing', '配置编辑器 决策层 消息前置判断 Jev 思考强度 执行者上限'),
        ),
      ],
    },
    {
      name: L('Work & Automation', '工作与自动化'),
      rows: [
        row('attention', L('Needs my attention', '待我处理'), Inbox, undefined, L('Work inbox approvals replies', '工作收件箱 审批 回复')),
        row(
          'execution-trace',
          L('Task progress', '任务进度'),
          ListChecks,
          (h) => h === 'execution-trace' || h.startsWith('execution-trace/'),
          L('Execution trace progress tree', '任务进展 执行记录 任务树'),
        ),
        row('methods', L('Reminders & methods', '提醒与方法'), BookOpen, undefined, L('Plans goals reusable methods', '计划与方法 目标 常用方法')),
        row('automations', L('Automations', '自动化'), Workflow, undefined, L('Schedules triggers webhooks', '定时任务 触发器 自动化')),
      ],
    },
    {
      name: L('Integrations', '连接与扩展'),
      rows: [
        row('connectors', L('Connectors', '连接器'), Link2, (h) => h === 'connectors' || h === 'connectors/access'),
        row('devices', L('Devices', '设备连接'), Server, undefined, L('SSH remote servers machines tags', 'SSH 远程 主机 服务器 机器 标签 用途')),
        row('integrations/library', L('Tools & MCP', '工具与 MCP'), Plug, (h) => h.startsWith('integrations')),
        row('connections', L('Conversation entries', '会话入口'), Cable),
        ...views.map((v) => row('plugin/' + v.id, v.label, LayoutGrid)),
      ],
    },
    {
      name: L('Observability & System', '观测与系统'),
      rows: [
        row(
          'tasks/history',
          L('Activity log', '运行记录'),
          Activity,
          (h) => h === 'execution' || (h.startsWith('tasks') && h !== 'tasks/statistics'),
        ),
        row(
          'tasks/statistics',
          L('Usage statistics', '使用统计'),
          ChartColumn,
          undefined,
          L('Tokens usage charts model calls', 'Token 用量 趋势 模型调用'),
        ),
        row(
          'workspace',
          L('Workspace & system', '工作区与环境'),
          Server,
          (h) => h === 'workspace' || h === 'advanced' || workspaceItems.some((item) => item.hash === h),
          L('Browser host runtime delivery json revisions', '浏览器 主机 隔离 发布 原始配置 版本记录'),
        ),
        ...(query
          ? workspaceItems.map((item) =>
              row(
                item.hash,
                item.name,
                item.Icon,
                undefined,
                (item.desc ?? '') +
                  (item.hash === 'advanced/intake' ? ' ' + L('Find tasks in messages', '从消息中发现任务') : ''),
              ),
            )
          : []),
      ],
    },
  ];
}

export function ChatMemberPicker({
  L,
  participants,
  selected,
  select,
}: {
  L: L;
  participants: Agent[];
  selected: string;
  select: (id: string) => void;
}) {
  return (
    <Popover label={L('Switch conversation', '切换对话')} trigger={<Users size={19} />}>
      {(dismiss) => (
        <div className="members">
          <h3>{L('Conversations', '对话')}</h3>
          {participants.map((person) => (
            <button
              type="button"
              className="member"
              key={person.id}
              title={person.label}
              aria-label={person.label}
              aria-pressed={selected === person.id}
              onClick={() => {
                dismiss();
                select(person.id);
              }}
            >
              <AgentAvatar id={person.id} kind={person.kind} size={28} />
              <span>{person.label}</span>
            </button>
          ))}
        </div>
      )}
    </Popover>
  );
}

export function StudioRail({
  L,
  hash,
  expanded,
  expand,
  mobile,
  open,
  close,
  views,
  user,
}: {
  L: L;
  hash: string;
  expanded: boolean;
  expand: (value: boolean) => void;
  mobile: boolean;
  open: boolean;
  close: () => void;
  views: { id: string; label: string }[];
  user: string;
}) {
  const [search, setSearch] = useState('');
  const [, setAppearance] = useAppearance();
  const currentMode = useAppearanceMode();
  const query = search.trim().toLowerCase();
  const groups = sections(L, views, query)
    .map((group) => ({
      ...group,
      rows: group.rows.filter((item) => (item.name + ' ' + (item.keywords ?? '')).toLowerCase().includes(query)),
    }))
    .filter((group) => group.rows.length);

  const toggleTheme = () => {
    const next = currentMode === 'dark' ? 'light' : 'dark';
    setAppearance((previous) => ({ ...previous, mode: next }));
  };

  return (
    <aside
      id="function-navigation"
      className="studio-rail roppo-ui"
      inert={mobile && !open}
      aria-label={L('Settings navigation', '设置导航')}
    >
      <div className="studio-brandbar">
        <a href="/chat" aria-label="Roppo">
          <Brand />
        </a>
        <IconButton
          label={
            mobile
              ? L('Close navigation', '关闭导航')
              : expanded
                ? L('Collapse sidebar', '收起边栏')
                : L('Expand sidebar', '展开边栏')
          }
          onClick={() => (mobile ? close() : expand(!expanded))}
        >
          {mobile ? <X /> : expanded ? <PanelLeftClose /> : <PanelLeftOpen />}
        </IconButton>
      </div>
      <SwitchView scope="panel">
        <div className="rail-body">
          <a className="return-chat" href="/chat">
            <ArrowLeft size={17} />
            <span>{L('Back to chat', '返回对话')}</span>
          </a>
          <h2 className="rail-title">{L('Settings', '设置')}</h2>
          <label className="settings-find">
            <Search size={16} />
            <InputControl
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={L('Find settings', '查找设置')}
              aria-label={L('Find settings', '查找设置')}
            />
          </label>
          <nav className="studio-settings-links" aria-label={L('Settings', '设置')}>
            {groups.map((group) => (
              <section key={group.name}>
                <h3>{group.name}</h3>
                <div className="nav-track">
                  <SelectionIndicator selector="a[aria-current]" selection={hash + search} />
                  {group.rows.map(({ key, name, icon: Icon, match }) => (
                    <NavLink
                      key={key}
                      href={'/configure#' + key}
                      onClick={() => {
                        if (mobile) close();
                      }}
                      icon={<Icon size={17} />}
                      title={name}
                      aria-label={name}
                      current={match ? match(hash) : hash === key || hash.startsWith(key + '/')}
                    >
                      {name}
                    </NavLink>
                  ))}
                </div>
              </section>
            ))}
            {query && !groups.length && <p role="status">{L('No matches', '没有匹配的设置')}</p>}
          </nav>
        </div>
      </SwitchView>
      <footer className="studio-footer">
        <div className="studio-footer-row">
          <a href="/account" className="account-link" title={L('Account', '账户')}>
            <span className="account-initial">{Array.from(user)[0]?.toUpperCase() || 'R'}</span>
            <span>{user}</span>
          </a>
          <button
            type="button"
            className="studio-theme-toggle"
            onClick={toggleTheme}
            aria-label={
              currentMode === 'dark' ? L('Switch to light mode', '切换浅色外观') : L('Switch to dark mode', '切换深色外观')
            }
            title={
              currentMode === 'dark' ? L('Switch to light mode', '切换浅色外观') : L('Switch to dark mode', '切换深色外观')
            }
          >
            {currentMode === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </div>
      </footer>
      <SidebarSeparator
        pane="navigation"
        controls="function-navigation"
        label={L('Sidebar', '边栏')}
        expandNavigation={() => expand(true)}
      />
    </aside>
  );
}

function MiniWindow({ type }: { type: 'group' | 'agents' }) {
  return (
    <div aria-hidden="true" className={'mini-window mini-' + type}>
      <i className="mini-menu">
        <b />
        <b />
        <b />
      </i>
      <i className="mini-work">
        <b />
        <b />
        <em />
      </i>
    </div>
  );
}

export function General({
  lang,
  setLang,
  display,
  detailMode,
  progressMode,
  L,
  onDisplayChange,
  onDetailModeChange,
  onProgressModeChange,
  openWorkspaces,
  onPersonalize,
  sendShortcut,
  onSendShortcutChange,
}: {
  onDisplayChange: (value: 'group' | 'agents') => void;
  onDetailModeChange: (value: ChatSpace['detailMode']) => Promise<void>;
  onProgressModeChange: (value: ChatSpace['progressMode']) => Promise<void>;
  openWorkspaces: () => void;
  onPersonalize?: () => void;
  lang: string;
  setLang: (lang: 'en' | 'zh-CN') => void;
  display: 'group' | 'agents';
  detailMode: ChatSpace['detailMode'];
  progressMode: ChatSpace['progressMode'];
  sendShortcut: SendShortcut;
  onSendShortcutChange: (value: SendShortcut) => void;
  L: L;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const shortcutLabel = L('Send message shortcut', '发送消息快捷键');
  const detailLabel = L('Chat display', '对话显示');
  const progressLabel = L('Task progress reporting', '任务进度汇报');
  const workerDiff = useWorkerDiffPreference();
  const diffLabel = L('File changes', '文件改动');

  async function changeDisplay(value: 'group' | 'agents') {
    if (saving || display === value) return;
    const previous = display;
    setSaving(true);
    setError('');
    onDisplayChange(value);
    try {
      await spaceRequest({ display: value }, 'PATCH');
      window.dispatchEvent(new Event('roppo:chat-space'));
    } catch {
      onDisplayChange(previous);
      setError(L('Could not save the layout. Try again.', '未能保存布局，请重试。'));
    } finally {
      setSaving(false);
    }
  }

  async function changeDetailMode(value: ChatSpace['detailMode']) {
    if (saving || detailMode === value) return;
    setSaving(true);
    setError('');
    try {
      await onDetailModeChange(value);
    } catch {
      setError(L('Could not save the chat display. Try again.', '未能保存对话显示，请重试。'));
    } finally {
      setSaving(false);
    }
  }

  async function changeProgressMode(value: ChatSpace['progressMode']) {
    if (saving || progressMode === value) return;
    setSaving(true);
    setError('');
    try {
      await onProgressModeChange(value);
    } catch {
      setError(L('Could not save progress reporting. Try again.', '未能保存进度汇报设置，请重试。'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="general-scroll roppo-ui">
      <article className="general">
        <header className="lg-settings-header">
          <h1>{L('General', '通用')}</h1>
        </header>

        {/* Group 1: Personalization & Language */}
        <section className="lg-settings-group">
          <div className="lg-settings-group-head">
            <h2>{L('Personalization & language', '个性化与语言')}</h2>
          </div>
          <div className="lg-settings-card">
            {onPersonalize && (
              <div className="lg-settings-row">
                <div className="lg-settings-row-copy">
                  <span className="lg-settings-row-icon lg-settings-row-icon--accent">
                    <Sparkles size={17} />
                  </span>
                  <div className="lg-settings-row-text">
                    <h3>{L('Personalization', '个性化 Roppo')}</h3>
                  </div>
                </div>
                <div className="lg-settings-row-control">
                  <button type="button" className="lg-settings-row-action" onClick={onPersonalize}>
                    {L('Personalize', '去设置')}
                    <ChevronRight size={15} aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
            <div className="lg-settings-row">
              <div className="lg-settings-row-copy">
                <span className="lg-settings-row-icon">
                  <Globe size={17} />
                </span>
                <div className="lg-settings-row-text">
                  <h3>{L('Language', '界面语言')}</h3>
                </div>
              </div>
              <div className="lg-settings-row-control">
                <ChoiceGroup
                  label={L('Language', '语言')}
                  value={lang}
                  onChange={(v) => setLang(v === 'en' ? 'en' : 'zh-CN')}
                  choices={[
                    { value: 'zh-CN', label: '简体中文' },
                    { value: 'en', label: 'English' },
                  ]}
                />
              </div>
            </div>
          </div>
        </section>

        {/* Group 2: Conversation & Interaction */}
        <section className="lg-settings-group">
          <div className="lg-settings-group-head">
            <h2>{L('Conversation & interaction', '对话与交互体验')}</h2>
          </div>
          <div className="lg-settings-card">
            <div className="lg-settings-row">
              <div className="lg-settings-row-copy">
                <span className="lg-settings-row-icon">
                  <Keyboard size={17} />
                </span>
                <div className="lg-settings-row-text">
                  <h3>{shortcutLabel}</h3>
                </div>
              </div>
              <div className="lg-settings-row-control">
                <ChoiceGroup
                  label={shortcutLabel}
                  value={sendShortcut}
                  onChange={(value) => onSendShortcutChange(parseSendShortcut(value))}
                  choices={[
                    { value: 'enter', label: 'Enter' },
                    { value: 'modifier-enter', label: modifierEnterLabel },
                  ]}
                />
              </div>
            </div>

            <div className="lg-settings-row">
              <div className="lg-settings-row-copy">
                <span className="lg-settings-row-icon">
                  <MessageSquareText size={17} />
                </span>
                <div className="lg-settings-row-text">
                  <h3>{detailLabel}</h3>
                  <small>{L('Detailed includes tool calls and thinking trace', '详细模式包含工具调用与思考过程')}</small>
                </div>
              </div>
              <div className="lg-settings-row-control">
                <ChoiceGroup
                  label={detailLabel}
                  value={detailMode}
                  onChange={changeDetailMode}
                  choices={[
                    { value: 'detailed', label: L('Detailed', '详细'), disabled: saving },
                    { value: 'simple', label: L('Simple', '简洁'), disabled: saving },
                  ]}
                />
              </div>
            </div>

            <div className="lg-settings-row">
              <div className="lg-settings-row-copy">
                <span className="lg-settings-row-icon lg-settings-row-icon--emerald">
                  <Radio size={17} />
                </span>
                <div className="lg-settings-row-text">
                  <h3>{progressLabel}</h3>
                  <small>{L('Choose live milestone updates or completion summary', '由 Router 自主同步进度或仅完成后汇报')}</small>
                </div>
              </div>
              <div className="lg-settings-row-control">
                <ChoiceGroup
                  label={progressLabel}
                  value={progressMode}
                  onChange={changeProgressMode}
                  choices={[
                    { value: 'completion', label: L('On completion', '完成后汇报'), disabled: saving },
                    { value: 'autonomous', label: L('Router decides', 'Router 自主汇报'), disabled: saving },
                  ]}
                />
              </div>
            </div>

            <div className="lg-settings-row">
              <div className="lg-settings-row-copy">
                <span className="lg-settings-row-icon lg-settings-row-icon--amber">
                  <FileDiff size={17} />
                </span>
                <div className="lg-settings-row-text">
                  <h3>{diffLabel}</h3>
                </div>
              </div>
              <div className="lg-settings-row-control">
                <CheckField
                  label={diffLabel}
                  appearance="switch"
                  hideLabel
                  checked={workerDiff}
                  onChange={(event) => setWorkerDiffPreference(event.currentTarget.checked)}
                />
              </div>
            </div>

            <div className="lg-settings-row lg-settings-row--stacked">
              <div className="lg-settings-row-copy">
                <span className="lg-settings-row-icon">
                  <LayoutPanelLeft size={17} />
                </span>
                <div className="lg-settings-row-text">
                  <h3>{L('Chat layout', '对话布局')}</h3>
                </div>
              </div>
              <ChoiceGroup
                appearance="tiles"
                label={L('Chat layout', '对话布局')}
                value={display}
                onChange={changeDisplay}
                choices={[
                  {
                    value: 'agents',
                    label: L('Agent list', 'Agent 列表'),
                    visual: <MiniWindow type="agents" />,
                    disabled: saving,
                  },
                  {
                    value: 'group',
                    label: L('Group chat', '群聊'),
                    visual: <MiniWindow type="group" />,
                    disabled: saving,
                  },
                ]}
              />
            </div>
          </div>
        </section>

        {/* Group 3: Data & Workspace */}
        <section className="lg-settings-group">
          <div className="lg-settings-group-head">
            <h2>{L('Data & workspace', '数据与工作区')}</h2>
          </div>
          <div className="lg-settings-card">
            <div className="lg-settings-row">
              <div className="lg-settings-row-copy">
                <span className="lg-settings-row-icon">
                  <Database size={17} />
                </span>
                <div className="lg-settings-row-text">
                  <h3>{L('Conversations and context', '对话与上下文')}</h3>
                  <small>{L('Clear chat history or reset context cache', '清理历史会话或重置上下文缓存')}</small>
                </div>
              </div>
              <div className="lg-settings-row-control">
                <a className="lg-settings-row-action" href="/configure#advanced/chat">
                  {L('Manage data', '数据管理')}
                  <ChevronRight size={15} aria-hidden="true" />
                </a>
              </div>
            </div>

            <div className="lg-settings-row">
              <div className="lg-settings-row-copy">
                <span className="lg-settings-row-icon">
                  <FolderKanban size={17} />
                </span>
                <div className="lg-settings-row-text">
                  <h3>{L('Workspace', '当前工作区')}</h3>
                </div>
              </div>
              <div className="lg-settings-row-control">
                <button type="button" className="lg-settings-row-action" onClick={openWorkspaces}>
                  {L('Choose workspace', '选择工作区')}
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </section>

        {error && <p role="alert">{error}</p>}
      </article>
    </div>
  );
}
