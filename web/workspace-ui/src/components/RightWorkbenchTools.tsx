import { threadPath } from '../live/api';
import { useBrowserWorkbench } from '../live/browser';
import { useTerminal } from '../live/terminal';
import { type HistoryEntry, useCommitTrail, useFileIndex, useWorkspaceFile } from '../live/workbench';
import { agentDisplayName } from '../data/bots';
import { useWorkspaceData } from '../live/WorkspaceData';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  AlignJustify,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  GitCompareArrows,
  GitFork,
  Globe,
  Hand,
  History,
  MessageSquare,
  Play,
  Plus,
  Quote,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Search,
  Terminal,
  TerminalSquare,
  X,
} from 'lucide-react';
import {
  CheckpointRecord,
  type CommitRecord,
  ContextUsageSnapshot,
  contextWindowLabel,
  FileDiffSummary,
  REPO_COMMITS,
  WORKSPACE_DIFFS,
  WORKSPACE_FILES,
} from '../data/harness';

// ============================================================================
// 1. FILE MANAGER (workbench-files.tsx — Nested Folder Tree + Split Code Reader)
// ============================================================================
export const RoppoFileManagerView: React.FC<{
  wide: boolean;
  initialFile?: string;
  onInsertReference: (text: string) => void;
}> = ({ wide, initialFile, onInsertReference }) => {
  const live = useWorkspaceData();
  const index = useFileIndex(live?.selected, true);
  const files = live ? index.files : WORKSPACE_FILES;
  const [query, setQuery] = useState('');
  const [collapsedDirs, setCollapsedDirs] = useState<string[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(
    initialFile ?? (!live && wide ? WORKSPACE_FILES[0].path : null)
  );
  const [copied, setCopied] = useState(false);

  const folded = useMemo(() => new Set(collapsedDirs), [collapsedDirs]);
  useEffect(() => {
    if (initialFile && files.some(file => file.path === initialFile)) setSelectedPath(initialFile);
  }, [initialFile, files]);
  const reading = useWorkspaceFile(live?.selected, selectedPath);
  const selectedFile = live
    ? reading ?? (selectedPath ? { path: selectedPath, lines: ['正在读取…'] } : null)
    : WORKSPACE_FILES.find(file => file.path === selectedPath) ?? null;

  const toggleDir = (dir: string) => {
    setCollapsedDirs((prev) =>
      prev.includes(dir) ? prev.filter((d) => d !== dir) : [...prev, dir]
    );
  };

  const getEntries = (dir: string) => {
    const map = new Map<string, boolean>();
    for (const f of files) {
      if (dir && !f.path.startsWith(dir + '/')) continue;
      const rel = dir ? f.path.slice(dir.length + 1) : f.path;
      const [name, ...rest] = rel.split('/');
      if (name) map.set(name, rest.length > 0);
    }
    return [...map.entries()].sort(
      ([a, ad], [b, bd]) => Number(bd) - Number(ad) || a.localeCompare(b)
    );
  };

  const renderTree = (dir = '', depth = 0): React.ReactNode => {
    const rows = query.trim()
      ? files.filter((f) =>
          f.path.toLowerCase().includes(query.trim().toLowerCase())
        ).map((f) => [f.path, false] as const)
      : getEntries(dir);

    return rows.map(([name, isFolder]) => {
      const fullPath = dir ? `${dir}/${name}` : name;
      const isCollapsed = folded.has(fullPath);
      const isCurrent = fullPath === selectedPath;
      return (
        <div key={fullPath}>
          <button
            type="button"
            onClick={() =>
              isFolder ? toggleDir(fullPath) : setSelectedPath(fullPath)
            }
            style={{
              width: '100%',
              padding: '6px 8px',
              paddingLeft: 8 + depth * 13,
              borderRadius: 9,
              background: isCurrent ? 'var(--workspace-control-hover, #EFEFF2)' : 'transparent',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12,
              fontWeight: isCurrent ? 600 : 450,
              color: isCurrent ? 'var(--workspace-control-ink, #18181B)' : 'var(--workspace-control-ink, #3F3F46)',
              textAlign: 'left',
            }}
          >
            {isFolder ? (
              isCollapsed ? (
                <ChevronRight size={12.5} color="var(--workspace-subtle, #8E8E95)" />
              ) : (
                <ChevronDown size={12.5} color="var(--workspace-subtle, #8E8E95)" />
              )
            ) : (
              <span style={{ width: 12.5, flexShrink: 0 }} />
            )}
            {isFolder ? (
              isCollapsed ? (
                <Folder size={13.5} color="var(--workspace-subtle, #71717A)" />
              ) : (
                <FolderOpen size={13.5} color="var(--workspace-subtle, #52525B)" />
              )
            ) : (
              <FileCode2 size={13.5} color="var(--workspace-subtle, #52525B)" />
            )}
            <span
              style={{
                flex: 1,
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {name}
            </span>
          </button>
          {isFolder && !isCollapsed && !query.trim() && renderTree(fullPath, depth + 1)}
        </div>
      );
    });
  };

  const showTree = wide || !selectedFile;
  const showReader = wide || Boolean(selectedFile);

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: wide ? '230px minmax(0, 1fr)' : 'minmax(0, 1fr)',
        gap: 10,
        height: '100%',
        minHeight: 420,
      }}
    >
      {showTree && (
        <div
          style={{
            border: '1px solid var(--workspace-border, #EFEFF2)',
            borderRadius: 15,
            background: 'var(--workspace-control, #FFFFFF)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              padding: '8px 10px',
              borderBottom: '1px solid var(--workspace-control-hover, #F2F2F5)',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <Search size={13} color="var(--workspace-subtle, #8E8E95)" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选文件"
              style={{ flex: 1, fontSize: 12, color: 'var(--workspace-control-ink, #18181B)' }}
            />
            <button
              type="button"
              title="刷新文件"
              onClick={() => setQuery('')}
              style={{ color: 'var(--workspace-subtle, #71717A)', display: 'inline-flex' }}
            >
              <RefreshCw size={12.5} />
            </button>
          </div>
          <div
            className="clean-scroll"
            style={{ flex: 1, overflowY: 'auto', padding: 6 }}
          >
            {renderTree()}
          </div>
        </div>
      )}

      {showReader && (
        <div
          style={{
            border: '1px solid var(--workspace-border, #EFEFF2)',
            borderRadius: 15,
            background: 'var(--workspace-control, #FFFFFF)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {selectedFile ? (
            <>
              <header
                style={{
                  padding: '8px 11px',
                  borderBottom: '1px solid var(--workspace-control-hover, #F2F2F5)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  background: 'var(--workspace-control-hover, #FAFAFB)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    minWidth: 0,
                  }}
                >
                  {!wide && (
                    <button
                      type="button"
                      onClick={() => setSelectedPath(null)}
                      title="返回文件列表"
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: 999,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--workspace-subtle, #52525B)',
                        background: 'var(--workspace-control-hover, #EFEFF2)',
                      }}
                    >
                      <ChevronLeft size={14} />
                    </button>
                  )}
                  <FileText size={13.5} color="var(--workspace-subtle, #71717A)" />
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      color: 'var(--workspace-control-ink, #18181B)',
                      fontFamily: 'SF Mono, ui-monospace, monospace',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {selectedFile.path}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard
                        ?.writeText(selectedFile.lines.join('\n'))
                        .catch(() => {});
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1500);
                    }}
                    style={{
                      height: 24,
                      padding: '0 8px',
                      borderRadius: 999,
                      border: '1px solid var(--workspace-border, #E4E4EA)',
                      background: 'var(--workspace-control, #FFFFFF)',
                      fontSize: 11,
                      color: 'var(--workspace-control-ink, #3F3F46)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                    }}
                  >
                    {copied ? <Check size={11} /> : <Copy size={11} />}
                    {copied ? '已复制' : '复制'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onInsertReference(`@${selectedFile.path} `)
                    }
                    style={{
                      height: 24,
                      padding: '0 9px',
                      borderRadius: 999,
                      background: 'var(--roppo-active, #18181B)',
                      color: 'var(--roppo-on-active, #FFFFFF)',
                      fontSize: 11,
                      fontWeight: 500,
                    }}
                  >
                    引用
                  </button>
                </div>
              </header>
              <div
                className="clean-scroll"
                style={{
                  flex: 1,
                  overflow: 'auto',
                  padding: '8px 0',
                  fontFamily: 'SF Mono, ui-monospace, monospace',
                  fontSize: 11.5,
                  lineHeight: 1.65,
                }}
              >
                {selectedFile.lines.map((line, i) => (
                  <div
                    key={i}
                    style={{
                      display: 'flex',
                      padding: '0 12px',
                      color: 'var(--workspace-control-ink, #27272A)',
                    }}
                  >
                    <span
                      style={{
                        width: 28,
                        flexShrink: 0,
                        color: 'var(--workspace-subtle, #A1A1AA)',
                        userSelect: 'none',
                        textAlign: 'right',
                        paddingRight: 10,
                      }}
                    >
                      {i + 1}
                    </span>
                    <code style={{ whiteSpace: 'pre' }}>{line || ' '}</code>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                color: 'var(--workspace-subtle, #8E8E95)',
                fontSize: 12.5,
                padding: 32,
              }}
            >
              <FolderOpen size={24} strokeWidth={1.6} />
              <span>选择文件查看内容</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// ============================================================================
// 2. TERMINAL (workspace-terminal.tsx + CommandHistory.tsx)
// ============================================================================
interface TermSession {
  id: string;
  label: string;
  author: 'user' | 'agent';
  lines: Array<{ id: string; cmd?: string; out: string }>;
}

const RECORDED_JOBS = [
  {
    id: 'job-1',
    command: 'npm test -- --run src/listeners/slackSocket.test.ts',
    exitCode: 0,
    output:
      '✓ src/listeners/slackSocket.test.ts (4 tests) 26ms\n  ✓ ignores non-mentioned messages (zero token burn)\n  ✓ wakes on explicit @manager mention in thread\nTest Files  1 passed (1)\n     Tests  4 passed (4)',
  },
  {
    id: 'job-2',
    command: 'git diff --stat roppo/harness-tools-dev',
    exitCode: 0,
    output:
      ' src/listeners/slackSocket.ts | 6 ++++--\n src/transport/reconnect.ts   | 4 +++-\n 2 files changed, 7 insertions(+), 3 deletions(-)',
  },
  {
    id: 'job-3',
    command: 'tsc --noEmit',
    exitCode: 0,
    output: 'Found 0 errors. Watching for file changes.',
  },
];

export const RoppoTerminalView: React.FC<{
  onInsertReference: (text: string) => void;
}> = ({ onInsertReference }) => {
  const live = useWorkspaceData();
  const [demoSessions, setSessions] = useState<TermSession[]>([
    {
      id: 'term-1',
      label: '终端 1',
      author: 'user',
      lines: [
        {
          id: 'l-1',
          cmd: 'git status -sb',
          out: '## roppo/harness-tools-dev...origin/roppo/harness-tools-dev\n M src/listeners/slackSocket.ts\n M src/transport/reconnect.ts',
        },
      ],
    },
    {
      id: 'term-2',
      label: 'Agent 终端 · Harness',
      author: 'agent',
      lines: [
        {
          id: 'l-a1',
          cmd: 'npm test -- --run',
          out: '✓ src/listeners/slackSocket.test.ts (4 tests)\n✓ src/transport/reconnect.test.ts (3 tests)\nTests  7 passed (7)',
        },
      ],
    },
  ]);
  const [activeId, setActiveId] = useState('term-1');
  const [historyMode, setHistoryMode] = useState(false);
  const [selectedJobId, setSelectedJobId] = useState(live ? '' : RECORDED_JOBS[0].id);
  const [finding, setFinding] = useState(false);
  const [needle, setNeedle] = useState('');
  const [input, setInput] = useState('');
  const [copied, setCopied] = useState(false);

  const terminal = useTerminal(live?.selected, historyMode, selectedJobId, live?.ensureThread, live?.report);
  const sessions = live ? (terminal.listing?.sessions ?? []).map(session => ({
    id: session.id, author: session.author,
    label: session.label ?? (session.author === 'agent' ? 'Agent 终端 ' : '终端 ') + session.number,
    lines: terminal.output && session.id === terminal.sessionId ? [{ id: session.id, out: terminal.output.text }] : [],
  } satisfies TermSession)) : demoSessions;
  const current: TermSession = sessions.find(s => s.id === (live ? terminal.sessionId : activeId)) ?? sessions[0] ??
    { id: '', label: '终端', author: 'user', lines: [] };
  const jobs = live ? terminal.jobHistory?.jobs ?? [] : RECORDED_JOBS;
  const selectedJob = live
    ? terminal.jobHistory?.selected ?? { id: '', command: '', output: '暂无命令历史。', exitCode: undefined }
    : RECORDED_JOBS.find(job => job.id === selectedJobId) ?? RECORDED_JOBS[0];
  const handleError = (error: unknown) => live?.report(error instanceof Error ? error.message : String(error));

  const handleNewSession = () => {
    if (live) {
      void terminal.open().then(() => setHistoryMode(false)).catch(handleError);
      return;
    }
    // Number from the highest label in use, so closing a session can't make the
    // next one collide with an existing tab
    const usedNums = sessions.map((s) => {
      const m = /^终端 (\d+)$/.exec(s.label);
      return m ? Number(m[1]) : 0;
    });
    const nextNum = Math.max(0, ...usedNums) + 1;
    const id = `term-${Date.now()}`;
    setSessions((prev) => [
      ...prev,
      {
        id,
        label: `终端 ${nextNum}`,
        author: 'user',
        lines: [{ id: `w-${Date.now()}`, out: '~/workspace/roppo — zsh ready' }],
      },
    ]);
    setActiveId(id);
    setHistoryMode(false);
  };

  const handleCloseCurrent = () => {
    if (live) {
      void terminal.close().catch(handleError);
      return;
    }
    if (sessions.length <= 1) return;
    const idx = sessions.findIndex((s) => s.id === current.id);
    const next = sessions.filter((s) => s.id !== current.id);
    setSessions(next);
    setActiveId(next[Math.min(idx, next.length - 1)].id);
  };

  const handleRun = (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = input.trim();
    if (!cmd) return;
    if (live) {
      setInput('');
      void terminal.run(cmd).catch(error => { setInput(value => value || cmd); handleError(error); });
      return;
    }
    if (cmd === 'clear') {
      setSessions((prev) =>
        prev.map((s) => (s.id === current.id ? { ...s, lines: [] } : s))
      );
      setInput('');
      return;
    }
    let out = '';
    if (cmd.startsWith('git status')) {
      out =
        'On branch roppo/harness-tools-dev\n  modified:   src/listeners/slackSocket.ts\n  modified:   src/transport/reconnect.ts';
    } else if (cmd.startsWith('ls')) {
      out = WORKSPACE_FILES.map((f) => f.path).join('\n');
    } else if (cmd === 'pwd') {
      out = '/Users/alex/workspace/roppo';
    } else if (cmd.startsWith('npm test') || cmd.startsWith('vitest')) {
      out =
        '✓ src/listeners/slackSocket.test.ts (4 tests) 22ms\n✓ src/transport/reconnect.test.ts (3 tests) 18ms\nTests  7 passed (7)';
    } else if (cmd.startsWith('git log')) {
      out =
        'a4f92c1 feat(chat): add composer slash menu, model dial & context ring\n9e21b07 feat(workbench): wire checkpoints fork rail & commit trail\n5c83d44 fix(transport): reset reconnect backoff on pong heartbeat';
    } else {
      out = `${cmd}\nexit code 0`;
    }
    setSessions((prev) =>
      prev.map((s) =>
        s.id === current.id
          ? { ...s, lines: [...s.lines, { id: `ln-${Date.now()}`, cmd, out }] }
          : s
      )
    );
    setInput('');
  };

  const matchCount = useMemo(() => {
    if (!needle.trim()) return 0;
    const q = needle.toLowerCase();
    return current.lines.filter(
      (l) =>
        l.out.toLowerCase().includes(q) ||
        (l.cmd ?? '').toLowerCase().includes(q)
    ).length;
  }, [current.lines, needle]);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        height: '100%',
        minHeight: 400,
      }}
    >
      {/* Branch Terminal Top Bar: Folder + Session Select + History Toggle + New Terminal */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          flexWrap: 'wrap',
        }}
      >
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            fontSize: 11.5,
            color: 'var(--workspace-subtle, #6E6E77)',
          }}
        >
          <Folder size={13.5} />
          <span>{live ? (terminal.listing?.directory ?? live.selectedRow?.project ?? '工作区').split('/').at(-1) : 'roppo'}</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          {!historyMode && (
            <select
              value={current.id}
              onChange={e => live ? void terminal.select(e.target.value).catch(handleError) : setActiveId(e.target.value)}
              style={{
                height: 27,
                padding: '0 9px',
                borderRadius: 999,
                border: '1px solid var(--workspace-border, #E6E6EC)',
                background: 'var(--workspace-control, #F7F7F9)',
                fontSize: 11.5,
                color: 'var(--workspace-control-ink, #18181B)',
              }}
            >
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => setHistoryMode((v) => !v)}
            title={historyMode ? '返回实时终端' : '命令历史'}
            style={{
              height: 27,
              padding: '0 9px',
              borderRadius: 999,
              border: '1px solid var(--workspace-border, #E6E6EC)',
              background: historyMode ? 'var(--roppo-active, #18181B)' : 'var(--workspace-control, #FFFFFF)',
              color: historyMode ? 'var(--roppo-on-active, #FFFFFF)' : 'var(--workspace-subtle, #52525B)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 11.2,
            }}
          >
            {historyMode ? (
              <TerminalSquare size={12.5} />
            ) : (
              <History size={12.5} />
            )}
            <span>{historyMode ? '实时终端' : '命令历史'}</span>
          </button>

          {!historyMode && (
            <button
              type="button"
              onClick={handleNewSession}
              title={live && terminal.listing?.enabled === false ? "当前工作区未启用终端" : "新建终端"}
              disabled={!!live && terminal.listing?.enabled === false}
              style={{
                width: 27,
                height: 27,
                borderRadius: 999,
                border: '1px solid var(--workspace-border, #E6E6EC)',
                background: 'var(--workspace-control, #FFFFFF)',
                color: 'var(--workspace-subtle, #52525B)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Plus size={14} />
            </button>
          )}
        </div>
      </div>

      {historyMode ? (
        /* CommandHistory view */
        <div
          style={{
            flex: 1,
            border: '1px solid var(--workspace-border, #EFEFF2)',
            borderRadius: 15,
            padding: 12,
            background: 'var(--workspace-control, #FFFFFF)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <select
            value={selectedJob.id}
            onChange={(e) => setSelectedJobId(e.target.value)}
            style={{
              height: 30,
              padding: '0 10px',
              borderRadius: 10,
              border: '1px solid var(--workspace-border, #E4E4EA)',
              fontSize: 12,
              fontFamily: 'SF Mono, ui-monospace, monospace',
              color: 'var(--workspace-control-ink, #18181B)',
            }}
          >
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.command}
              </option>
            ))}
          </select>

          <pre
            style={{
              margin: 0,
              padding: '9px 11px',
              borderRadius: 11,
              background: '#16161A',
              color: '#A7F3D0',
              fontSize: 11.5,
              fontFamily: 'SF Mono, ui-monospace, monospace',
              overflowX: 'auto',
            }}
          >
            {selectedJob.command ? '$ ' + selectedJob.command : ''}
          </pre>

          <pre
            style={{
              margin: 0,
              flex: 1,
              padding: '10px 11px',
              borderRadius: 11,
              background: '#FAFAFC',
              border: '1px solid var(--workspace-border, #EFEFF2)',
              color: 'var(--workspace-control-ink, #27272A)',
              fontSize: 11.5,
              lineHeight: 1.6,
              fontFamily: 'SF Mono, ui-monospace, monospace',
              whiteSpace: 'pre-wrap',
            }}
          >
            {selectedJob.output}
          </pre>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 11.2,
              color: 'var(--workspace-subtle, #71717A)',
            }}
          >
            <span>{selectedJob.exitCode !== undefined ? '退出码 ' + selectedJob.exitCode : ''}</span>
            <button
              type="button"
              onClick={() =>
                onInsertReference(
                  `命令 \`${selectedJob.command}\` 输出：\n\`\`\`\n${selectedJob.output}\n\`\`\``
                )
              }
              style={{
                padding: '3px 10px',
                borderRadius: 999,
                background: 'var(--roppo-active, #18181B)',
                color: 'var(--roppo-on-active, #FFFFFF)',
                fontSize: 11,
              }}
            >
              引用到对话
            </button>
          </div>
        </div>
      ) : (
        /* Live Console Surface */
        <div
          style={{
            flex: 1,
            borderRadius: 16,
            background: '#16161A',
            color: '#E4E4E7',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            fontFamily: 'SF Mono, ui-monospace, monospace',
            fontSize: 11.5,
          }}
        >
          {/* In-console action strip */}
          <div
            style={{
              padding: '7px 10px',
              borderBottom: '1px solid rgba(255,255,255,0.08)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
            }}
          >
            <span style={{ fontSize: 11, color: '#A1A1AA' }}>
              {current.label} · zsh
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                title="终端内查找"
                onClick={() => setFinding((v) => !v)}
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 7,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: finding ? '#FFFFFF' : '#A1A1AA',
                  background: finding ? 'rgba(255,255,255,0.14)' : 'transparent',
                }}
              >
                <Search size={12.5} />
              </button>
              <button
                type="button"
                title="复制输出"
                onClick={() => {
                  const txt = current.lines.map((l) => l.out).join('\n');
                  navigator.clipboard?.writeText(txt).catch(() => {});
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1400);
                }}
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 7,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#A1A1AA',
                }}
              >
                {copied ? <Check size={12.5} /> : <Copy size={12.5} />}
              </button>
              <button
                type="button"
                title="引用最后输出到对话"
                onClick={() => {
                  const last = current.lines[current.lines.length - 1];
                  if (last)
                    onInsertReference(
                      `终端输出：\n\`\`\`\n${last.out}\n\`\`\``
                    );
                }}
                style={{
                  height: 22,
                  padding: '0 8px',
                  borderRadius: 999,
                  background: 'rgba(255,255,255,0.1)',
                  color: '#E4E4E7',
                  fontSize: 10.5,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                <Quote size={10.5} />
                引用
              </button>
              {(live ? !!current.id : sessions.length > 1) && (
                <button
                  type="button"
                  title="关闭当前终端"
                  onClick={handleCloseCurrent}
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 7,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#A1A1AA',
                  }}
                >
                  <X size={12.5} />
                </button>
              )}
            </div>
          </div>

          {finding && (
            <div
              style={{
                padding: '6px 10px',
                borderBottom: '1px solid rgba(255,255,255,0.08)',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                background: 'rgba(255,255,255,0.04)',
              }}
            >
              <input
                autoFocus
                value={needle}
                onChange={(e) => setNeedle(e.target.value)}
                placeholder="查找终端输出..."
                style={{ flex: 1, color: '#FFFFFF', fontSize: 11.5 }}
              />
              {needle && (
                <span style={{ fontSize: 10.5, color: '#A1A1AA' }}>
                  {matchCount} 处
                </span>
              )}
              <ArrowUp size={12} color="#A1A1AA" />
              <ArrowDown size={12} color="#A1A1AA" />
              <button
                type="button"
                onClick={() => {
                  setFinding(false);
                  setNeedle('');
                }}
                style={{ color: '#A1A1AA' }}
              >
                <X size={12} />
              </button>
            </div>
          )}

          <div
            className="clean-scroll"
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 9,
            }}
          >
            {current.lines.map((item) => {
              const matched =
                needle.trim().length > 0 &&
                (item.out.toLowerCase().includes(needle.toLowerCase()) ||
                  (item.cmd ?? '').toLowerCase().includes(needle.toLowerCase()));
              return (
                <div
                  key={item.id}
                  style={{
                    borderRadius: 6,
                    padding: matched ? '4px 6px' : 0,
                    background: matched
                      ? 'rgba(255, 255, 255, 0.1)'
                      : 'transparent',
                  }}
                >
                  {item.cmd && <div style={{ color: '#A7F3D0' }}>$ {item.cmd}</div>}
                  <pre
                    style={{
                      margin: '3px 0 0',
                      whiteSpace: 'pre-wrap',
                      color: '#D4D4D8',
                      lineHeight: 1.55,
                    }}
                  >
                    {item.out}
                  </pre>
                </div>
              );
            })}
          </div>

          <form
            onSubmit={handleRun}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '9px 12px',
              borderTop: '1px solid rgba(255,255,255,0.08)',
            }}
          >
            <span style={{ color: '#A7F3D0' }}>$</span>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={live && terminal.listing?.enabled === false ? '当前工作区未启用终端' : '输入命令（git status / npm test / ls / pwd / git log / clear）'}
              readOnly={live ? current.author === 'agent' || terminal.listing?.enabled === false || terminal.output?.exited : undefined}
              onKeyDown={event => {
                if (live && event.ctrlKey && event.key.toLowerCase() === 'c' && !input) {
                  event.preventDefault();
                  void terminal.interrupt().catch(handleError);
                }
              }}
              style={{
                flex: 1,
                color: '#FFFFFF',
                fontSize: 11.5,
                fontFamily: 'inherit',
              }}
            />
          </form>
        </div>
      )}
    </div>
  );
};

