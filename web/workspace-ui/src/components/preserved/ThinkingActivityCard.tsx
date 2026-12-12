import { useInterfacePreferences } from '../../live/interfacePreferences';
import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  ChevronRight,
  Code2,
  FilePenLine,
  FolderOpen,
  GitFork,
  Globe,
  Image as ImageIcon,
  ListChecks,
  Plug,
  Search,
  TerminalSquare,
  Wrench,
} from 'lucide-react';
import github from '../../assets/brands/github-black.svg';
import docker from '../../assets/brands/docker-docs.png';
import gitlab from '../../assets/brands/gitlab-docs.png';
import slack from '../../assets/brands/slack.png';
import feishu from '../../assets/brands/feishu.ico';
import linear from '../../assets/brands/linear.svg';
import notion from '../../assets/brands/notion.ico';
import sagePortrait from '../../assets/roppo/worker-sage.webp';
import bluePortrait from '../../assets/roppo/worker-blue.webp';
import clayPortrait from '../../assets/roppo/worker-clay.webp';
import stonePortrait from '../../assets/roppo/worker-stone.webp';
import { ChatMarkdown } from './ChatMarkdown';
import { CopyButton } from './CopyButton';
import { MessageAttachments } from './MessageAttachments';
import type { ChatMessageAttachment } from '../../data/bots';
import type { OpenWorkspaceReference } from './InlineLink';
import { groupProcessEntries, type ProcessToolEntry, type ProcessToolGroup } from './process-groups';

export interface WebTraceSource {
  host: string;
  url: string;
  title?: string;
}

export interface WebActivity {
  kind: 'search' | 'read';
  queryCount?: number;
  sources: WebTraceSource[];
}

export interface PreservedToolCall {
  id: string;
  name: string;
  kind?: 'tool' | 'status';
  state: 'running' | 'completed' | 'failed';
  action?: string;
  target?: string;
  workerName?: string;
  shellCommand?: string;
  analysisImages?: ChatMessageAttachment[];
  trace?: {
    kind?: 'read' | 'search' | 'command' | 'website' | 'edit';
    label?: string;
    sites?: string[];
    webActivity?: WebActivity;
  };
}

export type PreservedProcessEntry =
  | {
      key: string;
      kind: 'commentary';
      text: string;
      at?: number;
    }
  | {
      key: string;
      kind: 'tool';
      actorLabel?: string;
      call: PreservedToolCall;
      at?: number;
    }
  | {
      key: string;
      kind: 'agents';
      agents: Array<{ id: string; name: string; skinIndex?: number }>;
      at?: number;
    };

export function SiteMark({ host }: { host: string }) {
  const match = (d: string) => host === d || host.endsWith('.' + d);
  if (match('github.com')) {
    return <img src={github} alt="" width={13} height={13} />;
  }
  if (match('docker.com')) return <img src={docker} alt="" width={14} height={14} />;
  if (match('gitlab.com')) return <img src={gitlab} alt="" width={14} height={14} />;
  if (match('slack.com')) return <img src={slack} alt="" width={14} height={14} />;
  if (match('feishu.cn') || match('larksuite.com')) {
    return <img src={feishu} alt="" width={14} height={14} />;
  }
  if (match('linear.app')) return <img src={linear} alt="" width={14} height={14} />;
  if (match('notion.so') || match('notion.site')) {
    return <img src={notion} alt="" width={14} height={14} />;
  }
  return <Globe size={13} />;
}

function SiteMarks({ sites }: { sites: string[] }) {
  return (
    <span className="process-marks process-sites" aria-hidden="true">
      {sites.slice(0, 4).map((host) => (
        <SiteMark key={host} host={host} />
      ))}
    </span>
  );
}

const workerPortraits = [sagePortrait, bluePortrait, clayPortrait, stonePortrait];

function AgentCreation({
  agents,
}: {
  agents: Array<{ id: string; name: string; skinIndex?: number }>;
}) {
  const names = agents.map((a) => a.name);
  return (
    <div className="process-line process-created">
      <span className="process-marks" aria-hidden="true">
        {agents.map((agent, idx) => (
          <img
            key={agent.id}
            src={workerPortraits[(agent.skinIndex ?? idx) % workerPortraits.length]}
            alt=""
            width={21}
            height={21}
            style={{ objectFit: 'contain' }}
          />
        ))}
      </span>
      <span className="process-names" title={names.join('、')}>
        {names.join('、')}
      </span>
      <span>智能体已创建</span>
    </div>
  );
}

const visibleSources = 6;

interface GroupDisclosure {
  id: string;
  open: boolean;
  toggle: () => void;
}

