import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  FileCode2,
  FolderOpen,
  GitCompareArrows,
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
import { browserUrl } from '../browser-url.ts';
import type { BenchRequest } from '../chat-workbench.tsx';
import type { Localize } from '../composer-commands.tsx';
import { SidebarSeparator } from '../sidebar-separator.tsx';
import { displayFilePath, FileManager, type WorkFile } from '../workbench-files.tsx';
import { FilePath } from '../worker-file-diff.tsx';
import type { DiffTarget, WorkerReports } from '../worker-report-groups.ts';
import { InteractiveTerminalTool } from './InteractiveTerminalTool.tsx';
import { WorkerFileDiffCard } from './WorkerFileDiffCard.tsx';
import { useSpotlight } from './use-spotlight.ts';
import '../chat-workbench.css';

const ICONS = {
  home: Plus,
  files: FolderOpen,
  terminal: TerminalSquare,
  diff: GitCompareArrows,
  browser: Globe,
};
type Tab = keyof typeof ICONS;
type WebEntry = 'browser' | `web:${string}`;
type Entry = Tab | WebEntry;
const isWeb = (key: Entry): key is WebEntry => key === 'browser' || key.startsWith('web:');
const paneFor = (key: Entry): Tab => (isWeb(key) ? 'browser' : key);
const webKey = (session: string, page: string): Entry => `web:${session}/${page}`;
const TOOLS: Exclude<Tab, 'home'>[] = ['files', 'terminal', 'diff', 'browser'];

/**
 * Ported Lumina WorkspaceWorkbenchCard replacing ChatWorkbench:
 * 4-tile launcher + real FileManager + InteractiveTerminalTool + WorkerFileDiffCard + BrowserPanel.
 */
