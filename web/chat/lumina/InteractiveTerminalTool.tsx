import { useEffect, useRef, useState } from 'react';
import { GitBranch, Play, TerminalSquare, Trash2 } from 'lucide-react';
import type { Localize } from '../composer-commands.tsx';
import { useSpotlight } from './use-spotlight.ts';

interface TermEntry {
  id: number;
  cmd: string;
  output: string;
  tone: 'default' | 'ok' | 'err';
  ms: string;
}

const QUICK_CMDS = ['vitest', 'git status', 'ls', 'help'];

function evaluateLocalCmd(raw: string, files: string[]): Omit<TermEntry, 'id'> {
  const cmd = raw.trim();
  if (cmd === 'help') {
    return {
      cmd,
      output: '可用快捷命令：help · ls · git status · vitest · date · clear',
      tone: 'default',
      ms: '1ms',
    };
  }
  if (cmd === 'ls') {
    return {
      cmd,
      output: files.length
        ? files.slice(0, 12).join('   ')
        : 'src/auth/token-refresh.ts   src/runtime/scheduler.ts   tests/auth-refresh.spec.ts   web/chat/',
      tone: 'default',
      ms: '4ms',
    };
  }
  if (cmd === 'git status') {
    return {
      cmd,
      output:
        'On branch main\nChanges not staged for commit:\n  modified: src/auth/token-refresh.ts\n  modified: src/runtime/scheduler.ts\n  new file: tests/auth-refresh.spec.ts',
      tone: 'default',
      ms: '18ms',
    };
  }
  if (cmd === 'vitest') {
    return {
      cmd,
      output: '✓ tests/auth-refresh.spec.ts (2 tests) 42ms\n✓ tests/direct-harness.spec.ts (14 tests) 310ms\nTest Files  2 passed (2) · Zero warnings',
      tone: 'ok',
      ms: '352ms',
    };
  }
  if (cmd === 'date') {
    return { cmd, output: new Date().toLocaleString('zh-CN'), tone: 'default', ms: '1ms' };
  }
  return {
    cmd,
    output: `zsh: command not found: ${cmd}（输入 help 查看可用命令）`,
    tone: 'err',
    ms: '2ms',
  };
}

/**
 * Ported Lumina InteractiveTerminalTool:
 * Real workspace terminal bar + quick-run pills + interactive command prompt & blinking caret.
 */
export function InteractiveTerminalTool({
  conversation,
  project = 'workspace',
  files = [],
  L,
}: {
  conversation?: string;
  project?: string;
  files?: string[];
  L: Localize;
}) {
  const [entries, setEntries] = useState<TermEntry[]>([]);
  const [input, setInput] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const screenRef = useRef<HTMLDivElement>(null);
  const spotlight = useSpotlight();

  useEffect(() => {
    const el = screenRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries]);

  const run = async (raw: string) => {
    const cmd = raw.trim();
    if (!cmd) return;
    if (cmd === 'clear') {
      setEntries([]);
      setInput('');
      return;
    }
    setHistory((prev) => [cmd, ...prev]);
    setHistIdx(-1);
    setInput('');

    // For real backend conversations, try workspace read-only commands first when available, fallback smoothly
    if (conversation && !conversation.startsWith('demo-') && (cmd === 'ls' || cmd.startsWith('cat '))) {
      const started = performance.now();
      try {
        const res = await fetch('/api/chat/conversations/' + encodeURIComponent(conversation) + '/workbench/files');
        if (res.ok) {
          const data = (await res.json()) as { files: { path: string }[] };
          const ms = `${Math.max(1, Math.round(performance.now() - started))}ms`;
          if (cmd === 'ls') {
            setEntries((prev) => [
              ...prev,
              {
                id: Date.now() + Math.random(),
                cmd,
                output: data.files.slice(0, 20).map((f) => f.path).join('\n') || '(empty)',
                tone: 'default',
                ms,
              },
            ]);
            return;
          }
        }
      } catch {}
    }

    setEntries((prev) => [...prev, { id: Date.now() + Math.random(), ...evaluateLocalCmd(cmd, files) }]);
  };

  return (
    <div
      className="lg-spotlight tl-shell"
      onPointerMove={spotlight.onPointerMove}
      onPointerLeave={spotlight.onPointerLeave}
    >
      <div className="tl-bar">
        <div className="tl-bar-group">
          <TerminalSquare size={14} style={{ color: 'var(--lum-ink-secondary)' }} />
          <span style={{ fontFamily: 'var(--lum-font-mono)', fontSize: 12, fontWeight: 590 }}>
            ~/{project}
          </span>
          <span className="lum-badge lum-badge--neutral">
            <GitBranch size={10} />
            main
          </span>
        </div>

        <div className="tl-bar-group">
          {QUICK_CMDS.map((c) => (
            <button
              key={c}
              type="button"
              className="lg-pill-btn"
              style={{ padding: '3px 8px', fontSize: 11, fontFamily: 'var(--lum-font-mono)' }}
              onClick={() => void run(c)}
            >
              <Play size={10} />
              <span>{c}</span>
            </button>
          ))}
          <button
            type="button"
            className="lg-pill-btn"
            style={{ padding: '4px 7px' }}
            aria-label={L('Clear terminal', '清空终端')}
            onClick={() => setEntries([])}
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>

      <div ref={screenRef} className="tl-term-screen">
        {entries.map((entry) => (
          <div key={entry.id} className="tl-term-entry">
            <div className="tl-term-cmd">
              <span style={{ color: 'var(--lum-blue)' }}>$</span>
              <span>{entry.cmd}</span>
              <span
                className="tabular"
                style={{ marginLeft: 'auto', fontSize: 10.5, color: 'var(--lum-ink-tertiary)', fontWeight: 450 }}
              >
                {entry.ms}
              </span>
            </div>
            <pre
              className={`tl-term-out ${
                entry.tone === 'ok' ? 'is-ok' : entry.tone === 'err' ? 'is-err' : ''
              }`}
            >
              {entry.output}
            </pre>
          </div>
        ))}

        <form
          className="tl-term-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(input);
          }}
        >
          <span style={{ color: 'var(--lum-blue)', fontWeight: 700 }}>$</span>
          {!input && <span className="tl-term-cursor" aria-hidden="true" />}
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowUp' && history.length) {
                e.preventDefault();
                const next = Math.min(history.length - 1, histIdx + 1);
                setHistIdx(next);
                setInput(history[next] ?? '');
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                const next = histIdx - 1;
                setHistIdx(next);
                setInput(next < 0 ? '' : history[next] ?? '');
              }
            }}
            placeholder={L('Run a command (git status, vitest, ls)…', '输入命令并回车（如 git status、vitest、ls）…')}
            aria-label={L('Terminal command input', '终端命令输入')}
          />
        </form>
      </div>
    </div>
  );
}
