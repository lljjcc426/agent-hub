import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, Loader2, Search, Terminal, TriangleAlert } from 'lucide-react';
import type { ChatRunState, ChatSessions } from '../../../src/chat.ts';
import { toolLabel } from '../tool-trace.tsx';
import { useSpotlight } from './use-spotlight.ts';

type Localize = (en: string, zh: string) => string;
type ChatCall = ReturnType<ChatSessions['view']>['calls'][number];

export function ThinkingActivityCard({
  calls,
  runState,
  L,
  actor,
  live: streamLive,
}: {
  calls: ChatCall[];
  runState?: ChatRunState;
  L: Localize;
  locale: string;
  arrival?: boolean | string;
  live: boolean;
  actor: (id?: string) => string;
}) {
  const isRunning =
    streamLive &&
    (runState === 'running' ||
      runState === 'queued' ||
      calls.some((c) => c.state === 'running'));
  const [expanded, setExpanded] = useState(isRunning || calls.length <= 4);
  const [openStep, setOpenStep] = useState<string | null>(() => {
    const active = calls.findLast((c) => c.state === 'running');
    return active?.id ?? calls.at(-1)?.id ?? null;
  });
  const [now, setNow] = useState(() => Date.now());
  const spotlight = useSpotlight();

  useEffect(() => {
    if (!isRunning) return;
    const timer = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(timer);
  }, [isRunning]);

  const elapsedSec = useMemo(() => {
    if (!calls.length) return 0;
    const firstStart = Math.min(...calls.map((c) => c.startedAt || now));
    const lastEnd = isRunning
      ? now
      : Math.max(...calls.map((c) => c.endedAt ?? c.startedAt ?? firstStart));
    return Math.max(0.1, (lastEnd - firstStart) / 1000);
  }, [calls, isRunning, now]);

  const steps = useMemo(
    () =>
      calls.map((call) => {
        const label = toolLabel(call, L);
        const statusText = typeof call.status === 'string' ? call.status : (call.status as { text?: string } | undefined)?.text ?? '';
        const nameLower = (call.name || '').toLowerCase();
        const kind =
          nameLower.includes('search') || nameLower.includes('grep') || nameLower.includes('find')
            ? ('search' as const)
            : ('tool' as const);
        return {
          id: call.id,
          actor: actor(call.workerId),
          action: statusText || label || call.name,
          kind,
          state: call.state,
          detail: [call.name, label, statusText].filter(Boolean).join(' · '),
        };
      }),
    [calls, L, actor],
  );

  if (!steps.length) return null;

  return (
    <div
      className={`lg-glass lg-spotlight km-sheen-host ah-transcript-card ${isRunning ? 'ah-glass-elevated' : ''}`}
      onPointerMove={spotlight.onPointerMove}
      onPointerLeave={spotlight.onPointerLeave}
    >
      {isRunning && <span className="km-sheen-beam" aria-hidden="true" />}
      <div className="ah-card-kicker-head">
        <button
          type="button"
          style={{
            border: 0,
            background: 'transparent',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            padding: 0,
            cursor: 'pointer',
            fontWeight: 600,
            fontSize: 13,
            color: 'inherit',
            flex: 1,
            minWidth: 0,
            textAlign: 'left',
          }}
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <span className={`rv-thought-pulse ${isRunning ? 'is-running' : ''}`} aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span style={{ whiteSpace: 'nowrap' }}>
            {isRunning
              ? L('Thinking & running…', '正在思考与执行…')
              : L(`Thought process · ${steps.length} steps`, `思考与工具调用 · ${steps.length} 步`)}
          </span>
          <span
            className="tabular"
            style={{
              marginLeft: 'auto',
              color: 'var(--lum-ink-tertiary)',
              fontSize: 12,
              fontWeight: 480,
            }}
          >
            {elapsedSec < 60 ? `${elapsedSec.toFixed(1)}s` : `${Math.round(elapsedSec)}s`}
          </span>
          <ChevronDown
            size={14}
            className={`trace-chevron ${expanded ? 'is-open' : ''}`}
            style={{ color: 'var(--lum-ink-tertiary)', flexShrink: 0 }}
          />
        </button>
      </div>

      <div className="ah-fold" data-open={expanded}>
        <div>
          <div className="ah-rv-steps">
            {steps.map((step) => {
              const isWorking = step.state === 'running';
              const isFailed = step.state === 'failed';
              const isOpen = openStep === step.id;
              return (
                <div key={step.id} className="ah-rv-step">
                  <span
                    className={`ah-rv-mark ${
                      isWorking ? 'is-running' : isFailed ? 'is-failed' : 'is-done'
                    }`}
                  >
                    {isWorking ? (
                      <Loader2 size={12} className="spin-icon" />
                    ) : isFailed ? (
                      <TriangleAlert size={11} />
                    ) : step.kind === 'search' ? (
                      <Search size={11} />
                    ) : (
                      <Check size={12} />
                    )}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <button
                      type="button"
                      style={{
                        border: 0,
                        background: 'transparent',
                        width: '100%',
                        padding: '2px 0 4px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        cursor: 'pointer',
                        textAlign: 'left',
                        fontSize: 12.5,
                        color: 'var(--lum-ink)',
                      }}
                      onClick={() => setOpenStep(isOpen ? null : step.id)}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        <strong style={{ fontWeight: 580 }}>{step.actor}</strong>：{step.action}
                      </span>
                      <Terminal size={12} style={{ color: 'var(--lum-ink-tertiary)', flexShrink: 0 }} />
                    </button>
                    <div className="ah-fold" data-open={isOpen}>
                      <div>
                        <pre className="trace-code-block" style={{ marginBottom: 4 }}>
                          {step.detail}
                        </pre>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