export function WorkspaceWorkbenchCard({
  request,
  conversation,
  reports,
  overlay,
  expanded,
  setExpanded,
  close,
  createConversation,
  L,
}: {
  request: BenchRequest | null;
  conversation?: string;
  reports: WorkerReports;
  overlay: boolean;
  expanded: boolean;
  setExpanded: (value: boolean) => void;
  close: () => void;
  createConversation: () => Promise<void>;
  L: Localize;
}) {
  const [tabs, setTabs] = useState<Entry[]>(['home']);
  const [active, setActive] = useState<Tab>('home');
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState<{ path: string; patch?: string }>();
  const [browserRequest, setBrowserRequest] = useState<BrowserOpenRequest>();
  const [browser, setBrowser] = useState<BrowserPageStrip>();
  const browserControls = useRef<BrowserPageControls>(null);
  const [sourceFiles, setSourceFiles] = useState<WorkFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  const panel = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const tabPrefix = useId();
  const spotlight = useSpotlight();

  const open = !!request;

  const names = {
    home: L('New tab', '新标签页'),
    files: L('Files', '文件管理器'),
    terminal: L('Terminal', '终端'),
    diff: L('Changes', '文件改动'),
    browser: L('Browser', '内置浏览器'),
  };

  const files = useMemo(() => {
    const indexed = new Map(sourceFiles.map((f) => [f.path, f]));
    for (const report of reports) {
      for (const change of report.files) {
        const latest = change.versions.at(-1);
        const path = displayFilePath(change.path);
        indexed.set(path, { ...indexed.get(path), path, originalPath: change.path, patch: latest?.id });
      }
    }
    return [...indexed.values()];
  }, [sourceFiles, reports]);

  const hasBrowser = tabs.some(isWeb);
  const pages = new Map(browser?.pages.map((page) => [webKey(browser.id, page.id), page]));
  const currentPage = browser?.pages.find((page) => page.active) ?? browser?.pages[0];
  const selectedKey = active === 'browser' && browser && currentPage ? webKey(browser.id, currentPage.id) : active;

  const syncPages = useCallback((strip: BrowserPageStrip) => {
    setBrowser(strip);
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
  }, []);

  function activate(tab: Tab, replaceHome = false) {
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
    if (existing?.id) setBrowserRequest(existing);
    else if (!existing || !hasBrowser) setBrowserRequest({ url, newPage: hasBrowser });
    activate('browser', active === 'home');
  }

  function launch(tab: Tab) {
    if (tab === 'browser') browse();
    else activate(tab, active === 'home');
  }

  function closeTab(tab: Tab) {
    const index = tabs.findIndex((t) => (tab === 'browser' ? isWeb(t) : t === tab));
    const next = tabs.filter((t) => (tab === 'browser' ? !isWeb(t) : t !== tab));
    if (tab === 'browser') {
      setBrowserRequest(undefined);
      setBrowser(undefined);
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
      activate(paneFor(target));
    }
  }

  useLayoutEffect(() => {
    if (!request) return;
    if (request.kind === 'diff') {
      activate('diff', active === 'home');
    } else if (request.kind === 'browser') {
      browse(undefined, request.browser);
    }
  }, [request?.serial]);

  useEffect(() => {
    if (!open || !conversation) {
      setLoading(false);
      setError(false);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    setError(false);
    fetch('/api/chat/conversations/' + encodeURIComponent(conversation) + '/workbench/files', {
      signal: ctrl.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw Error();
        const result = (await res.json()) as { files: WorkFile[] };
        if (!ctrl.signal.aborted) setSourceFiles(result.files);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setError(true);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [open, conversation, reload]);

  const results = files.filter((f) => f.path.toLowerCase().includes(query.trim().toLowerCase()));
  const exactFile = results.find((f) =>
    [f.path, f.path.split('/').at(-1)].some((name) => name?.toLowerCase() === query.trim().toLowerCase()),
  );
  const url = exactFile ? null : browserUrl(query);
  const panes: Tab[] = [
    ...tabs.filter((tab): tab is Exclude<Tab, 'browser'> => !isWeb(tab)),
    ...(hasBrowser ? (['browser'] as const) : []),
  ];

  return (
    <aside
      ref={panel}
      id="chat-workbench"
      className="chat-workbench"
      data-open={open}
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
        }
      }}
    >
      {open && !expanded && !overlay && (
        <SidebarSeparator pane="workbench" controls="chat-workbench" label={L('Resize workbench', '调整工作台宽度')} />
      )}
      <div
        className="lg-spotlight ah-workbench"
        onPointerMove={spotlight.onPointerMove}
        onPointerLeave={spotlight.onPointerLeave}
      >
        <header className="ah-bench-header">
          <div className="ah-bench-tabs" role="tablist" aria-label={L('Workbench tabs', '工作台标签页')}>
            {tabs.map((tab) => {
              const page = pages.get(tab);
              const pane = paneFor(tab);
              const Icon = ICONS[pane];
              const selected = selectedKey === tab;
              const label = page ? page.title || page.url : names[pane];
              return (
                <div key={tab} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                  <button
                    type="button"
                    role="tab"
                    id={tabPrefix + tab}
                    aria-selected={selected}
                    className="ah-bench-tab"
                    onClick={() => activate(pane)}
                  >
                    <Icon size={13} />
                    <span>{label}</span>
                  </button>
                  {selected && tab !== 'home' && (
                    <button
                      type="button"
                      className="bench-close-tab"
                      aria-label={L('Close tab', '关闭标签页')}
                      onClick={() => (page ? browserControls.current?.close(page.id) : closeTab(pane))}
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
          {panes.map((tab) => (
            <div key={tab} className="bench-pane" role="tabpanel" hidden={tab !== active}>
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
                          {TOOLS.map((t) => {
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

              {tab === 'files' &&
                (error ? (
                  <p className="bench-hint" role="alert">
                    {L('Could not read workspace.', '未能读取工作区。')}{' '}
                    <button type="button" onClick={() => setReload((n) => n + 1)}>
                      {L('Retry', '重试')}
                    </button>
                  </p>
                ) : loading && !files.length ? (
                  <p className="bench-hint" role="status">
                    {L('Loading files…', '读取文件中…')}
                  </p>
                ) : (
                  <FileManager
                    reloadToken={reload}
                    files={files}
                    conversation={conversation ?? ''}
                    path={selection?.path}
                    patch={selection?.patch}
                    select={(path) => setSelection(path ? { path } : undefined)}
                    reload={() => setReload((n) => n + 1)}
                    L={L}
                  />
                ))}

              {tab === 'terminal' && (
                <InteractiveTerminalTool
                  conversation={conversation}
                  active={open && active === 'terminal'}
                  files={files}
                  filesAvailable={!error && !loading}
                  L={L}
                />
              )}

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

              {tab === 'browser' && open && (
                <BrowserPanel
                  embedded
                  visible={active === 'browser'}
                  L={L}
                  conversationId={conversation}
                  pageControls={browserControls}
                  onPages={syncPages}
                  onLastPageClosed={() => closeTab('browser')}
                  requestedSession={browserRequest}
                  onRequestHandled={() => setBrowserRequest(undefined)}
                />
              )}
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}
