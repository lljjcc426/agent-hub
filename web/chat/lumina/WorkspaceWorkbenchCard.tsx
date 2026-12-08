import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ChevronRight,
  CircleGauge,
  Workflow,
  FileCode2,
  FileText,
  FolderOpen,
  GitCommitHorizontal,
  GitCompareArrows,
  GitFork,
  Globe,
  Maximize2,
  Minimize2,
  PanelRightClose,
  Plus,
  Search,
  TerminalSquare,
  X,
} from 'lucide-react';
import { BrowserPanel, type BrowserOpenRequest, type BrowserPageControls, type BrowserPageStrip } from '../browser.tsx';
import { WordWorkbench, type WordPreviewSummary } from '../word-workbench.tsx';
import { browserUrl } from '../browser-url.ts';
import { AgentCheckpoints, type CheckpointPanelProps } from './AgentCheckpoints.tsx';
import type { Localize } from '../composer-commands.tsx';
import { SidebarSeparator } from '../sidebar-separator.tsx';
import { displayFilePath, FileManager, type WorkFile } from '../workbench-files.tsx';
import { FilePath } from '../worker-file-diff.tsx';
import type { DiffTarget, WorkerReports } from '../worker-report-groups.ts';
import { WorkerFileDiffCard } from './WorkerFileDiffCard.tsx';
import { useConversationSetting } from '../use-conversation-state.ts';
import '../chat-workbench.css';
import {WorkspaceTransportOwner} from '../workspace-context.tsx';

const WorkspaceTerminal = lazy(() => import('../workspace-terminal.tsx'));
const WorkflowStudio = lazy(() => import('../workflows/FlowsWorkspace.tsx'));
const ICONS = {
  home: Plus,
  files: FolderOpen,
  terminal: TerminalSquare,
  diff: GitCompareArrows,
  browser: Globe,
  checkpoints: GitFork,
  context: CircleGauge,
  commits: GitCommitHorizontal,
  branches: Workflow,
  workflow: Workflow,
  word: FileText,
};
type Tab = keyof typeof ICONS;
type WebEntry = 'browser' | `web:${string}`;
type WordEntry = `word:${string}`;
type Entry = Exclude<Tab,'word'> | WebEntry | WordEntry;
const isWord = (key: Entry): key is WordEntry => key.startsWith('word:');
const wordKey = (attachmentId: string): WordEntry => `word:${attachmentId}`;
const isWeb = (key: Entry): key is WebEntry => key === 'browser' || key.startsWith('web:');
const paneFor = (key: Entry): Tab => (isWeb(key) ? 'browser' : isWord(key) ? 'word' : key);
const paneKey = (key: Entry): Entry => isWeb(key) ? 'browser' : key;
const webKey = (session: string, page: string): Entry => `web:${session}/${page}`;
const TOOLS: Exclude<Tab, 'home' | 'word'>[] = ['files', 'terminal', 'diff', 'browser', 'checkpoints','workflow'];
const fileIndexFreshFor = 30_000;

function WordPane({conversation, summary, active, L}: {
  conversation: string;
  summary: WordPreviewSummary;
  active: boolean;
  L: Localize;
}) {
  const [visited, setVisited] = useState(active);
  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  return active || visited ? <WordWorkbench conversation={conversation} summary={summary} active={active} L={L}/> : null;
}

export type BenchRequest = {
  serial: number;
  kind: 'resume' | 'diff' | 'browser' | 'checkpoints' | 'terminal' | 'context' | 'word' | 'branches' | 'workflow';
  workflow?: string;
  target?: DiffTarget;
  browser?: BrowserOpenRequest;
  word?: string[];
};