function ProcessFold({ id, open, overview, children }: {
  id?: string;
  open: boolean;
  overview?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      id={id}
      className={overview ? 'process-fold process-overview' : 'process-fold'}
      data-open={open}
      aria-hidden={!open}
      {...(!open && { inert: '' })}
    >
      <div>{children}</div>
    </div>
  );
}

export function WebActivityStep({
  activity,
  actor,
  open,
  toggle,
  group,
}: {
  activity: WebActivity;
  actor?: string;
  open: boolean;
  toggle: () => void;
  group?: GroupDisclosure;
}) {
  const id = useId();
  const searching = activity.kind === 'search';
  const count = activity.sources.length;
  const hidden = count - visibleSources;
  const label = searching ? `找到 ${count} 个网站` : '读取网页';
  const Icon = searching ? Search : BookOpen;
  const detail = [
    actor,
    searching && activity.queryCount
      ? `搜索了 ${activity.queryCount} 次`
      : null,
  ]
    .filter(Boolean)
    .join(' ');
  const canExpand = group || (searching ? hidden > 0 : count > 0);
  const controlled = [count > 0 ? id : undefined, group?.id].filter(Boolean).join(' ');
  const sources = (
    searching && !open ? activity.sources.slice(0, visibleSources) : activity.sources
  ).map((source) => (
    <a
      key={source.host + source.url}
      className="process-source"
      href={source.url}
      target="_blank"
      rel="noreferrer"
      title={source.title ?? source.host}
    >
      <span className="process-source-mark" aria-hidden="true">
        <SiteMark host={source.host} />
      </span>
      <span>{source.host}</span>
    </a>
  ));

  const summary = (
    <>
      <Icon size={15} aria-hidden="true" />
      <span className="process-web-label">
        {label}
        {detail && <small>{detail}</small>}
      </span>
    </>
  );

  return (
    <div className="process-web" data-operation={activity.kind}>
      {canExpand ? (
        <button
          className="process-line"
          type="button"
          onClick={group?.toggle ?? toggle}
          aria-expanded={group?.open ?? open}
          aria-controls={controlled}
        >
          {summary}
        </button>
      ) : (
        <div className="process-line">{summary}</div>
      )}

      {searching && count > 0 && (
        <ProcessFold id={id} open={group?.open ?? true}>
          <div className="process-source-list">
            {sources}
            {hidden > 0 && (
              <button
                className="process-source process-source-more"
                type="button"
                aria-expanded={open}
                aria-controls={id}
                onClick={toggle}
              >
                {open ? '收起网站' : `还有 ${hidden} 个`}
              </button>
            )}
          </div>
        </ProcessFold>
      )}

      {!searching && count > 0 && (
        <ProcessFold id={id} open={open}>
          <div className="process-source-list">{sources}</div>
        </ProcessFold>
      )}
    </div>
  );
}

function operationIcon(call: PreservedToolCall) {
  const kind = call.trace?.kind;
  if (call.name === 'browser_capture' || call.action === 'screenshot' || call.name === 'chat_send_images') return ImageIcon;
  if (kind === 'website') return Globe;
  if (call.shellCommand || kind === 'command') return TerminalSquare;
  if (kind === 'search' || /search$/.test(call.name)) return Search;
  if (kind === 'read' || /read$/.test(call.name)) return BookOpen;
  if (kind === 'edit' || ['direct_edit', 'file_patch'].includes(call.name)) {
    return FilePenLine;
  }
  if (call.name === 'workspace_terminal') return TerminalSquare;
  if (call.name === 'direct_list') return FolderOpen;
  if (call.name.includes('browser') || call.name.startsWith('opencode/web')) {
    return Globe;
  }
  if (call.name === 'connector_tool_call') return Plug;
  if (call.name === 'code_mode') return Code2;
  if (call.name === 'direct_delegate' || call.name === 'agent_spawn') {
    return GitFork;
  }
  return call.kind === 'status' ? ListChecks : Wrench;
}

const TOOL_ZH_NAMES: Record<string, string> = {
  direct_read: '读取项目文件',
  direct_search: '搜索项目文件',
  direct_edit: '编辑文件',
  direct_list: '列出项目文件',
  direct_propose: '提出文件修改',
  direct_deliver: '交付文件',
  file_patch: '编辑文件',
  file_change: '修改文件',
  resource_read: '读取工具资源',
  workspace_shell: '运行命令',
  workspace_terminal: '运行终端命令',
  browser_capture: '查看截图',
  chat_send_images: '发送图片',
  direct_attachment: '读取附件',
  chat_skill_load: '加载技能',
  chat_team_template: '加载团队模板',
  tool_search: '查找工具',
  tool_describe: '查看工具参数',
  tool_result: '读取工具结果',
  code_mode: '批量调用工具',
  connector_tool_search: '查找连接器工具',
  direct_delegate: '分派子任务',
  assistant_message: '向助手发消息',
  team_status: '查看协作进度',
  team_review: '验收阶段报告',
  todo_read: '查看任务清单',
  todo_write: '更新任务清单',
  read_artifact: '读取助手提案',
  apply_artifact: '应用助手提案',
  router_memory: '读取记忆',
  router_skill: '查看可用技能',
  connector_tool_call: '调用连接工具',
  'opencode/websearch': '搜索网页',
  'opencode/webfetch': '读取网页',
  agent_spawn: '分派子任务',
};

