import {useEffect, useState, type ButtonHTMLAttributes, type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {Braces, Check, ChevronRight, Copy, Loader2, Search, X} from 'lucide-react'
import {useSpotlight} from './use-spotlight.ts'

export type LuminaTone = 'primary' | 'secondary' | 'quiet' | 'danger'
export type SemanticTone = 'info' | 'success' | 'warning' | 'danger'

/* ============================================================================
 * 1. GlassButton & GlassIconButton (from lumina-agent-ui ButtonsPrimitives)
 * ========================================================================== */

export interface GlassButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: LuminaTone
  size?: 'sm' | 'md' | 'lg'
  busy?: boolean
  icon?: ReactNode
}

export function GlassButton({
  tone = 'secondary',
  size = 'md',
  busy = false,
  disabled,
  icon,
  className = '',
  children,
  ...props
}: GlassButtonProps) {
  return (
    <button
      type="button"
      {...props}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={`ui-btn ui-btn--${tone} ui-btn--${size} ${className}`.trim()}
    >
      {busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : icon}
      {children}
    </button>
  )
}

export function GlassIconButton({
  label,
  tone = 'secondary',
  size = 'md',
  busy = false,
  disabled,
  className = '',
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string
  tone?: LuminaTone
  size?: 'sm' | 'md'
  busy?: boolean
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-busy={busy || undefined}
      disabled={disabled || busy}
      {...props}
      className={`ui-btn ui-btn--${tone} ui-icon-btn ${size === 'sm' ? 'ui-icon-btn--sm' : ''} ${className}`.trim()}
    >
      {busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : children}
    </button>
  )
}

/* ============================================================================
 * 2. GlassTooltip (from lumina-agent-ui MenuTooltipPrimitives)
 * ========================================================================== */

export function GlassTooltip({
  text,
  pos = 'bottom',
  children,
}: {
  text: string
  pos?: 'top' | 'bottom'
  children: ReactNode
}) {
  return (
    <span className="ui-tooltip-wrap" data-pos={pos}>
      {children}
      <span className="ui-tooltip-bubble" role="tooltip">
        {text}
      </span>
    </span>
  )
}

/* ============================================================================
 * 3. GlassModal (Centered frosted dialog from lumina-agent-ui OverlaysPrimitives)
 * ========================================================================== */

export function GlassModal({
  open,
  onClose,
  title,
  closeLabel = 'Close',
  role = 'dialog',
  width = 'md',
  children,
}: {
  open: boolean
  onClose: () => void
  title: ReactNode
  closeLabel?: string
  role?: 'dialog' | 'alertdialog'
  width?: 'sm' | 'md' | 'lg'
  children: ReactNode
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open || typeof document === 'undefined') return null

  return createPortal(
    <div className="ui-backdrop" onClick={onClose}>
      <div
        className={`lg-glass ui-modal ui-modal--${width}`}
        role={role}
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : closeLabel}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ui-modal-head">
          <strong className="ui-modal-title">{title}</strong>
          <GlassIconButton label={closeLabel} tone="quiet" size="sm" onClick={onClose}>
            <X size={16} />
          </GlassIconButton>
        </div>
        <div className="ui-modal-body">{children}</div>
      </div>
    </div>,
    document.body,
  )
}

/* ============================================================================
 * 4. CircularProgress & LinearProgressBar (from lumina-agent-ui FeedbackPrimitives)
 * ========================================================================== */

function toneStrokeColor(tone: SemanticTone): string {
  switch (tone) {
    case 'success':
      return 'var(--lum-emerald)'
    case 'warning':
      return 'var(--lum-amber)'
    case 'danger':
      return 'var(--lum-rose)'
    default:
      return 'var(--lum-blue)'
  }
}

export function CircularProgress({
  value,
  tone = 'info',
  size = 44,
}: {
  value: number
  tone?: SemanticTone
  size?: number
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)))
  const r = size / 2 - 5
  const c = 2 * Math.PI * r
  const offset = c * (1 - clamped / 100)
  const center = size / 2

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{flexShrink: 0}}>
      <circle cx={center} cy={center} r={r} fill="none" stroke="var(--lum-surface-inset-hover)" strokeWidth="4" />
      <circle
        cx={center}
        cy={center}
        r={r}
        fill="none"
        stroke={toneStrokeColor(tone)}
        strokeWidth="4"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={offset}
        transform={`rotate(-90 ${center} ${center})`}
        style={{transition: 'stroke-dashoffset 0.35s var(--lum-spring), stroke 0.2s ease'}}
      />
      <text
        x={center}
        y={center + 3.5}
        textAnchor="middle"
        fontSize="10.5"
        fontWeight="650"
        fill="var(--lum-ink)"
        className="tabular"
      >
        {clamped}%
      </text>
    </svg>
  )
}

export function LinearProgressBar({
  value,
  tone = 'info',
  shimmer = false,
}: {
  value: number
  tone?: SemanticTone
  shimmer?: boolean
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)))
  return (
    <div
      className="island-progress-track"
      role="progressbar"
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className={`island-progress-fill is-${tone} ${shimmer ? 'is-shimmer' : ''}`.trim()}
        style={{width: `${clamped}%`}}
      />
    </div>
  )
}