// ============================================================================
// 3. FILE DIFFS (WorkerFileDiffCard.tsx — Unified & Split 2-Col + Versions + Copy Patch)
// ============================================================================
export const RoppoFileDiffView: React.FC<{
  diffs?: FileDiffSummary[];
  onInsertReference: (text: string) => void;
}> = ({ diffs = WORKSPACE_DIFFS, onInsertReference }) => {
  const live = useWorkspaceData();
  const [splitMap, setSplitMap] = useState<Record<string, boolean>>({});
  const [collapsedMap, setCollapsedMap] = useState<Record<string, boolean>>({});
  const [copiedFile, setCopiedFile] = useState<string | null>(null);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div
        style={{
          padding: '8px 12px',
          borderRadius: 13,
          background: 'var(--workspace-control, #F6F6F8)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: 12,
          color: 'var(--workspace-control-ink, #3F3F46)',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 550 }}>
          <GitCompareArrows size={14} color="var(--workspace-control-ink, #18181B)" />
          改动了 {diffs.length} 个文件
        </span>
        <span style={{ fontSize: 11.2, color: 'var(--workspace-subtle, #8E8E95)' }}>
          {diffs.length} 个版本
        </span>
      </div>

      {diffs.map((d) => {
        const isSplit = Boolean(splitMap[d.file]);
        const isCollapsed = Boolean(collapsedMap[d.file]);
        const oldCount = d.lines.filter((ln) => ln.kind !== 'add').length;
        const newCount = d.lines.filter((ln) => ln.kind !== 'del').length;

        // Build side-by-side pairs for Split mode
        const pairs: Array<{
          left?: (typeof d.lines)[number];
          right?: (typeof d.lines)[number];
        }> = [];
        if (isSplit) {
          let dels: typeof d.lines = [];
          let adds: typeof d.lines = [];
          const flush = () => {
            const n = Math.max(dels.length, adds.length);
            for (let i = 0; i < n; i++) pairs.push({ left: dels[i], right: adds[i] });
            dels = [];
            adds = [];
          };
          for (const ln of d.lines) {
            if (ln.kind === 'del') dels.push(ln);
            else if (ln.kind === 'add') adds.push(ln);
            else {
              flush();
              pairs.push({ left: ln, right: ln });
            }
          }
          flush();
        }

        return (
          <div
            key={d.file}
            style={{
              border: '1px solid var(--workspace-border, #EFEFF2)',
              borderRadius: 15,
              background: 'var(--workspace-control, #FFFFFF)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                padding: '8px 10px',
                background: 'var(--workspace-control-hover, #FAFAFB)',
                borderBottom: isCollapsed ? 'none' : '1px solid var(--workspace-border, #EFEFF2)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                flexWrap: 'wrap',
              }}
            >
              <button
                type="button"
                onClick={() =>
                  setCollapsedMap((p) => ({ ...p, [d.file]: !p[d.file] }))
                }
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  minWidth: 0,
                  flex: 1,
                  textAlign: 'left',
                }}
              >
                <ChevronDown
                  size={13}
                  color="var(--workspace-subtle, #71717A)"
                  style={{
                    transform: isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
                    transition: 'transform 140ms ease',
                  }}
                />
                <FileCode2 size={13.5} color="var(--workspace-subtle, #52525B)" />
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'var(--workspace-control-ink, #18181B)',
                    fontFamily: 'SF Mono, ui-monospace, monospace',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {d.file}
                </span>
                <span style={{ fontSize: 11, color: 'var(--workspace-success, #059669)' }}>+{d.added}</span>
                <span style={{ fontSize: 11, color: 'var(--workspace-danger, #DC2626)' }}>-{d.removed}</span>
              </button>

              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <button
                  type="button"
                  title={isSplit ? '切换统一视图' : '切换分栏对比视图'}
                  onClick={() =>
                    setSplitMap((p) => ({ ...p, [d.file]: !p[d.file] }))
                  }
                  style={{
                    width: 25,
                    height: 25,
                    borderRadius: 8,
                    border: '1px solid var(--workspace-border, #E6E6EC)',
                    background: isSplit ? 'var(--roppo-active, #18181B)' : 'var(--workspace-control, #FFFFFF)',
                    color: isSplit ? 'var(--roppo-on-active, #FFFFFF)' : 'var(--workspace-subtle, #52525B)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {isSplit ? <AlignJustify size={12} /> : <Columns2 size={12} />}
                </button>
                <button
                  type="button"
                  title="复制 Unified Patch"
                  onClick={() => {
                    if (live?.selected && d.patchId) {
                      void fetch(threadPath(live.selected, '/patches/' + encodeURIComponent(d.patchId)))
                        .then(response => {
                          if (!response.ok) throw new Error('无法读取文件改动。');
                          return response.text();
                        })
                        .then(patch => navigator.clipboard.writeText(patch))
                        .then(() => {
                          setCopiedFile(d.file);
                          window.setTimeout(() => setCopiedFile(null), 1400);
                        }).catch(error => live.report(error.message));
                      return;
                    }
                    const patch = d.lines
                      .map(
                        (l) =>
                          `${l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}${l.code}`
                      )
                      .join('\n');
                    navigator.clipboard?.writeText(patch).catch(() => {});
                    setCopiedFile(d.file);
                    window.setTimeout(() => setCopiedFile(null), 1400);
                  }}
                  style={{
                    width: 25,
                    height: 25,
                    borderRadius: 8,
                    border: '1px solid var(--workspace-border, #E6E6EC)',
                    background: 'var(--workspace-control, #FFFFFF)',
                    color: 'var(--workspace-subtle, #52525B)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {copiedFile === d.file ? <Check size={12} /> : <Copy size={12} />}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onInsertReference(`请审查改动 [${d.file}](${d.file})`)
                  }
                  style={{
                    height: 25,
                    padding: '0 9px',
                    borderRadius: 999,
                    background: 'var(--roppo-active, #18181B)',
                    color: 'var(--roppo-on-active, #FFFFFF)',
                    fontSize: 11,
                    fontWeight: 500,
                  }}
                >
                  引用
                </button>
              </div>
            </div>

            {!isCollapsed && (
              <div
                style={{
                  fontFamily: 'SF Mono, ui-monospace, monospace',
                  fontSize: 11,
                  lineHeight: 1.6,
                  overflowX: 'auto',
                }}
              >
                <div
                  style={{
                    padding: '3px 10px',
                    background: 'var(--workspace-control-hover, #F5F5F7)',
                    color: 'var(--workspace-subtle, #8E8E95)',
                    fontSize: 10.5,
                  }}
                >
                  @@ -{d.lines[0]?.num ?? 1},{oldCount} +{d.lines[0]?.num ?? 1},
                  {newCount} @@
                </div>

                {isSplit ? (
                  <div>
                    {pairs.map((pair, idx) => (
                      <div
                        key={idx}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '1fr 1fr',
                          borderBottom: '1px solid var(--workspace-control-hover, #F6F6F8)',
                        }}
                      >
                        <div
                          style={{
                            padding: '1px 8px',
                            borderRight: '1px solid var(--workspace-border, #EFEFF2)',
                            background:
                              pair.left?.kind === 'del'
                                ? 'rgba(239,68,68,0.08)'
                                : 'transparent',
                            color:
                              pair.left?.kind === 'del' ? 'var(--workspace-danger, #991B1B)' : 'var(--workspace-control-ink, #3F3F46)',
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                          }}
                        >
                          <span style={{ opacity: 0.45, marginRight: 6 }}>
                            {pair.left?.num ?? ''}
                          </span>
                          {pair.left?.code ?? ''}
                        </div>
                        <div
                          style={{
                            padding: '1px 8px',
                            background:
                              pair.right?.kind === 'add'
                                ? 'rgba(16,185,129,0.09)'
                                : 'transparent',
                            color:
                              pair.right?.kind === 'add' ? 'var(--workspace-success, #065F46)' : 'var(--workspace-control-ink, #3F3F46)',
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                          }}
                        >
                          <span style={{ opacity: 0.45, marginRight: 6 }}>
                            {pair.right?.num ?? ''}
                          </span>
                          {pair.right?.code ?? ''}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ padding: '4px 0' }}>
                    {d.lines.map((ln) => (
                      <div
                        key={`${d.file}-${ln.num}-${ln.kind}`}
                        style={{
                          display: 'flex',
                          padding: '0 10px',
                          background:
                            ln.kind === 'add'
                              ? 'rgba(16,185,129,0.09)'
                              : ln.kind === 'del'
                                ? 'rgba(239,68,68,0.08)'
                                : 'transparent',
                          color:
                            ln.kind === 'add'
                              ? 'var(--workspace-success, #065F46)'
                              : ln.kind === 'del'
                                ? 'var(--workspace-danger, #991B1B)'
                                : 'var(--workspace-control-ink, #3F3F46)',
                          whiteSpace: 'pre',
                        }}
                      >
                        <span style={{ width: 22, opacity: 0.45, textAlign: 'right', marginRight: 6 }}>
                          {ln.kind !== 'add' ? ln.num : ''}
                        </span>
                        <span style={{ width: 22, opacity: 0.45, textAlign: 'right', marginRight: 8 }}>
                          {ln.kind !== 'del' ? ln.num : ''}
                        </span>
                        <span style={{ width: 12, fontWeight: 700 }}>
                          {ln.kind === 'add' ? '+' : ln.kind === 'del' ? '-' : ' '}
                        </span>
                        <span>{ln.code}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

// ============================================================================
// 4. EMBEDDED BROWSER (browser.tsx — Multi-Tab + Nav Controls + Take Control)
// ============================================================================
const BROWSER_PAGES: Record<
  string,
  { title: string; summary: string; bullets: string[]; links: Array<{ label: string; url: string }> }
> = {
  'https://api.slack.com/events/app_mention': {
    title: 'Slack Events API — app_mention',
    summary:
      '订阅 app_mention 事件后，仅当频道成员显式 @bot 时向 Socket Mode 推送事件负载，空闲期间零轮询、零 Token 消耗。',
    bullets: [
      '事件字段包含 user、channel、text、ts 与 thread_ts，可直接原线程回复。',
      '建议配合 allowlist 过滤指定发送者，避免频道杂音触发上下文调用。',
    ],
    links: [
      {
        label: '查看 Roppo 分支源码',
        url: 'https://github.com/pythc/agent-hub',
      },
      {
        label: '查看 WebSocket 心跳重连规范',
        url: 'https://developer.mozilla.org/en-US/docs/Web/API/WebSocket',
      },
    ],
  },
  'https://github.com/pythc/agent-hub': {
    title: 'Roppo · roppo/harness-tools-dev',
    summary:
      '包含 Roppo 工作台侧栏、检查点分叉轨道、多智能体协作时间线、上下文用量与 Slash 命令面板的完整实现。',
    bullets: [
      'web/chat/lumina/AgentCheckpoints.tsx — SVG 分支轨道与检查点分叉',
      'web/chat/lumina/AgentBranches.tsx — 多泳道协作时间线与上下文隔离',
      'web/chat/lumina/ContextUsageInspector.tsx — 分段构成与宿主预算检验器',
    ],
    links: [
      {
        label: '返回 Slack Events API 文档',
        url: 'https://api.slack.com/events/app_mention',
      },
    ],
  },
  'https://developer.mozilla.org/en-US/docs/Web/API/WebSocket': {
    title: 'WebSocket API — MDN Web Docs',
    summary:
      '心跳 pong 响应是判定链路恢复健康的核心信号，应在收到 pong 时重置指数退避计数 backoffAttempt = 0。',
    bullets: [
      '指数退避上限建议设为 30s，避免弱网抖动后产生重连风暴。',
      '断线期间缓存待发送心跳，重连后立即核对会话状态。',
    ],
    links: [
      {
        label: '前往 Roppo 仓库',
        url: 'https://github.com/pythc/agent-hub',
      },
    ],
  },
};

export const RoppoBrowserView: React.FC<{
  onInsertReference: (text: string) => void;
}> = ({ onInsertReference }) => {
  const live = useWorkspaceData();
  const browser = useBrowserWorkbench(live?.selected, live?.ensureThread, live?.report);
  const [demoPages, setPages] = useState([
    {
      id: 'bp-1',
      history: ['https://api.slack.com/events/app_mention'],
      idx: 0,
    },
  ]);
  const [activeId, setActiveId] = useState('bp-1');
  const [urlDraft, setUrlDraft] = useState(
    'https://api.slack.com/events/app_mention'
  );
  const [demoControl, setUserControl] = useState(false);
  const pages = live ? (browser.session?.tabs ?? []).map(tab => ({
    id: tab.id, history: [tab.url], idx: 0,
  })) : demoPages;
  const activePage = browser.session?.tabs.find(tab => tab.active);
  const cur = pages.find(page => page.id === (live ? activePage?.id : activeId)) ??
    pages[0] ?? { id: '', history: [''], idx: 0 };
  const currentUrl = cur.history[cur.idx];
  const userControl = live ? !!browser.session?.controlledByYou : demoControl;
  useEffect(() => { if (live) setUrlDraft(currentUrl); }, [!!live, currentUrl]);
  const demoPage = BROWSER_PAGES[currentUrl] ?? {
    title: currentUrl,
    summary: '已加载目标网页内容，可接管页面交互或引用当前链接到对话。',
    bullets: ['支持在内置沙箱浏览器中继续浏览并同步会话上下文。'],
    links: [
      {
        label: '返回 Slack Events API 文档',
        url: 'https://api.slack.com/events/app_mention',
      },
    ],
  };

  const pageData = live ? {
    title: activePage?.title || browser.session?.title || currentUrl || '内置浏览器',
    summary: browser.enabled === false ? '浏览器未启用。'
      : browser.session ? '' : '输入网址或新建浏览器标签页。',
    bullets: [], links: [],
  } : demoPage;
  const navigate = (nextUrl: string) => {
    const clean = nextUrl.trim();
    if (!clean) return;
    if (live) {
      const url = /^[a-z][a-z0-9+.-]*:/i.test(clean) ? clean : 'https://' + clean;
      void browser.perform({ action: 'navigate', url });
      return;
    }
    setPages((prev) =>
      prev.map((p) => {
        if (p.id !== cur.id) return p;
        const nextHistory = [...p.history.slice(0, p.idx + 1), clean];
        return { ...p, history: nextHistory, idx: nextHistory.length - 1 };
      })
    );
    setUrlDraft(clean);
  };

  const goStep = (delta: -1 | 1) => {
    if (live) {
      void browser.perform({ action: delta === -1 ? 'back' : 'forward' });
      return;
    }
    const nextIdx = cur.idx + delta;
    if (nextIdx < 0 || nextIdx >= cur.history.length) return;
    setPages((prev) =>
      prev.map((p) => (p.id === cur.id ? { ...p, idx: nextIdx } : p))
    );
    setUrlDraft(cur.history[nextIdx]);
  };

  // Reload refreshes the current entry in place; unlike navigate() it must not
  // grow history or discard the forward entries
  const reload = () => {
    if (live) {
      if (browser.session) void browser.perform({ action: 'reload' });
      return;
    }
    setPages((prev) => prev.map((p) => (p.id === cur.id ? { ...p } : p)));
    setUrlDraft(currentUrl);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 9, height: '100%' }}>
      {/* Browser page tabs */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
        {pages.map((p, i) => {
          const active = p.id === cur.id;
          return (
            <div
              key={p.id}
              onClick={() => {
                if (live) void browser.perform({ action: 'select_tab', tab: p.id });
                else {
                  setActiveId(p.id);
                  setUrlDraft(p.history[p.idx]);
                }
              }}
              style={{
                height: 25,
                padding: '0 8px',
                borderRadius: 999,
                background: active ? 'var(--workspace-control-hover, #EFEFF2)' : 'var(--workspace-control-hover, #F8F8FA)',
                fontSize: 11.2,
                fontWeight: active ? 600 : 450,
                color: active ? 'var(--workspace-control-ink, #18181B)' : 'var(--workspace-subtle, #71717A)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                cursor: 'pointer',
              }}
            >
              <Globe size={11} />
              <span>页面 {i + 1}</span>
              {pages.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (live) {
                      void browser.perform({ action: 'close_tab', tab: p.id });
                      return;
                    }
                    const rest = pages.filter((x) => x.id !== p.id);
                    setPages(rest);
                    if (active) {
                      setActiveId(rest[0].id);
                      setUrlDraft(rest[0].history[rest[0].idx]);
                    }
                  }}
                  style={{ color: 'var(--workspace-subtle, #9A9AA3)', display: 'inline-flex' }}
                >
                  <X size={10.5} />
                </button>
              )}
            </div>
          );
        })}
        <button
          type="button"
          title="新建浏览器标签页"
          onClick={() => {
            if (live) {
              void browser.perform({ action: 'new_tab', url: 'about:blank' });
              return;
            }
            const id = `bp-${Date.now()}`;
            const url = 'https://github.com/pythc/agent-hub';
            setPages((prev) => [...prev, { id, history: [url], idx: 0 }]);
            setActiveId(id);
            setUrlDraft(url);
          }}
          style={{
            width: 24,
            height: 24,
            borderRadius: 999,
            background: 'var(--workspace-control-hover, #F4F4F6)',
            color: 'var(--workspace-subtle, #52525B)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Plus size={12.5} />
        </button>
      </div>

      {/* Navigation + URL bar + Take Control */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          navigate(urlDraft);
        }}
        style={{ display: 'flex', alignItems: 'center', gap: 5 }}
      >
        <button
          type="button"
          disabled={live ? !browser.session : cur.idx === 0}
          onClick={() => goStep(-1)}
          style={{
            width: 26,
            height: 26,
            borderRadius: 999,
            background: 'var(--workspace-control-hover, #F4F4F6)',
            color: (live ? !browser.session : cur.idx === 0) ? 'var(--workspace-border-strong, #C4C4CC)' : 'var(--workspace-control-ink, #3F3F46)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <ArrowLeft size={13} />
        </button>
        <button
          type="button"
          disabled={live ? !browser.session : cur.idx >= cur.history.length - 1}
          onClick={() => goStep(1)}
          style={{
            width: 26,
            height: 26,
            borderRadius: 999,
            background: 'var(--workspace-control-hover, #F4F4F6)',
            color: (live ? !browser.session : cur.idx >= cur.history.length - 1) ? 'var(--workspace-border-strong, #C4C4CC)' : 'var(--workspace-control-ink, #3F3F46)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <ArrowRight size={13} />
        </button>
        <button
          type="button"
          onClick={reload}
          style={{
            width: 26,
            height: 26,
            borderRadius: 999,
            background: 'var(--workspace-control-hover, #F4F4F6)',
            color: 'var(--workspace-control-ink, #3F3F46)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <RotateCw size={12.5} />
        </button>
        <input
          value={urlDraft}
          onChange={(e) => setUrlDraft(e.target.value)}
          style={{
            flex: 1,
            height: 28,
            padding: '0 11px',
            borderRadius: 999,
            background: 'var(--workspace-control, #F6F6F8)',
            border: '1px solid var(--workspace-border, #ECECF0)',
            fontSize: 11.8,
            color: 'var(--workspace-control-ink, #18181B)',
          }}
        />
        <button
          type="button"
          onClick={() => live ? void browser.toggleControl() : setUserControl(value => !value)}
          style={{
            height: 28,
            padding: '0 10px',
            borderRadius: 999,
            background: userControl ? 'var(--roppo-active, #18181B)' : 'var(--workspace-control-hover, #F4F4F6)',
            color: userControl ? 'var(--roppo-on-active, #FFFFFF)' : 'var(--workspace-control-ink, #3F3F46)',
            fontSize: 11.2,
            fontWeight: 500,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            flexShrink: 0,
          }}
        >
          {userControl ? <Play size={11} /> : <Hand size={11.5} />}
          {userControl ? '交回助理' : '接管'}
        </button>
      </form>

      {/* Viewport */}
      <div
        style={{
          flex: 1,
          borderRadius: 16,
          border: '1px solid var(--workspace-border, #EFEFF2)',
          background: 'var(--workspace-control, #FFFFFF)',
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 11,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 11, color: 'var(--workspace-subtle, #8E8E95)' }}>
            {live ? userControl ? '手动接管中' : browser.connected ? '沙箱浏览器已连接' : '尚未连接'
              : userControl ? '手动接管中 · 可直接点击页面链接' : '沙箱浏览器已连接'}
          </span>
          <button
            type="button"
            disabled={!currentUrl}
            onClick={() =>
              onInsertReference(`[${pageData.title}](${currentUrl}) `)
            }
            style={{
              height: 24,
              padding: '0 10px',
              borderRadius: 999,
              background: 'var(--roppo-active, #18181B)',
              color: 'var(--roppo-on-active, #FFFFFF)',
              fontSize: 11,
            }}
          >
            引用页面
          </button>
        </div>

        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: 'var(--workspace-control-ink, #18181B)' }}>
          {pageData.title}
        </h3>
        {live && browser.session && (
          <img
            ref={browser.image}
            alt={pageData.title}
            tabIndex={userControl ? 0 : -1}
            style={{ width: '100%', minHeight: 0, objectFit: 'contain' }}
            onClick={event => {
              const frame = browser.frame.current;
              const bounds = event.currentTarget.getBoundingClientRect();
              if (!userControl || !frame || !bounds.width || !bounds.height) return;
              void browser.input({ type: 'click', x: (event.clientX - bounds.left) * frame.width / bounds.width,
                y: (event.clientY - bounds.top) * frame.height / bounds.height });
              event.currentTarget.focus();
            }}
            onWheel={event => {
              const frame = browser.frame.current;
              const bounds = event.currentTarget.getBoundingClientRect();
              if (!userControl || !frame || !bounds.width || !bounds.height) return;
              const cap = (amount: number) => Math.max(-3000, Math.min(3000, amount));
              void browser.input({ type: 'wheel', x: (event.clientX - bounds.left) * frame.width / bounds.width,
                y: (event.clientY - bounds.top) * frame.height / bounds.height, deltaX: cap(event.deltaX), deltaY: cap(event.deltaY) });
            }}
            onKeyDown={event => {
              if (!userControl || event.key === 'Tab' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              const modifiers = Number(event.altKey) + 2 * Number(event.ctrlKey) + 4 * Number(event.metaKey) + 8 * Number(event.shiftKey);
              void browser.input(event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey
                ? { type: 'text', text: event.key } : { type: 'key', key: event.key, code: event.code, modifiers });
            }}
            onPaste={event => {
              const text = event.clipboardData.getData('text');
              if (userControl && text) {
                event.preventDefault();
                void browser.input({ type: 'text', text: text.slice(0, 4000) });
              }
            }}
          />
        )}
        {pageData.summary && <p style={{ margin: 0, fontSize: 12.6, color: 'var(--workspace-subtle, #52525B)', lineHeight: 1.6 }}>
          {pageData.summary}
        </p>}
        <ul
          style={{
            margin: 0,
            paddingLeft: 18,
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            fontSize: 12.2,
            color: 'var(--workspace-control-ink, #3F3F46)',
            lineHeight: 1.55,
          }}
        >
          {pageData.bullets.map((b, i) => (
            <li key={i}>{b}</li>
          ))}
        </ul>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
          {pageData.links.map((lk) => (
            <button
              key={lk.url}
              type="button"
              onClick={() => navigate(lk.url)}
              style={{
                padding: '5px 11px',
                borderRadius: 999,
                border: '1px solid var(--workspace-border, #E4E4EA)',
                background: 'var(--workspace-control-hover, #FAFAFB)',
                fontSize: 11.6,
                color: 'var(--workspace-control-ink, #18181B)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <span>{lk.label}</span>
              <ArrowUpRight size={12} />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 5. CHECKPOINTS (AgentCheckpoints.tsx — Real SVG Branch Rail + Fork Links)
// ============================================================================
export const RoppoCheckpointsView: React.FC<{
  checkpoints: CheckpointRecord[];
  onForkFromCheckpoint: (cp: CheckpointRecord) => void;
  onSelectAssistant?: (id: string) => void;
}> = ({ checkpoints, onForkFromCheckpoint, onSelectAssistant }) => {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const activeCp =
    checkpoints.find((c) => c.id === selectedId) ??
    checkpoints[checkpoints.length - 1] ??
    null;

  if (checkpoints.length === 0) {
    return (
      <div
        style={{
          padding: '32px 16px',
          borderRadius: 15,
          border: '1px solid var(--workspace-border, #EFEFF2)',
          textAlign: 'center',
          fontSize: 12.4,
          color: 'var(--workspace-subtle, #8E8E95)',
        }}
      >
        发送消息后即可查看检查点，并支持从任意节点分叉出新助理。
      </div>
    );
  }

  // Build flat rail rows: main checkpoints + any forked branch children
  type RailNode = {
    id: string;
    lane: number;
    parentIdx?: number;
    cp?: CheckpointRecord;
    branch?: { title: string; threadId: string; at: number };
  };
  const nodes: RailNode[] = [];
  let previousCheckpoint: number | undefined;
  for (const cp of checkpoints) {
    const parentIdx = nodes.length;
    nodes.push({ id: cp.id, lane: 0, parentIdx: previousCheckpoint, cp });
    previousCheckpoint = parentIdx;
    const branches = cp.branches ?? (cp.branchTitle && cp.branchThreadId
      ? [{ threadId: cp.branchThreadId, title: cp.branchTitle, at: cp.at }] : []);
    for (const branch of branches) {
      nodes.push({ id: 'br-' + branch.threadId, lane: 1, parentIdx, branch });
    }
  }

  const rowH = 40;
  const maxLane = Math.max(...nodes.map((n) => n.lane), 0);
  const svgW = 20 + maxLane * 11;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
      <div
        style={{
          border: '1px solid var(--workspace-border, #EFEFF2)',
          borderRadius: 15,
          background: 'var(--workspace-control, #FFFFFF)',
          padding: '6px 8px',
          display: 'flex',
        }}
      >
        {/* Authentic SVG Bezier Branch Rail */}
        <svg
          width={svgW}
          height={nodes.length * rowH}
          style={{ flexShrink: 0 }}
          aria-hidden="true"
        >
          {nodes.map((node, i) => {
            const x = 9 + node.lane * 11;
            const y = i * rowH + rowH / 2;
            const parent =
              node.parentIdx !== undefined ? nodes[node.parentIdx] : undefined;
            const px = parent ? 9 + parent.lane * 11 : x;
            const py =
              node.parentIdx !== undefined
                ? node.parentIdx * rowH + rowH / 2
                : y;
            const d =
              parent === undefined
                ? null
                : x === px
                  ? `M ${px} ${py} V ${y}`
                  : `M ${px} ${py} C ${px} ${py + 12}, ${x} ${py + 10}, ${x} ${py + 20} V ${y}`;
            return (
              <g key={node.id}>
                {d && (
                  <path
                    d={d}
                    fill="none"
                    stroke={node.lane === 0 ? 'var(--workspace-control-ink, #18181B)' : 'var(--workspace-subtle, #A1A1AA)'}
                    strokeWidth={node.lane === 0 ? 1.6 : 1.3}
                    strokeDasharray={node.lane > 0 ? '3 2' : undefined}
                  />
                )}
                <circle
                  cx={x}
                  cy={y}
                  r={i === nodes.length - 1 && node.lane === 0 ? 4.2 : 3.2}
                  fill={
                    node.lane === 0
                      ? i === nodes.length - 1
                        ? 'var(--workspace-control-ink, #18181B)'
                        : 'var(--workspace-subtle, #52525B)'
                      : 'var(--workspace-control, #FFFFFF)'
                  }
                  stroke="var(--workspace-control-ink, #18181B)"
                  strokeWidth={node.lane > 0 ? 1.5 : 0}
                />
              </g>
            );
          })}
        </svg>

        <div style={{ flex: 1, minWidth: 0 }}>
          {nodes.map((node) => {
            if (node.branch) {
              return (
                <button
                  key={node.id}
                  type="button"
                  onClick={() => onSelectAssistant?.(node.branch!.threadId)}
                  style={{
                    width: '100%',
                    height: rowH,
                    padding: '0 8px',
                    borderRadius: 10,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 7,
                    color: 'var(--workspace-subtle, #52525B)',
                    fontSize: 12,
                  }}
                >
                  <GitFork size={12.5} />
                  <span
                    style={{
                      flex: 1,
                      textAlign: 'left',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {node.branch.title}
                  </span>
                  <ArrowUpRight size={12} />
                </button>
              );
            }
            const cp = node.cp!;
            const isSel = activeCp?.id === cp.id;
            return (
              <button
                key={cp.id}
                type="button"
                onClick={() => setSelectedId(cp.id)}
                style={{
                  width: '100%',
                  height: rowH,
                  padding: '0 9px',
                  borderRadius: 10,
                  background: isSel ? 'var(--workspace-control-hover, #F3F3F6)' : 'transparent',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  textAlign: 'left',
                }}
              >
                <span style={{ color: 'var(--workspace-subtle, #71717A)', flexShrink: 0 }}>
                  {cp.kind === 'edit' ? (
                    <FileCode2 size={13} />
                  ) : cp.kind === 'tool' ? (
                    <Terminal size={13} />
                  ) : (
                    <MessageSquare size={13} />
                  )}
                </span>
                <span
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: 12.2,
                    fontWeight: isSel ? 600 : 450,
                    color: 'var(--workspace-control-ink, #18181B)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {cp.label}
                </span>
                <span style={{ fontSize: 10.5, color: 'var(--workspace-subtle, #9A9AA3)', flexShrink: 0 }}>
                  {new Date(cp.at).toLocaleTimeString('zh-CN', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {activeCp && (
        <div
          style={{
            border: '1px solid var(--workspace-border, #EFEFF2)',
            borderRadius: 15,
            background: 'var(--workspace-control, #FFFFFF)',
            padding: 13,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 12.8, color: 'var(--workspace-control-ink, #18181B)' }}>
              {activeCp.speaker ||
                (activeCp.kind === 'edit'
                  ? '文件改动'
                  : activeCp.kind === 'tool'
                    ? '工具调用'
                    : '检查点详情')}
            </strong>
            <span style={{ fontSize: 11, color: 'var(--workspace-subtle, #9A9AA3)' }}>
              {new Date(activeCp.at).toLocaleTimeString('zh-CN', {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          </div>
          <p style={{ margin: 0, fontSize: 12.2, color: 'var(--workspace-subtle, #52525B)', lineHeight: 1.55 }}>
            {activeCp.text}
          </p>
          {activeCp.files && activeCp.files.length > 0 && (
            <div style={{ fontSize: 11.2, color: 'var(--workspace-subtle, #71717A)', fontFamily: 'SF Mono, ui-monospace, monospace' }}>
              {activeCp.files.join(' · ')}
            </div>
          )}
          <motion.button
            type="button"
            whileTap={{ scale: 0.97 }}
            onClick={() => onForkFromCheckpoint(activeCp)}
            style={{
              height: 32,
              borderRadius: 999,
              background: 'var(--roppo-active, #18181B)',
              color: 'var(--roppo-on-active, #FFFFFF)',
              fontSize: 12,
              fontWeight: 500,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
            }}
          >
            <RotateCcw size={12.5} />
            从这里继续
          </motion.button>
        </div>
      )}
    </div>
  );
};

// ============================================================================
// 6. CONTEXT USAGE (ContextUsageInspector.tsx — Full Composition + Host Budget)
// ============================================================================
export const RoppoContextUsageView: React.FC<{
  usage: ContextUsageSnapshot;
  onCompactContext: () => void;
}> = ({ usage, onCompactContext }) => {
  const live = useWorkspaceData();
  const [selectedActorId, setSelectedActorId] = useState('');
  const [actorMenuOpen, setActorMenuOpen] = useState(false);
  const [hoveredPart, setHoveredPart] = useState<string | null>(null);
  const actorMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!actorMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        e.target instanceof Node &&
        actorMenuRef.current &&
        !actorMenuRef.current.contains(e.target)
      ) {
        setActorMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActorMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [actorMenuOpen]);

  const actors = useMemo(
    () => [
      { id: '', name: live ? agentDisplayName : '主会话 · Roppo', role: '主智能体' },
      ...(usage.teamActors ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        role: a.role,
      })),
    ],
    [usage.teamActors, !!live]
  );
  const activeActor = actors.find((a) => a.id === selectedActorId) ?? actors[0];
  const subActor = usage.teamActors?.find((a) => a.id === selectedActorId);

  const displayUsed = subActor ? subActor.inputTokens : usage.inputTokens;
  const displayCached = subActor
    ? subActor.cachedInputTokens
    : usage.cachedInputTokens;
  const displayCap = subActor ? subActor.capacity : usage.capacity;
  const usedFraction =
    displayUsed != null && displayCap > 0
      ? Math.min(1, displayUsed / displayCap)
      : 0;
  const cacheRate =
    displayCached != null && displayUsed && displayUsed > 0
      ? ((displayCached / displayUsed) * 100).toFixed(1)
      : null;

  const usageParts = useMemo(() => {
    const free = displayUsed != null && displayCap > 0
      ? [{ id: 'free', label: '剩余窗口', value: Math.max(0, displayCap - displayUsed), color: 'var(--workspace-border, #E6E6EB)' }]
      : [];
    const comp = usage.composition;
    if (!comp || subActor) {
      return displayUsed == null ? [] : [
        { id: 'input', label: '模型上报输入', value: displayUsed, color: 'var(--workspace-control-ink, #18181B)' },
        ...free,
      ];
    }
    return [
      { id: 'system', label: '系统提示词', value: comp.system, color: 'var(--workspace-control-ink, #18181B)' },
      { id: 'tools', label: '工具与 MCP', value: comp.tools, color: 'var(--workspace-control-ink, #3F3F46)' },
      { id: 'memory', label: '记忆', value: comp.memory, color: 'var(--workspace-subtle, #71717A)' },
      { id: 'conversation', label: '对话历史', value: comp.conversation, color: 'var(--workspace-subtle, #52525B)' },
      { id: 'attachments', label: '附件引用', value: comp.attachments, color: 'var(--workspace-subtle, #A1A1AA)' },
      { id: 'tool-output', label: '工具输出', value: comp.toolOutput, color: 'var(--workspace-subtle, #8E8E98)' },
      { id: 'reasoning', label: '推理', value: comp.reasoning, color: 'var(--workspace-subtle, #63636D)' },
      ...free,
    ].filter(item => item.value > 0 || item.id === 'free');
  }, [usage.composition, subActor, displayUsed, displayCap]);

  const budget = usage.budget;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div
        style={{
          border: '1px solid var(--workspace-border, #EFEFF2)',
          borderRadius: 16,
          padding: 14,
          background: 'var(--workspace-control, #FFFFFF)',
          display: 'flex',
          flexDirection: 'column',
          gap: 11,
        }}
      >
        <div
          ref={actorMenuRef}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            position: 'relative',
          }}
        >
          <span style={{ fontSize: 12.2, fontWeight: 600, color: 'var(--workspace-control-ink, #18181B)', fontFamily: 'SF Mono, ui-monospace, monospace' }}>
            {subActor ? subActor.model : usage.model}
          </span>
          <button
            type="button"
            onClick={() => setActorMenuOpen((v) => !v)}
            style={{
              fontSize: 11.4,
              color: 'var(--workspace-control-ink, #3F3F46)',
              background: 'var(--workspace-control-hover, #F4F4F6)',
              padding: '3px 10px',
              borderRadius: 999,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <span>{activeActor.name}</span>
            <ChevronDown size={11.5} />
          </button>
          {actorMenuOpen && (
            <div
              style={{
                position: 'absolute',
                right: 0,
                top: 29,
                width: 175,
                background: 'var(--workspace-control, #FFFFFF)',
                border: '1px solid var(--workspace-border, #E6E6EC)',
                borderRadius: 12,
                padding: 4,
                boxShadow: 'var(--shadow-popover)',
                zIndex: 30,
              }}
            >
              {actors.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => {
                    setSelectedActorId(a.id);
                    setActorMenuOpen(false);
                  }}
                  style={{
                    width: '100%',
                    padding: '6px 9px',
                    borderRadius: 8,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: 11.8,
                    background: a.id === activeActor.id ? 'var(--workspace-control-hover, #F3F3F6)' : 'transparent',
                    color: 'var(--workspace-control-ink, #18181B)',
                  }}
                >
                  <span>{a.name}</span>
                  {a.id === activeActor.id ? (
                    <Check size={12} />
                  ) : (
                    <span style={{ fontSize: 10.5, color: 'var(--workspace-subtle, #9A9AA3)' }}>{a.role}</span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
          <strong style={{ fontSize: 14, color: 'var(--workspace-control-ink, #18181B)', fontVariantNumeric: 'tabular-nums' }}>
            {displayUsed != null ? displayUsed.toLocaleString('zh-CN') : '—'}{' '}
            <span style={{ fontWeight: 400, color: 'var(--workspace-subtle, #8E8E95)', fontSize: 12.2 }}>
              {displayCap > 0 ? '/ ' + displayCap.toLocaleString('zh-CN') + ' tokens' : displayUsed != null ? 'tokens · 窗口上限未知' : '窗口上限未知'}
            </span>
          </strong>
          {cacheRate && (
            <span style={{ fontSize: 10.8, padding: '2px 8px', borderRadius: 999, background: 'var(--workspace-control-hover, #F3F4F6)', color: 'var(--workspace-control-ink, #3F3F46)', fontWeight: 500 }}>
              Cache 命中 {cacheRate}%
            </span>
          )}
        </div>

        {!subActor && usage.capacitySource && (
          <span style={{ fontSize: 11.5, color: 'var(--workspace-subtle, #8E8E95)' }}>
            {contextWindowLabel(usage.capacitySource)}
          </span>
        )}
        {displayUsed != null && displayCap > 0 && <div>
          <div style={{ height: 9, borderRadius: 999, background: 'var(--workspace-control-hover, #EFEFF3)', overflow: 'hidden', display: 'flex' }}>
            <div style={{ width: `${usedFraction * 100}%`, height: '100%', display: 'flex', transition: 'width 400ms ease' }}>
              {usageParts
                .filter((p) => p.id !== 'free' && p.value > 0)
                .map((part) => (
                  <span
                    key={part.id}
                    style={{
                      flexGrow: part.value,
                      background: part.color,
                      opacity: hoveredPart && hoveredPart !== part.id ? 0.22 : 1,
                      transition: 'opacity 140ms ease',
                    }}
                  />
                ))}
            </div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 10, color: 'var(--workspace-subtle, #A1A1AA)' }}>
            {[0, 25, 50, 75, 100].map((t) => (
              <span key={t}>{t}%</span>
            ))}
          </div>
        </div>}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 164px), 1fr))', gap: 6 }}>
          {usageParts.map((p) => (
            <button
              key={p.id}
              type="button"
              onMouseEnter={() => setHoveredPart(p.id)}
              onMouseLeave={() => setHoveredPart(null)}
              style={{
                padding: '7px 9px',
                borderRadius: 11,
                border: hoveredPart === p.id ? '1px solid var(--workspace-border-strong, #C8C8D2)' : '1px solid var(--workspace-control-hover, #F1F1F5)',
                background: hoveredPart === p.id ? 'var(--workspace-control, #F7F7F9)' : 'var(--workspace-control, #FFFFFF)',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 4,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.2, color: 'var(--workspace-subtle, #52525B)' }}>
                <span style={{ width: 6.5, height: 6.5, borderRadius: 999, background: p.color }} />
                {p.label}
              </span>
              <span style={{ fontSize: 11.2, fontWeight: 600, color: 'var(--workspace-control-ink, #18181B)', fontVariantNumeric: 'tabular-nums' }}>
                {p.value.toLocaleString('zh-CN')} {p.id === 'free' || p.id === 'input' ? 'tokens' : 'B'}
              </span>
            </button>
          ))}
        </div>

        {/* Host context budget section from ContextUsageInspector.tsx */}
        {!subActor && budget && (
          <div style={{ paddingTop: 10, borderTop: '1px solid var(--workspace-control-hover, #F2F2F5)', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--workspace-subtle, #6E6E77)' }}>
              <span>宿主上下文预算</span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                {(budget.bytes + budget.reservedBytes).toLocaleString('zh-CN')} /{' '}
                {budget.maxBytes.toLocaleString('zh-CN')} 字节
              </span>
            </div>
            <div style={{ height: 6, borderRadius: 999, background: 'var(--workspace-control-hover, #EFEFF3)', overflow: 'hidden', display: 'flex' }}>
              <span style={{ width: `${(budget.bytes / budget.maxBytes) * 100}%`, background: 'var(--workspace-control-ink, #27272A)' }} />
              <span style={{ width: `${(budget.reservedBytes / budget.maxBytes) * 100}%`, background: 'var(--workspace-subtle, #9A9AA4)' }} />
            </div>
          </div>
        )}

        <motion.button
          type="button"
          whileTap={{ scale: 0.97 }}
          onClick={onCompactContext}
          disabled={live ? !live.selected : !displayUsed || displayUsed < 12000}
          style={{
            height: 32,
            borderRadius: 999,
            background: 'var(--roppo-active, #18181B)',
            color: 'var(--roppo-on-active, #FFFFFF)',
            fontSize: 12,
            fontWeight: 500,
            opacity: (live ? !live.selected : !displayUsed || displayUsed < 12000) ? 0.35 : 1,
          }}
        >
          {live ? '刷新上下文用量' : '压缩对话历史（释放 ~35% Token）'}
        </motion.button>
      </div>
    </div>
  );
};

// ============================================================================
// 7. COMMIT TRAIL (commit-trail-panel.tsx — Repo/Branch + SVG Commit Graph)
// ============================================================================
export const RoppoCommitTrailView: React.FC = () => {
  const live = useWorkspaceData();
  const history = useCommitTrail(live?.selected);
  const [selectedRepo, setSelectedRepo] = useState('roppo');
  const [selectedBranch, setSelectedBranch] = useState(
    'roppo/harness-tools-dev'
  );
  const [expandedHash, setExpandedHash] = useState<string | null>('a4f92c1');
  const [copiedHash, setCopiedHash] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const repositories = live ? history.trail?.repositories ?? [] : Object.keys(REPO_COMMITS).map(id => ({ id, label: id }));
  const repoBranches = live ? history.trail?.branches ?? [] : Object.keys(REPO_COMMITS[selectedRepo] ?? {});
  const commits: Array<CommitRecord & { body?: string; commits?: HistoryEntry[] }> = live ? (history.trail?.commits ?? []).map(item => ({
    hash: item.id, title: item.message, author: item.author.name, at: item.at, body: item.body,
    files: [], commits: item.commits,
  })) : REPO_COMMITS[selectedRepo]?.[selectedBranch] ?? REPO_COMMITS[selectedRepo]?.[repoBranches[0]] ?? [];
  const isRefreshing = live ? history.loading : refreshing;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <select
          value={live ? history.trail?.repository ?? '' : selectedRepo}
          onChange={(e) => {
            const next = e.target.value;
            if (live) { history.selectRepository(next); return; }
            setSelectedRepo(next);
            const b = Object.keys(REPO_COMMITS[next] ?? {})[0];
            if (b) setSelectedBranch(b);
          }}
          style={{
            flex: 1,
            height: 30,
            padding: '0 10px',
            borderRadius: 999,
            border: '1px solid var(--workspace-border, #EAEAEF)',
            fontSize: 12,
            color: 'var(--workspace-control-ink, #18181B)',
            background: 'var(--workspace-control, #F7F7F9)',
          }}
        >
          {repositories.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </select>

        <select
          value={live ? history.trail?.branch ?? '' : selectedBranch}
          onChange={e => live ? history.selectBranch(e.target.value) : setSelectedBranch(e.target.value)}
          style={{
            flex: 1,
            height: 30,
            padding: '0 10px',
            borderRadius: 999,
            border: '1px solid var(--workspace-border, #EAEAEF)',
            fontSize: 12,
            color: 'var(--workspace-control-ink, #18181B)',
            background: 'var(--workspace-control, #F7F7F9)',
          }}
        >
          {repoBranches.map((br) => (
            <option key={br} value={br}>
              {br}
            </option>
          ))}
        </select>

        <button
          type="button"
          title="刷新提交记录"
          onClick={() => {
            if (live) history.refresh();
            else {
              setRefreshing(true);
              window.setTimeout(() => setRefreshing(false), 450);
            }
          }}
          style={{
            width: 30,
            height: 30,
            borderRadius: 999,
            border: '1px solid var(--workspace-border, #EAEAEF)',
            background: 'var(--workspace-control, #FFFFFF)',
            color: 'var(--workspace-subtle, #52525B)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <RefreshCw size={13} className={isRefreshing ? 'animate-spin' : undefined} />
        </button>
      </div>

      {/* Commit Timeline */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {live && !commits.length && !isRefreshing && <span style={{ fontSize: 11.5, color: 'var(--workspace-subtle, #71717A)' }}>
          {history.problem || '暂无提交记录'}
        </span>}
        {commits.map((c, idx) => {
          const exp = expandedHash === c.hash;
          return (
            <div key={c.hash} style={{ display: 'flex', gap: 10 }}>
              <div
                style={{
                  width: 14,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  paddingTop: 14,
                }}
              >
                <span
                  style={{
                    width: idx === 0 ? 9 : 7,
                    height: idx === 0 ? 9 : 7,
                    borderRadius: 999,
                    background: idx === 0 ? 'var(--workspace-control-ink, #18181B)' : 'var(--workspace-subtle, #A1A1AA)',
                    flexShrink: 0,
                  }}
                />
                {idx < commits.length - 1 && (
                  <span
                    style={{
                      width: 1.5,
                      flex: 1,
                      background: 'var(--workspace-border, #E5E5EB)',
                      marginTop: 4,
                    }}
                  />
                )}
              </div>

              <div
                style={{
                  flex: 1,
                  border: '1px solid var(--workspace-border, #EFEFF2)',
                  borderRadius: 14,
                  background: 'var(--workspace-control, #FFFFFF)',
                  overflow: 'hidden',
                }}
              >
                <div
                  onClick={() => setExpandedHash(exp ? null : c.hash)}
                  style={{ padding: '10px 12px', cursor: 'pointer' }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span
                        style={{
                          fontFamily: 'SF Mono, ui-monospace, monospace',
                          fontSize: 11.2,
                          fontWeight: 600,
                          color: 'var(--workspace-control-ink, #18181B)',
                        }}
                      >
                        {live ? c.hash.slice(0, 7) : c.hash}
                      </span>
                      <button
                        type="button"
                        title="复制 Hash"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigator.clipboard
                            ?.writeText(c.hash)
                            .catch(() => {});
                          setCopiedHash(c.hash);
                          window.setTimeout(() => setCopiedHash(null), 1300);
                        }}
                        style={{ color: 'var(--workspace-subtle, #8E8E95)', display: 'inline-flex' }}
                      >
                        {copiedHash === c.hash ? (
                          <Check size={11} />
                        ) : (
                          <Copy size={11} />
                        )}
                      </button>
                    </div>
                    <span style={{ fontSize: 11, color: 'var(--workspace-subtle, #8E8E95)' }}>{c.author}</span>
                  </div>
                  <div
                    style={{
                      fontSize: 12.4,
                      fontWeight: 500,
                      color: 'var(--workspace-control-ink, #18181B)',
                      marginTop: 4,
                      lineHeight: 1.45,
                    }}
                  >
                    {c.title}
                  </div>
                </div>

                {exp && (
                  <div
                    style={{
                      borderTop: '1px solid var(--workspace-control-hover, #F2F2F5)',
                      padding: '8px 12px',
                      background: 'var(--workspace-control-hover, #FAFAFC)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    {c.body && <span style={{ whiteSpace: 'pre-wrap', fontSize: 11.5 }}>{c.body}</span>}
                    {c.commits?.map(item => <span key={item.id} style={{ fontSize: 11.5 }}>{item.id.slice(0, 7)} · {item.message}</span>)}
                    {c.files.map((f) => (
                      <div
                        key={f.path}
                        style={{
                          fontSize: 11,
                          color: 'var(--workspace-subtle, #52525B)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontFamily: 'SF Mono, ui-monospace, monospace',
                        }}
                      >
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {f.path}
                        </span>
                        <span style={{ flexShrink: 0, marginLeft: 8 }}>
                          <span style={{ color: 'var(--workspace-success, #059669)' }}>+{f.added}</span>{' '}
                          <span style={{ color: 'var(--workspace-danger, #DC2626)' }}>-{f.removed}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

// ============================================================================
// 8. COLLABORATION TIMELINE (AgentBranches.tsx — branch rp-branch layout)
// ============================================================================
export { AgentBranches as RoppoCollabTimelineView } from './preserved/AgentBranches';