const actionTitles: Record<string, Record<string, string>> = {
  browser_control: { open: '打开网页', navigate: '打开网页', screenshot: '截取网页画面', snapshot: '查看网页', click: '点击网页控件' },
  workspace_browser: { open: '打开网页', navigate: '打开网页', screenshot: '截取网页画面', snapshot: '查看网页' },
  desktop_control: { get_desktop_state: '查看桌面', get_window_state: '查看窗口', click: '点击桌面控件' },
  workspace_terminal: { open: '打开终端', run: '运行终端命令', interrupt: '中断终端命令', close: '关闭终端' },
  router_memory: { query: '检索记忆', inspect: '读取记忆', propose: '提出记忆条目' },
  router_skill: { list: '查找技能', read: '读取技能' },
  job_control: { report: '读取助手报告', integrate: '合并助手工作', workspace: '查看助手工作区', stop: '停止任务' },
  roppo_manage: { create: '新建助理', create_group: '创建群聊', invite: '邀请成员', send_group: '发送群消息', send_private: '发送私信', history: '读取群聊历史', list: '查看助理' },
};

function toolActionTitle(call: PreservedToolCall) {
  const kind = call.trace?.kind;
  const action = call.action && actionTitles[call.name]?.[call.action];
  if (action) return action;
  if (kind === 'website') return '打开';
  if (kind === 'command') return '运行';
  if (kind === 'read') return '读取';
  if (kind === 'search') return '搜索';
  if (kind === 'edit') return '编辑';
  return TOOL_ZH_NAMES[call.name] ?? '调用工具';
}

function ToolStep({
  call,
  open,
  toggle,
  group,
}: {
  call: PreservedToolCall;
  open: boolean;
  toggle: () => void;
  group?: GroupDisclosure;
}) {
  const id = useId();
  const working = call.state === 'running';
  const [visited, setVisited] = useState(false);
  const sites = call.trace?.sites;
  const command = call.shellCommand;
  const action = toolActionTitle(call);
  const target = sites?.join('、') || call.trace?.label || call.target;
  const readableTarget = call.name === 'connector_tool_call' ? target?.replace(/ · /g, ' ') : target;
  let label = [action, readableTarget || (action === '调用工具' ? call.action || call.name : undefined)].filter(Boolean).join(' ');
  if (command) label = command.replace(/\r\n?|\n/g, ' ');
  else if (call.name === 'chat_skill_load' && readableTarget) label = `加载${readableTarget}技能`;
  else if (call.name === 'connector_tool_call' && call.analysisImages?.length && !sites?.length) label = '读取连接器图片';
  const Icon = operationIcon(call);

  const details: [string, string][] = [['工具', call.name]];
  if (command) {
    details.push(['命令', command]);
  } else if (call.trace?.label) {
    details.push([
      call.trace.kind === 'command' ? '命令' : '目标',
      readableTarget ?? call.trace.label,
    ]);
  }
  if (call.workerName) details.push(['执行者', call.workerName]);
  if (sites?.length) details.push(['站点', sites.join('\n')]);

  return (
    <>
      <button
        className="ah-rv-row process-line"
        type="button"
        aria-expanded={group?.open ?? open}
        aria-controls={group ? `${id} ${group.id}` : id}
        onClick={() => {
          if (!open) setVisited(true);
          (group?.toggle ?? toggle)();
        }}
        title={command || label}
      >
        {sites?.length ? (
          <SiteMarks sites={sites} />
        ) : (
          <Icon size={15} aria-hidden="true" />
        )}
        <span className={'process-label' + (command ? ' process-command' : '') + (working ? ' process-sheen' : '')}>
          {label}
        </span>
      </button>
      <ProcessFold id={id} open={open}>
        {(visited || open) && (
          <div className="process-detail">
            <dl>
              {details.map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                  <CopyButton value={value} label={`复制${name}`} />
                </div>
              ))}
            </dl>
          </div>
        )}
      </ProcessFold>
    </>
  );
}