/* ============================================================================
 * 5. JsonTreeInspector (from lumina-agent-ui tools/JsonInspectorTool)
 * ========================================================================== */

function collectExpandablePaths(obj: unknown, maxDepth: number, path = '$', depth = 0): string[] {
  if (depth >= maxDepth || obj === null || typeof obj !== 'object') return []
  const res = [path]
  if (Array.isArray(obj)) {
    obj.slice(0, 10).forEach((v, i) => res.push(...collectExpandablePaths(v, maxDepth, `${path}[${i}]`, depth + 1)))
  } else {
    Object.entries(obj).slice(0, 16).forEach(([k, v]) => res.push(...collectExpandablePaths(v, maxDepth, `${path}.${k}`, depth + 1)))
  }
  return res
}

export function JsonTreeInspector({
  value,
  title = 'JSON',
  defaultExpandDepth = 2,
  searchable = false,
}: {
  value: unknown
  title?: string
  defaultExpandDepth?: number
  searchable?: boolean
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(collectExpandablePaths(value, defaultExpandDepth)))
  const [selectedPath, setSelectedPath] = useState('$')
  const [query, setQuery] = useState('')
  const [copied, setCopied] = useState(false)
  const spotlight = useSpotlight()

  const toggle = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const renderNode = (keyLabel: string | null, nodeVal: unknown, path: string, depth: number): ReactNode => {
    const isObj = nodeVal !== null && typeof nodeVal === 'object'
    const q = query.trim().toLowerCase()
    const matchesSelf =
      !q ||
      (keyLabel?.toLowerCase().includes(q) ?? false) ||
      (!isObj && String(nodeVal).toLowerCase().includes(q))

    if (!isObj) {
      if (!matchesSelf) return null
      const valNode =
        typeof nodeVal === 'string' ? (
          <span className="tl-json-str">"{nodeVal}"</span>
        ) : typeof nodeVal === 'number' ? (
          <span className="tl-json-num tabular">{nodeVal}</span>
        ) : typeof nodeVal === 'boolean' ? (
          <span className="tl-json-bool">{String(nodeVal)}</span>
        ) : (
          <span className="tl-json-null">{nodeVal === undefined ? 'undefined' : 'null'}</span>
        )

      return (
        <div
          key={path}
          className={`tl-json-row ${selectedPath === path ? 'is-selected' : ''}`}
          style={{paddingLeft: 8 + depth * 14}}
          onClick={() => setSelectedPath(path)}
        >
          <span style={{width: 12}} />
          {keyLabel !== null && (
            <>
              <span className="tl-json-key">"{keyLabel}"</span>
              <span className="tl-json-colon">:</span>
            </>
          )}
          {valNode}
        </div>
      )
    }

    const entries = Array.isArray(nodeVal)
      ? nodeVal.map((v, i) => [String(i), v, `${path}[${i}]`] as const)
      : Object.entries(nodeVal).map(([k, v]) => [k, v, `${path}.${k}`] as const)

    const isOpen = q ? true : expanded.has(path)
    const summary = Array.isArray(nodeVal) ? `Array [${nodeVal.length}]` : `Object {${entries.length}}`
    const childNodes = isOpen
      ? entries.map(([k, v, childPath]) => renderNode(k, v, childPath, depth + 1)).filter(Boolean)
      : []

    if (q && !matchesSelf && childNodes.length === 0) return null

    return (
      <div key={path}>
        <div
          className={`tl-json-row ${selectedPath === path ? 'is-selected' : ''}`}
          style={{paddingLeft: 8 + depth * 14}}
          onClick={() => {
            setSelectedPath(path)
            toggle(path)
          }}
        >
          <ChevronRight
            size={12}
            className="tl-json-chevron"
            style={{transform: isOpen ? 'rotate(90deg)' : 'none'}}
          />
          {keyLabel !== null && (
            <>
              <span className="tl-json-key">"{keyLabel}"</span>
              <span className="tl-json-colon">:</span>
            </>
          )}
          <span className="tl-json-summary">{summary}</span>
        </div>
        {isOpen && childNodes}
      </div>
    )
  }

  return (
    <div
      className="lg-glass lg-spotlight tl-shell"
      onPointerMove={spotlight.onPointerMove}
      onPointerLeave={spotlight.onPointerLeave}
    >
      <div className="tl-bar">
        <div className="tl-bar-group">
          <Braces size={13} style={{color: 'var(--lum-blue)'}} />
          <span className="tl-bar-title">{title}</span>
          {searchable && (
            <div className="tl-json-search">
              <Search size={11} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Key / Value…"
                aria-label="Filter JSON"
              />
            </div>
          )}
        </div>
        <button
          type="button"
          className="lg-pill-btn"
          style={{padding: '3px 8px', fontSize: 11}}
          onClick={() => {
            void navigator.clipboard?.writeText(JSON.stringify(value, null, 2))
            setCopied(true)
            setTimeout(() => setCopied(false), 1200)
          }}
        >
          {copied ? <Check size={11} /> : <Copy size={11} />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <div className="tl-json-body">{renderNode(null, value, '$', 0)}</div>
      <div className="tl-json-pathbar">
        <span>{selectedPath}</span>
      </div>
    </div>
  )
}