export function WorkspaceWorkbenchCard({
  open,
  request,
  requestHandled,
  conversation,
  reports,
  checkpoints,
  sessionTools,
  wordPreviews,
  overlay,
  expanded,
  setExpanded,
  close,
  createConversation,
  quoteTerminal,
  quoteWorkflow,
  L,
}: {
  open: boolean;
  request: BenchRequest | null;
  requestHandled: () => void;
  conversation?: string;
  reports: WorkerReports;
  checkpoints: CheckpointPanelProps;
  wordPreviews?: WordPreviewSummary[];
  sessionTools?: Record<'context'|'commits'|'branches', (active: boolean) => ReactNode>;
  overlay: boolean;
  expanded: boolean;
  setExpanded: (value: boolean) => void;
  close: () => void;
  createConversation: (tool?: 'browser'|'terminal') => Promise<void>;
  quoteTerminal: (value:string) => void;
  quoteWorkflow: (value:string, contextFile?:File) => Promise<void>;
  L: Localize;
}) {
  const stateId = conversation ?? null;
  const [flow,setFlow] = useConversationSetting<{id:string;fresh:boolean}|null>(stateId,'workbench-flow',()=>null);
  const [blankId,setBlankId] = useConversationSetting<string|null>(stateId,'workbench-flow-draft',()=>null);
  const initialPane = (): 'terminal' | 'home' => conversation && sessionStorage.getItem('roppo.terminal-view.'+conversation)==='1' ? 'terminal' : 'home';
  const [tabs, setTabs] = useConversationSetting<Entry[]>(stateId,'workbench-tabs',() => [initialPane()]);
  const [active, setActive] = useConversationSetting<Tab>(stateId,'workbench-active',initialPane);
  const [activeWord,setActiveWord] = useConversationSetting<string | null>(stateId,'workbench-word',()=>null);
  const [query, setQuery] = useConversationSetting(stateId,'workbench-query',() => '');
  const [selection, setSelection] = useConversationSetting<{path:string;patch?:string}|undefined>(stateId,'workbench-file',() => undefined);
  const [browserRequest, setBrowserRequest] = useState<BrowserOpenRequest>();
  const [browser, setBrowser] = useConversationSetting<BrowserPageStrip|undefined>(stateId,'workbench-browser-pages',() => undefined);
  const [browserSession, setBrowserSession] = useConversationSetting<string|undefined>(stateId,'workbench-browser-session',() => undefined);
  const browserControls = useRef<BrowserPageControls>(null);
  const [sourceFiles, setSourceFiles] = useState<WorkFile[]>();
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  const fileIndex = useRef<{ reload: number; loadedAt: number }>(null);
  const indexRequest = useRef<{ reload: number; controller: AbortController }>(null);
  const panel = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const tabPrefix = useId();

  const names = {
    home: L('New tab', '新标签页'),
    files: L('Files', '文件管理器'),
    terminal: L('Terminal', '终端'),
    diff: L('Changes', '文件改动'),
    browser: L('Browser', '内置浏览器'),
    checkpoints: L('Checkpoints', '检查点'),
    context: L('Context usage', '上下文用量'),
    commits: L('Commit trail', '提交轨迹'),
    branches: L('Collaboration timeline', '协作时间线'),
    word: 'Word',
    workflow: L('Workflow canvas','工作流画布'),
  };

  const files = useMemo(() => {
    const indexed = new Map(sourceFiles?.map((f) => [f.path, f]));
    for (const report of reports) {
      for (const change of report.files) {
        const latest = change.versions.at(-1);
        const path = displayFilePath(change.path);
        indexed.set(path, { ...indexed.get(path), path, originalPath: change.path, patch: latest?.id });
      }
    }
    return [...indexed.values()];
  }, [sourceFiles, reports]);

  const tools = sessionTools ? [...TOOLS, 'context', 'commits', 'branches'] as const : TOOLS;
  const hasBrowser = tabs.some(isWeb);
  const wordByTab = new Map(wordPreviews?.map(preview=>[wordKey(preview.attachmentId),preview]));
  const pages = new Map(browser?.pages.map((page) => [webKey(browser.id, page.id), page]));
  const currentPage = browser?.pages.find((page) => page.active) ?? browser?.pages[0];
  const browserTab = browser && currentPage ? webKey(browser.id, currentPage.id) : 'browser';
  const selectedKey: Entry = active === 'browser' ? browserTab
    : active === 'word' ? activeWord ? wordKey(activeWord) : 'home' : active;
  const selectedPane = paneKey(selectedKey);

  const syncPages = useCallback((strip: BrowserPageStrip) => {
    setBrowser(strip);
    setBrowserSession(strip.id);
    setTabs((previous) => {
      if (!previous.some(isWeb)) return previous;
      const keys = strip.pages.map((p) => webKey(strip.id, p.id));
      const keep = new Set<Entry>(keys);
      const fresh = keys.filter((key) => !previous.includes(key));
      const first = previous.findIndex(isWeb);
      const retained = previous.filter((tab) => !isWeb(tab) || keep.has(tab));
      if (retained.some(isWeb)) retained.push(...fresh);
      else if (fresh.length) retained.splice(first, 0, ...fresh);
      else retained.splice(first, 0, 'browser');
      return retained.length === previous.length && retained.every((tab, i) => tab === previous[i])
        ? previous
        : retained;
    });
  }, [setBrowser, setBrowserSession, setTabs]);

  function activate(tab: Exclude<Tab,'word'>, replaceHome = false) {
    setTabs((previous) => {
      if (tab === 'home') return previous.includes('home') ? previous : [...previous, 'home'];
      const list = replaceHome ? previous.filter((t) => t !== 'home') : previous;
      return list.includes(tab) || (tab === 'browser' && list.some(isWeb)) ? list : [...list, tab];
    });
    setActive(tab);
    if (tab === 'home') setQuery('');
  }

  function openFile(next: string, patch?: string) {
    setSelection({ path: displayFilePath(next), patch });
    activate('files', active === 'home');
  }

  function browse(url?: string, existing?: BrowserOpenRequest) {
    if (!conversation) {
      void createConversation();
      return;
    }
    if (existing?.id) {
      setBrowserSession(existing.id);
      setBrowserRequest(existing);
    }
    else if (!existing || !hasBrowser) setBrowserRequest({ url, newPage: hasBrowser });
    activate('browser', active === 'home');
  }

  function openWords(ids: string[]) {
    if (!ids.length) return;
    setTabs(previous => [...new Set([...previous.filter(tab=>tab!=='home' || active!=='home'), ...ids.map(wordKey)])]);
    setActiveWord(ids[0]!);
    setActive('word');
  }

  function selectEntry(entry: Entry) {
    if (isWord(entry)) {
      setActiveWord(entry.slice('word:'.length));
      setActive('word');
      return;
    }
    const page = pages.get(entry);
    if (page && !page.active) browserControls.current?.select(page.id);
    activate(isWeb(entry) ? 'browser' : entry);
  }

  function launch(tab: Exclude<Tab,'word'>) {
    if (tab === 'workflow') {
      const id=blankId??'workflow-'+crypto.randomUUID();
      setBlankId(id);
      setFlow({id,fresh:true});
    }
    if (tab === 'browser') browse();
    else if (tab === 'terminal' && !conversation) void createConversation('terminal');
    else activate(tab, active === 'home');
  }

  function closeWord(entry: WordEntry) {
    const next = tabs.filter(tab=>tab!==entry);
    setTabs(next.length ? next : ['home']);
    if (selectedKey === entry) selectEntry(next[Math.min(tabs.indexOf(entry),next.length-1)] ?? 'home');
  }
  function closeTab(tab: Exclude<Tab,'word'>) {
    const index = tabs.findIndex((t) => (tab === 'browser' ? isWeb(t) : t === tab));
    const next = tabs.filter((t) => (tab === 'browser' ? !isWeb(t) : t !== tab));
    if (tab === 'browser') {
      setBrowserRequest(undefined);
      setBrowser(undefined);
      setBrowserSession(undefined);
    }
    if (!next.length) {
      setTabs(['home']);
      setActive('home');
      setQuery('');
      return;
    }
    setTabs(next);
    if (active === tab) {
      const target = next[Math.max(0, Math.min(index, next.length - 1))]!;
      selectEntry(target);
    }
  }

  useLayoutEffect(() => {
    if (!request) return;
    if (request.kind === 'diff' || request.kind === 'checkpoints' || request.kind === 'terminal' ||
      ((request.kind === 'context' || request.kind === 'branches') && sessionTools)) {
      activate(request.kind, active === 'home');
    } else if (request.kind === 'workflow' && request.workflow) {
      setFlow({id:request.workflow,fresh:false});
      activate('workflow',active==='home');
    } else if (request.kind === 'word' && request.word) {
      openWords(request.word);
    } else if (request.kind === 'browser') {
      browse(undefined, request.browser);
    }
    requestHandled();
  }, [request?.serial]);

  useLayoutEffect(() => {
    if (!open) return;
    const selected = panel.current?.querySelector<HTMLElement>('.ah-bench-tabs [aria-selected="true"]');
    selected?.focus({preventScroll: true});
    const strip = selected?.closest('.ah-bench-tabs');
    if (selected && strip) {
      const bounds = strip.getBoundingClientRect(), item = selected.getBoundingClientRect();
      if (item.right > bounds.right) strip.scrollLeft += item.right - bounds.right;
      else if (item.left < bounds.left) strip.scrollLeft += item.left - bounds.left;
    }
  }, [selectedKey, open, request?.serial]);

  useEffect(() => {
    if (conversation) {
      const key='roppo.terminal-view.'+conversation;
      if (open && active==='terminal') sessionStorage.setItem(key,'1');
      else sessionStorage.removeItem(key);
    }
  },[conversation,open,active]);
  const needsFiles = open && (active === 'files' || active === 'home' && (!request || request.kind === 'resume'));
  useEffect(() => {
    return () => {
      indexRequest.current?.controller.abort();
      indexRequest.current = null;
      fileIndex.current = null;
    };
  }, [conversation]);
  useEffect(() => {
    const cached = fileIndex.current;
    if (!needsFiles || !conversation || indexRequest.current?.reload === reload ||
        (cached?.reload === reload && Date.now() - cached.loadedAt < fileIndexFreshFor)) return;
    indexRequest.current?.controller.abort();
    const controller = new AbortController();
    indexRequest.current = { reload, controller };
    setError(false);
    fetch('/api/chat/conversations/' + encodeURIComponent(conversation) + '/workbench/files', {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw Error();
        const {files} = (await res.json()) as { files: WorkFile[] };
        if (controller.signal.aborted) return;
        fileIndex.current = { reload, loadedAt: Date.now() };
        setSourceFiles(files);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      })
      .finally(() => {
        if (indexRequest.current?.controller === controller) indexRequest.current = null;
      });
  }, [needsFiles, conversation, reload]);

  const results = files.filter((f) => f.path.toLowerCase().includes(query.trim().toLowerCase()));
  const exactFile = results.find((f) =>
    [f.path, f.path.split('/').at(-1)].some((name) => name?.toLowerCase() === query.trim().toLowerCase()),
  );
  const url = exactFile ? null : browserUrl(query);
  const panes = [...new Set(tabs.map(paneKey))];

  const fileStatus = !conversation ? (
    <p className="bench-hint">{L('Open a conversation to browse its workspace.', '打开会话后即可浏览工作区。')}</p>
  ) : error ? (
    <p className="bench-hint" role="alert">
      {L('Could not read workspace.', '未能读取工作区。')}{' '}
      <button type="button" onClick={() => setReload((n) => n + 1)}>{L('Retry', '重试')}</button>
    </p>
  ) : !sourceFiles ? (
    <p className="bench-hint" role="status">{L('Loading files…', '读取文件中…')}</p>
  ) : null;

  return (
    <aside
      ref={panel}
      id="chat-workbench"
      className="chat-workbench"
      data-open={open}
      data-pane={active}
      data-expanded={expanded}
      role={overlay && open ? 'dialog' : undefined}
      aria-modal={overlay && open ? true : undefined}
      aria-label={L('Workspace workbench', '工作区工作台')}
      inert={!open}
      aria-hidden={!open}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]')) {
          e.preventDefault();
          e.stopPropagation();
          close();
        } else if (e.key === 'Tab' && overlay && open && !document.querySelector('dialog[open]')) {
          const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href],summary,[tabindex="0"]'))
            .filter(el => el.tabIndex >= 0 && el.getClientRects().length);
          const first = items[0], last = items.at(-1);
          if ((e.shiftKey && first === document.activeElement) || (!e.shiftKey && last === document.activeElement)) {
            e.preventDefault();
            (e.shiftKey ? last : first)?.focus();
          }
        }
      }}
    >
      {open && !expanded && !overlay && (
        <SidebarSeparator pane="workbench" controls="chat-workbench" scope={conversation} label={L('Resize workbench', '调整工作台宽度')} />
      )}
      <div className="ah-workbench">
        <header className="ah-bench-header">
          <div className="ah-bench-tabs" role="tablist" aria-label={L('Workbench tabs', '工作台标签页')}
            onKeyDown={e => {
              if ((e.target as HTMLElement).role !== 'tab' || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
              e.preventDefault();
              const enabled = tabs.filter(tab => !pages.has(tab) || pages.get(tab)?.active || browser?.editable);
              const i = enabled.indexOf(selectedKey);
              const next = e.key === 'Home' ? 0 : e.key === 'End' ? enabled.length - 1 :
                (i + (e.key === 'ArrowRight' ? 1 : -1) + enabled.length) % enabled.length;
              const nextTab = enabled[next];
              if (nextTab) selectEntry(nextTab);
            }}>
            {tabs.map((tab) => {
              const page = pages.get(tab);
              const pane = paneFor(tab);
              const Icon = ICONS[pane];
              const selected = selectedKey === tab;
              const label = page ? page.title || page.url : isWord(tab) ? wordByTab.get(tab)?.name ?? names.word : names[pane];
              const canClose = tab !== 'home' && (!page || (!!browser && !browser.busy &&
                (browser.editable || browser.nativeWindow || browser.pages.length === 1)));
              const closeLabel = L('Close tab ', '关闭标签页 ') + label;
              function dismissTab() {
                if (!selected) document.getElementById(tabPrefix + selectedKey)?.focus({preventScroll:true});
                if (page) browserControls.current?.close(page.id);
                else if (isWord(tab)) closeWord(tab);
                else closeTab(isWeb(tab)?'browser':tab);
              }
              return (
                <div key={tab} className="ah-bench-tab-item" data-closable={canClose || undefined}>
                  <button
                    type="button"
                    role="tab"
                    id={tabPrefix + tab}
                    aria-selected={selected}
                    aria-controls={tabPrefix + 'pane-' + paneKey(tab)}
                    tabIndex={selected ? 0 : -1}
                    disabled={!!page && !page.active && !browser?.editable}
                    className="ah-bench-tab"
                    title={label}
                    onKeyDown={event => {
                      if (event.key === 'Delete' && canClose) {
                        event.preventDefault();
                        dismissTab();
                      }
                    }}
                    onClick={() => selectEntry(tab)}
                  >
                    <Icon size={13} />
                    <span>{label}</span>
                  </button>
                  {canClose && (
                    <button
                      type="button"
                      className="ah-bench-tab-close"
                      tabIndex={selected ? 0 : -1}
                      title={closeLabel}
                      aria-label={closeLabel}
                      onClick={dismissTab}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <button
            type="button"
            className="ah-bench-tab"
            style={{ padding: '0 8px' }}
            title={names.home}
            aria-label={names.home}
            onClick={() => {
              activate('home');
              requestAnimationFrame(() => search.current?.focus());
            }}
          >
            <Plus size={15} />
          </button>

          <div style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 2 }}>
            {!overlay && (
              <button
                type="button"
                className="ah-bench-tab"
                style={{ padding: '0 8px' }}
                title={expanded ? L('Restore width', '还原宽度') : L('Expand workbench', '展开工作台')}
                aria-label={expanded ? L('Restore width', '还原宽度') : L('Expand workbench', '展开工作台')}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </button>
            )}
            <button
              type="button"
              className="ah-bench-tab"
              style={{ padding: '0 8px' }}
              title={L('Close workbench', '关闭工作台')}
              aria-label={L('Close workbench', '关闭工作台')}
              onClick={close}
            >
              <PanelRightClose size={15} />
            </button>
          </div>
        </header>

        <div className="ah-bench-body">
          {panes.map((tab) => {
            const wordTab = isWord(tab);
            const selected = tab === selectedPane;
            const word = wordTab ? wordByTab.get(tab) : undefined;
            const inactiveWord = wordTab && !selected;
            return <div key={tab} id={tabPrefix + 'pane-' + tab} className="bench-pane" role="tabpanel"
              aria-labelledby={tabPrefix + (tab === 'browser' ? browserTab : tab)}
              hidden={!wordTab && !selected}
              data-inactive-document={inactiveWord || undefined}
              aria-hidden={inactiveWord || undefined}
              inert={inactiveWord}>
              {tab === 'home' && (
                <div className="ah-bench-start">
                  <div className="ah-bench-start-inner">
                    <form
                      className="ah-bench-search"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (exactFile) openFile(exactFile.path);
                        else if (url) browse(url);
                        else if (results[0]) openFile(results[0].path);
                      }}
                    >
                      <Search size={16} />
                      <input
                        ref={search}
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder={L('Search workspace files or enter URL…', '搜索工作区文件，或点击下方工具卡片打开…')}
                        aria-label={L('Search workspace files', '搜索工作区文件')}
                      />
                    </form>

                    {query.trim() ? (
                      <div className="bench-results">
                        {url && (
                          <button type="button" onClick={() => browse(url)}>
                            <Globe size={15} />
                            <span>{url}</span>
                            <ChevronRight size={14} />
                          </button>
                        )}
                        {results.map((f) => (
                          <button type="button" key={f.path} onClick={() => openFile(f.path)}>
                            <FileCode2 size={15} />
                            <FilePath path={f.path} />
                            <ChevronRight size={14} />
                          </button>
                        ))}
                        {!url && !results.length && (
                          <p className="bench-hint">{L('No matching files', '没有匹配的文件')}</p>
                        )}
                      </div>
                    ) : (
                      <>
                        <div className="ah-bench-launchers">
                          {tools.map((t) => {
                            const Icon = ICONS[t];
                            return (
                              <button
                                key={t}
                                type="button"
                                className="ah-launcher-tile"
                                onClick={() => launch(t)}
                              >
                                <Icon size={18} style={{ color: 'var(--lum-blue)' }} />
                                <span>{names[t]}</span>
                              </button>
                            );
                          })}
                        </div>

                        {!!reports.length && (
                          <section className="bench-recent">
                            <h3>{L('Recently changed', '最近改动')}</h3>
                            {reports.slice(-1)[0]!.files.slice(-3).map((f) => (
                              <button
                                type="button"
                                key={f.path}
                                onClick={() => activate('diff', true)}
                              >
                                <FileCode2 size={15} />
                                <FilePath path={f.path} />
                                <ChevronRight size={14} />
                              </button>
                            ))}
                          </section>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}

              {tab === 'workflow' && flow && <Suspense fallback={<div role="status">{L('Loading canvas…','正在加载画布…')}</div>}>
                <WorkspaceTransportOwner language={L('en','zh-CN')==='en'?'en':'zh-CN'}>
                <WorkflowStudio key={flow.id} selected={flow.id} embedded fresh={flow.fresh} onSaved={()=>{
                  setBlankId(previous=>previous===flow.id?null:previous);
                  setFlow(previous=>previous?.id===flow.id?{...previous,fresh:false}:previous);
                }}
                  onBuild={quoteWorkflow} L={L}/>
                </WorkspaceTransportOwner>
              </Suspense>}
              {tab === 'files' && <>
                {fileStatus}
                {(sourceFiles || files.length > 0) && <FileManager
                  reloadToken={reload}
                  files={files}
                  conversation={conversation ?? ''}
                  path={selection?.path}
                  patch={selection?.patch}
                  select={(path) => setSelection(path ? { path } : undefined)}
                  reload={() => setReload((n) => n + 1)}
                  L={L}
                />}
              </>}

              {tab === 'terminal' && open && active === tab && (conversation
                ? <Suspense fallback={<div className="bench-reader-idle" role="status">{L('Opening terminal…','正在打开终端…')}</div>}>
                    <WorkspaceTerminal conversation={conversation} quote={quoteTerminal} L={L}/>
                  </Suspense>
                : <div className="bench-reader-idle"><TerminalSquare size={25}/><button className="bench-launch-terminal"
                    onClick={()=>void createConversation('terminal')}>{L('Open workspace terminal','打开工作区终端')}</button></div>)}

              {tab === 'diff' && (
                <div className="bench-diffs" style={{ padding: 12 }}>
                  {reports.length > 0 ? (
                    <WorkerFileDiffCard reports={reports} full L={L} />
                  ) : (
                    <div className="bench-reader-idle">
                      <GitCompareArrows size={25} />
                      <span>{L('No file changes yet', '暂时没有文件改动')}</span>
                    </div>
                  )}
                </div>
              )}

              {tab === 'checkpoints' && (conversation
                ? <AgentCheckpoints key={conversation} {...checkpoints} L={L} active={open && active === tab} />
                : <div className="bench-reader-idle"><GitFork size={25} aria-hidden="true" />
                    <span>{L('Start a conversation to see its checkpoints.', '开始对话后即可查看检查点。')}</span></div>
              )}

              {sessionTools && (tab === 'context' || tab === 'commits' || tab === 'branches') && (
                <div className={'bench-session-tool' + (tab === 'branches' ? ' bench-branches' : '')}>
                  {sessionTools[tab](open && active === tab)}
                </div>
              )}

              {wordTab && conversation && (word
                ? <WordPane conversation={conversation} summary={word} active={open && selected} L={L}/>
                : selected && <div className="bench-reader-idle">{L('Document preview unavailable','无法预览文档')}</div>)}

              {tab === 'browser' && open && (
                <BrowserPanel
                  embedded
                  visible={active === 'browser'}
                  L={L}
                  conversationId={conversation}
                  initialSession={browserSession ?? browser?.id}
                  pageControls={browserControls}
                  onPages={syncPages}
                  onLastPageClosed={() => closeTab('browser')}
                  requestedSession={browserRequest}
                  onRequestHandled={() => setBrowserRequest(undefined)}
                />
              )}
            </div>;
          })}
        </div>
      </div>
    </aside>
  );
}