function ToolGroupRow({
  item,
  openStepKey,
  selectStep,
  openImage,
}: {
  item: ProcessToolGroup;
  openStepKey?: string;
  selectStep: (key: string | undefined) => void;
  openImage?: (file: ChatMessageAttachment) => void;
}) {
  const id = useId();
  const row = useRef<HTMLLIElement>(null);
  const [revealedAfter, setRevealedAfter] = useState<string>();
  const foldAfter = item.secondary.length ? item.closedBy : undefined;
  const open = !foldAfter || revealedAfter === foldAfter;
  const group = foldAfter ? {
    id, open,
    toggle: () => {
      setRevealedAfter(open ? undefined : foldAfter);
      selectStep(open ? undefined : item.primary.key);
    },
  } : undefined;

  useLayoutEffect(() => {
    const node = row.current;
    if (!open && node?.contains(document.activeElement)) {
      node.querySelector<HTMLButtonElement>('button.process-line')?.focus({ preventScroll: true });
    }
  }, [open]);

  const step = (entry: ProcessToolEntry, disclosure?: GroupDisclosure) => {
    const props = {
      open: open && openStepKey === entry.key,
      toggle: () => selectStep(openStepKey === entry.key ? undefined : entry.key),
      group: disclosure,
    };
    const web = entry.call.trace?.webActivity;
    return (
      <>
        {web ? <WebActivityStep activity={web} actor={entry.actorLabel} {...props} />
          : <ToolStep call={entry.call} {...props} />}
        {openImage && !!entry.call.analysisImages?.length && (
          <ProcessFold open={disclosure?.open ?? true}>
            <div className="process-images">
              <MessageAttachments files={entry.call.analysisImages} openImage={openImage} />
            </div>
          </ProcessFold>
        )}
      </>
    );
  };

  return (
    <li className="ah-rv-row-wrap" data-arrival="true" ref={row}>
      {step(item.primary, group)}
      {item.secondary.length > 0 && (
        <ProcessFold id={id} open={open}>
          <ol className="process-list process-secondary-steps">
            {item.secondary.map(entry => (
              <li key={entry.key} className="ah-rv-row-wrap" data-arrival="true">{step(entry)}</li>
            ))}
          </ol>
        </ProcessFold>
      )}
    </li>
  );
}

export function ThinkingActivityCard({
  entries,
  running = false,
  elapsedSeconds = 5,
  openReference,
  openImage,
}: {
  entries: PreservedProcessEntry[];
  running?: boolean;
  elapsedSeconds?: number;
  openReference?: OpenWorkspaceReference;
  openImage?: (file: ChatMessageAttachment) => void;
}) {
  // Roppo behavior: expanded while the run is live, collapsed once it ends,
  // unless the reader has made an explicit choice for the current state.
  const [choice, setChoice] = useState<{ running: boolean; open: boolean }>();
  const [openStepKey, setOpenStepKey] = useState<string | undefined>(undefined);
  const [visited, setVisited] = useState(false);
  const id = useId();
  const items = useMemo(() => groupProcessEntries(entries), [entries]);

  const { detailed } = useInterfacePreferences();
  const expanded = choice?.running === running ? choice.open : running || detailed;

  useEffect(() => {
    if (expanded) setVisited(true);
  }, [expanded]);

  if (!entries.length) {
    return running ? (
      <div className="turn-process">
        <span className="process-sheen">正在思考</span>
      </div>
    ) : null;
  }

  const elapsed =
    elapsedSeconds >= 60
      ? `${Math.floor(elapsedSeconds / 60)} 分 ${elapsedSeconds % 60} 秒`
      : `${elapsedSeconds} 秒`;
  const title = running ? '执行过程' : `用时 ${elapsed}`;

  return (
    <section className="turn-process ah-thinking-compact">
      <button
        type="button"
        className="process-heading ah-thinking-head"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setChoice({ running, open: !expanded })}
      >
        <span className={running ? 'process-sheen' : undefined}>{title}</span>
        <ChevronRight
          size={13}
          className="process-chevron"
          aria-hidden="true"
        />
      </button>

      <ProcessFold id={id} overview open={expanded}>
        {(expanded || visited) && (
          <ol className="process-list">
            {items.map((entry) => {
              if (entry.kind === 'tools') {
                return <ToolGroupRow key={entry.key} item={entry} openStepKey={openStepKey} selectStep={setOpenStepKey} openImage={openImage} />;
              }

              if (entry.kind === 'agents') {
                return (
                  <li key={entry.key} data-arrival="true">
                    <AgentCreation agents={entry.agents} />
                  </li>
                );
              }

              return (
                <li key={entry.key} data-arrival="true" className="process-commentary">
                  <ChatMarkdown text={entry.text} openReference={openReference} />
                </li>
              );
            })}
          </ol>
        )}
      </ProcessFold>
    </section>
  );
}
