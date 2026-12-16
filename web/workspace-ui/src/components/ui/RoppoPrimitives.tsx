import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, MotionStyle, motion, useReducedMotionConfig } from 'framer-motion';
import {
  Check,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  Minus,
  Plus,
  Search,
  X,
} from 'lucide-react';

// Shared Roppo Bot spring presets
export const ROPPO_SPRING_SNAPPY = {
  type: 'spring' as const,
  stiffness: 520,
  damping: 30,
  mass: 0.7,
};

export const ROPPO_SPRING_GLIDE = {
  type: 'spring' as const,
  stiffness: 460,
  damping: 34,
  mass: 0.8,
};

/* ============================================================================
 * 1. RoppoButton — Monochromatic Capsule & Squircle Buttons with Tactile Rebound
 * ========================================================================== */
export type RoppoButtonVariant =
  | 'primary'
  | 'secondary'
  | 'outline'
  | 'ghost'
  | 'danger';

export type RoppoButtonSize = 'sm' | 'md' | 'lg' | 'icon';

interface RoppoButtonProps {
  'aria-expanded'?: boolean;
  variant?: RoppoButtonVariant;
  size?: RoppoButtonSize;
  disabled?: boolean;
  icon?: React.ReactNode;
  children?: React.ReactNode;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  title?: string;
  type?: 'button' | 'submit';
  style?: MotionStyle;
}

export const RoppoButton: React.FC<RoppoButtonProps> = ({
  'aria-expanded': expanded,
  variant = 'primary',
  size = 'md',
  disabled = false,
  icon,
  children,
  onClick,
  title,
  type = 'button',
  style,
}) => {
  const palette: Record<
    RoppoButtonVariant,
    { bg: string; hoverBg: string; color: string; border: string }
  > = {
    primary: {
      bg: 'var(--roppo-active, #18181B)',
      hoverBg: 'var(--workspace-control-ink, #27272C)',
      color: 'var(--roppo-on-active, #FFFFFF)',
      border: '1px solid transparent',
    },
    secondary: {
      bg: 'var(--workspace-control-hover, #F3F3F5)',
      hoverBg: 'var(--workspace-control-selected, #E9E9EE)',
      color: 'var(--workspace-control-ink, #18181B)',
      border: '1px solid transparent',
    },
    outline: {
      bg: 'var(--workspace-control, #FFFFFF)',
      hoverBg: 'var(--workspace-control-hover, #F7F7F9)',
      color: 'var(--workspace-control-ink, #18181B)',
      border: '1px solid var(--workspace-border, #E5E5EA)',
    },
    ghost: {
      bg: 'rgba(243, 243, 245, 0)',
      hoverBg: 'var(--workspace-control-hover, rgba(243, 243, 245, 1))',
      color: 'var(--workspace-control-ink, #3A3A40)',
      border: '1px solid transparent',
    },
    danger: {
      bg: 'var(--workspace-danger-bg, #FFF1F2)',
      hoverBg: 'var(--workspace-danger-bg, #FFE2E5)',
      color: 'var(--workspace-danger, #E11D48)',
      border: '1px solid rgba(250, 51, 72, 0.14)',
    },
  };

  const sizeMap: Record<
    RoppoButtonSize,
    { height: number; padding: string; fontSize: number; width?: number }
  > = {
    sm: { height: 28, padding: '0 11px', fontSize: 12 },
    md: { height: 34, padding: '0 15px', fontSize: 13 },
    lg: { height: 40, padding: '0 19px', fontSize: 13.5 },
    icon: { height: 32, width: 32, padding: '0', fontSize: 13 },
  };

  const p = palette[variant];
  const sz = sizeMap[size];

  return (
    <motion.button
      type={type}
      disabled={disabled}
      aria-expanded={expanded}
      title={title}
      onClick={onClick}
      whileHover={
        disabled
          ? undefined
          : {
              backgroundColor: p.hoverBg,
              y: -0.5,
            }
      }
      whileTap={
        disabled
          ? undefined
          : {
              scale: size === 'icon' ? 0.91 : 0.96,
              y: 0.5,
            }
      }
      transition={ROPPO_SPRING_SNAPPY}
      style={{
        height: sz.height,
        width: sz.width,
        padding: sz.padding,
        borderRadius: 999,
        backgroundColor: p.bg,
        color: p.color,
        border: p.border,
        fontSize: sz.fontSize,
        fontWeight: 500,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        opacity: disabled ? 0.45 : 1,
        cursor: disabled ? 'not-allowed' : 'pointer',
        whiteSpace: 'nowrap',
        flexShrink: 0,
        ...style,
      }}
    >
      {icon && (
        <span style={{ display: 'inline-flex', alignItems: 'center' }}>
          {icon}
        </span>
      )}
      {children}
    </motion.button>
  );
};

/* ============================================================================
 * 2. MorphActionButton — Idle -> 3-Dot Wave Processing -> Success Check Morph
 * ========================================================================== */
export const MorphActionButton: React.FC<{
  idleLabel?: string;
  loadingLabel?: string;
  doneLabel?: string;
  onComplete?: () => void;
}> = ({
  idleLabel = '保存监听规则',
  loadingLabel = '同步中',
  doneLabel = '已生效',
  onComplete,
}) => {
  const [phase, setPhase] = useState<'idle' | 'loading' | 'done'>('idle');

  const trigger = () => {
    if (phase !== 'idle') return;
    setPhase('loading');
    window.setTimeout(() => {
      setPhase('done');
      onComplete?.();
      window.setTimeout(() => setPhase('idle'), 1700);
    }, 950);
  };

  return (
    <motion.button
      layout
      onClick={trigger}
      whileHover={phase === 'idle' ? { scale: 1.02 } : undefined}
      whileTap={phase === 'idle' ? { scale: 0.955 } : undefined}
      transition={{ layout: ROPPO_SPRING_GLIDE, ...ROPPO_SPRING_SNAPPY }}
      style={{
        height: 34,
        padding: '0 16px',
        borderRadius: 999,
        backgroundColor: phase === 'done' ? '#16A34A' : '#18181B',
        color: '#FFFFFF',
        fontSize: 13,
        fontWeight: 500,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 7,
        overflow: 'hidden',
        transition: 'background-color 0.2s ease',
      }}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        {phase === 'idle' && (
          <motion.span
            key="idle"
            initial={{ opacity: 0, y: 8, filter: 'blur(3px)' }}
            animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, y: -8, filter: 'blur(3px)' }}
            transition={{ duration: 0.18 }}
          >
            {idleLabel}
          </motion.span>
        )}

        {phase === 'loading' && (
          <motion.span
            key="loading"
            initial={{ opacity: 0, y: 8, filter: 'blur(3px)' }}
            animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, y: -8, filter: 'blur(3px)' }}
            transition={{ duration: 0.18 }}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <span style={{ display: 'inline-flex', gap: 3 }}>
              {[0, 1, 2].map((i) => (
                <motion.span
                  key={i}
                  animate={{ y: [0, -3.5, 0], opacity: [0.4, 1, 0.4] }}
                  transition={{
                    duration: 0.7,
                    repeat: Infinity,
                    delay: i * 0.12,
                  }}
                  style={{
                    width: 4.5,
                    height: 4.5,
                    borderRadius: 99,
                    background: 'var(--workspace-control, #FFFFFF)',
                    display: 'block',
                  }}
                />
              ))}
            </span>
            <span>{loadingLabel}</span>
          </motion.span>
        )}

        {phase === 'done' && (
          <motion.span
            key="done"
            initial={{ opacity: 0, scale: 0.82, filter: 'blur(3px)' }}
            animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
            exit={{ opacity: 0, scale: 0.85, filter: 'blur(3px)' }}
            transition={ROPPO_SPRING_SNAPPY}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
          >
            <Check size={14} strokeWidth={2.5} />
            <span>{doneLabel}</span>
          </motion.span>
        )}
      </AnimatePresence>
    </motion.button>
  );
};

/* ============================================================================
 * 3. CopyPillButton — Icon & Label Blur-Morph Copy Feedback
 * ========================================================================== */
export const CopyPillButton: React.FC<{ textToCopy?: string; label?: string }> = ({
  textToCopy = 'https://roppo.bot/share/slack-manager',
  label = '分享链接',
}) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard?.writeText(textToCopy).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <motion.button
      layout
      onClick={handleCopy}
      whileHover={{ backgroundColor: 'var(--workspace-border, #E9E9EE)' }}
      whileTap={{ scale: 0.94 }}
      transition={ROPPO_SPRING_SNAPPY}
      style={{
        height: 34,
        padding: '0 14px',
        borderRadius: 999,
        background: 'var(--workspace-control-hover, #F3F3F5)',
        fontSize: 12.8,
        fontWeight: 500,
        color: copied ? 'var(--workspace-success, #16A34A)' : 'var(--workspace-control-ink, #1E1E22)',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
      }}
    >
      <AnimatePresence mode="wait" initial={false}>
        {copied ? (
          <motion.span
            key="chk"
            initial={{ opacity: 0, scale: 0.5, rotate: -25 }}
            animate={{ opacity: 1, scale: 1, rotate: 0 }}
            exit={{ opacity: 0, scale: 0.5 }}
            transition={ROPPO_SPRING_SNAPPY}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
          >
            <Check size={13.5} strokeWidth={2.4} />
            <span>已复制</span>
          </motion.span>
        ) : (
          <motion.span
            key="cpy"
            initial={{ opacity: 0, scale: 0.7 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.7 }}
            transition={ROPPO_SPRING_SNAPPY}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <Copy size={13} />
            <span>{label}</span>
          </motion.span>
        )}
      </AnimatePresence>
    </motion.button>
  );
};

/* ============================================================================
 * 4. HoldConfirmButton — Tactile Press-and-Hold Safety Sweep Button
 * ========================================================================== */
export const HoldConfirmButton: React.FC<{
  label?: string;
  doneLabel?: string;
  disabled?: boolean;
  onConfirm?: () => void;
}> = ({
  label = '长按重置沙盒',
  doneLabel = '沙盒已重置',
  disabled = false,
  onConfirm,
}) => {
  const [holding, setHolding] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const timerRef = useRef<number | null>(null);

  const startHold = () => {
    if (confirmed || disabled || timerRef.current !== null) return;
    setHolding(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setHolding(false);
      setConfirmed(true);
      onConfirm?.();
      window.setTimeout(() => setConfirmed(false), 1800);
    }, 950);
  };

  const cancelHold = () => {
    setHolding(false);
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => () => { if (timerRef.current !== null) window.clearTimeout(timerRef.current); }, []);

  return (
    <motion.button
      type="button" disabled={disabled}
      onKeyDown={event => {
        if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) { event.preventDefault(); startHold(); }
      }}
      onKeyUp={cancelHold}
      onBlur={cancelHold}
      onPointerCancel={cancelHold}
      onPointerDown={startHold}
      onPointerUp={cancelHold}
      onPointerLeave={cancelHold}
      animate={{ scale: holding ? 0.965 : confirmed ? [1.05, 1] : 1 }}
      transition={ROPPO_SPRING_SNAPPY}
      style={{
        position: 'relative',
        height: 34,
        padding: '0 16px',
        borderRadius: 999,
        background: confirmed ? 'var(--roppo-active, #18181B)' : 'var(--workspace-danger-bg, #FFF1F2)',
        border: confirmed
          ? '1px solid var(--roppo-active, #18181B)'
          : '1px solid rgba(250, 51, 72, 0.18)',
        color: confirmed ? 'var(--roppo-on-active, #FFFFFF)' : 'var(--workspace-danger, #E11D48)',
        fontSize: 12.8,
        fontWeight: 500,
        overflow: 'hidden',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
      }}
    >
      {/* Smooth fill sweep while holding */}
      <motion.span
        initial={false}
        animate={{
          scaleX: holding ? 1 : 0,
          opacity: holding ? 1 : 0,
        }}
        transition={{
          scaleX: { duration: holding ? 0.95 : 0.22, ease: holding ? 'linear' : 'easeOut' },
          opacity: { duration: 0.15 },
        }}
        style={{
          position: 'absolute',
          inset: 0,
          background: 'rgba(250, 51, 72, 0.18)',
          transformOrigin: 'left center',
          pointerEvents: 'none',
        }}
      />
      <span style={{ position: 'relative', zIndex: 1, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
        {confirmed ? (
          <>
            <Check size={13.5} strokeWidth={2.4} />
            <span>{doneLabel}</span>
          </>
        ) : (
          <span>{holding ? '继续按住...' : label}</span>
        )}
      </span>
    </motion.button>
  );
};

/* ============================================================================
 * 5. RoppoInput & SearchInput — Crisp Hairline + Soft Focus Halo + Clear Morph
 * ========================================================================== */
interface RoppoInputProps {
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  prefixIcon?: React.ReactNode;
  shortcutHint?: string;
  type?: 'text' | 'password' | 'number';
  rows?: number;
  pill?: boolean;
  clearable?: boolean;
  clearLabel?: string;
  inputProps?: Pick<React.InputHTMLAttributes<HTMLInputElement>, 'aria-label' | 'autoComplete' | 'disabled' | 'maxLength' | 'required' | 'id' | 'inputMode' | 'min' | 'max' | 'step'>;
}

export const RoppoInput: React.FC<RoppoInputProps> = ({
  value,
  onChange,
  placeholder = '输入内容...',
  prefixIcon,
  shortcutHint,
  type = 'text',
  rows,
  pill = false,
  clearable = true,
  clearLabel = '清空输入',
  inputProps,
}) => {
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);

  const actualType = type === 'password' ? (revealed ? 'text' : 'password') : type;
  const multiline = rows && type === 'text';
  const field = {
    ...inputProps,
    value,
    placeholder,
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value),
    style: { flex: 1, minWidth: 0, fontSize: 13, color: 'var(--roppo-ink, #18181B)' },
  };

  return (
    <motion.div
      animate={{
        borderColor: focused ? 'var(--roppo-ink, #18181B)' : 'var(--roppo-line, #E5E5EA)',
        boxShadow: focused
          ? '0 0 0 3.5px rgba(24, 24, 27, 0.065)'
          : '0 1px 2px rgba(0, 0, 0, 0.015)',
      }}
      transition={{ duration: 0.16 }}
      style={{
        height: multiline ? 'auto' : 38,
        borderRadius: pill ? 999 : 13,
        background: 'var(--roppo-surface, #FFFFFF)',
        border: '1px solid var(--roppo-line, #E5E5EA)',
        padding: '0 11px',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        width: '100%',
      }}
    >
      {prefixIcon && (
        <span
          style={{
            color: focused ? 'var(--workspace-control-ink, #18181B)' : 'var(--workspace-subtle, #8E8E96)',
            display: 'flex',
            alignItems: 'center',
            transition: 'color 0.15s',
          }}
        >
          {prefixIcon}
        </span>
      )}

      {multiline ? (
        <textarea {...field} rows={rows} style={{ ...field.style, padding: '9px 0', lineHeight: 1.55, resize: 'vertical' }} />
      ) : (
        <input {...field} type={actualType} />
      )}

      {type === 'password' && (
        <motion.button
          type="button"
          disabled={inputProps?.disabled}
          aria-label={revealed ? '隐藏密码' : '显示密码'}
          whileTap={{ scale: 0.88 }}
          onClick={() => setRevealed((r) => !r)}
          style={{
            color: 'var(--workspace-subtle, #8E8E96)',
            display: 'flex',
            alignItems: 'center',
            padding: 3,
          }}
        >
          {revealed ? <EyeOff size={14} /> : <Eye size={14} />}
        </motion.button>
      )}

      <AnimatePresence>
        {clearable && !inputProps?.disabled && value.length > 0 && type !== 'password' && (
          <motion.button
            type="button"
            initial={{ opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.6 }}
            whileHover={{ backgroundColor: 'var(--workspace-border, #E5E5EA)' }}
            whileTap={{ scale: 0.86 }}
            transition={ROPPO_SPRING_SNAPPY}
            aria-label={clearLabel}
            onClick={() => onChange('')}
            style={{
              width: 18,
              height: 18,
              borderRadius: 999,
              background: 'var(--workspace-border, #EFEFF2)',
              color: 'var(--workspace-subtle, #6E6E77)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <X size={11} strokeWidth={2.3} />
          </motion.button>
        )}
      </AnimatePresence>

      {shortcutHint && value.length === 0 && (
        <kbd
          style={{
            padding: '2px 6px',
            borderRadius: 6,
            background: 'var(--workspace-control-hover, #F3F3F5)',
            color: 'var(--workspace-subtle, #787880)',
            fontSize: 11,
            fontFamily: 'SF Mono, ui-monospace, monospace',
            fontWeight: 500,
          }}
        >
          {shortcutHint}
        </kbd>
      )}
    </motion.div>
  );
};

/* ============================================================================
 * 6. TagTokenInput — Inline Slack/Channel Token Pill Editor (`#频道` / `@成员`)
 * ========================================================================== */
export const TagTokenInput: React.FC<{
  tags: string[];
  onChange: (tags: string[]) => void;
  placeholder?: string;
}> = ({
  tags,
  onChange,
  placeholder = '输入 #频道 或 @成员 回车添加...',
}) => {
  const [draft, setDraft] = useState('');
  const [focused, setFocused] = useState(false);

  const commitDraft = () => {
    const clean = draft.trim();
    if (!clean) return;
    if (!tags.includes(clean)) {
      onChange([...tags, clean]);
    }
    setDraft('');
  };

  return (
    <motion.div
      animate={{
        borderColor: focused ? 'var(--roppo-ink, #18181B)' : 'var(--roppo-line, #E5E5EA)',
        boxShadow: focused
          ? '0 0 0 3.5px rgba(24, 24, 27, 0.065)'
          : 'none',
      }}
      style={{
        minHeight: 40,
        borderRadius: 14,
        background: 'var(--roppo-surface, #FFFFFF)',
        border: '1px solid var(--workspace-border, #E5E5EA)',
        padding: '5px 9px',
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 6,
      }}
    >
      <AnimatePresence initial={false}>
        {tags.map((tag) => (
          <motion.span
            layout
            key={tag}
            initial={{ opacity: 0, scale: 0.78 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.75 }}
            transition={ROPPO_SPRING_SNAPPY}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '3px 8px',
              borderRadius: 8,
              background: 'var(--roppo-track, #F3F3F5)',
              color: 'var(--roppo-ink, #1E1E22)',
              fontSize: 12.2,
              fontFamily: 'SF Mono, ui-monospace, monospace',
              fontWeight: 500,
            }}
          >
            <span>{tag}</span>
            <motion.button
              type="button"
              whileTap={{ scale: 0.84 }}
              onClick={() => onChange(tags.filter((t) => t !== tag))}
              style={{
                display: 'inline-flex',
                color: 'var(--workspace-subtle, #8E8E96)',
                padding: 1,
              }}
            >
              <X size={11.5} />
            </motion.button>
          </motion.span>
        ))}
      </AnimatePresence>

      <input
        value={draft}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          commitDraft();
        }}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            commitDraft();
          } else if (e.key === 'Backspace' && draft === '' && tags.length > 0) {
            onChange(tags.slice(0, -1));
          }
        }}
        placeholder={tags.length === 0 ? placeholder : '继续添加...'}
        style={{
          flex: 1,
          minWidth: 110,
          fontSize: 12.8,
          color: 'var(--roppo-ink, #18181B)',
          padding: '3px 2px',
        }}
      />
    </motion.div>
  );
};

/* ============================================================================
 * 7. RollingStepper — Tactile Numeric Counter with Vertical Spring Digit Flip
 * ========================================================================== */
export const RollingStepper: React.FC<{
  value: number;
  step?: number;
  min?: number;
  max?: number;
  suffix?: string;
  decimals?: number;
  onChange: (next: number) => void;
}> = ({
  value,
  step = 1,
  min = 0,
  max = 99,
  suffix = '',
  decimals = 0,
  onChange,
}) => {
  const [dir, setDir] = useState<1 | -1>(1);

  const adjust = (delta: number) => {
    const next = Number(
      Math.min(max, Math.max(min, value + delta)).toFixed(decimals)
    );
    if (next === value) return;
    setDir(delta > 0 ? 1 : -1);
    onChange(next);
  };

  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        height: 34,
        padding: 3,
        borderRadius: 999,
        background: 'var(--roppo-track, #F3F3F5)',
        gap: 4,
      }}
    >
      <motion.button
        type="button"
        aria-label="减少" disabled={value <= min}
        whileHover={value > min ? { backgroundColor: 'var(--roppo-surface, #FFFFFF)' } : undefined}
        whileTap={value > min ? { scale: 0.88 } : undefined}
        transition={ROPPO_SPRING_SNAPPY}
        onClick={() => adjust(-step)}
        style={{
          width: 28,
          height: 28,
          borderRadius: 999,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: value <= min ? 'var(--workspace-border-strong, #C0C0C8)' : 'var(--roppo-ink, #18181B)',
        }}
      >
        <Minus size={13.5} strokeWidth={2.2} />
      </motion.button>

      <div
        style={{
          minWidth: 52,
          height: 24,
          position: 'relative',
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontVariantNumeric: 'tabular-nums',
          fontSize: 13,
          fontWeight: 600,
          color: 'var(--roppo-ink, #18181B)',
        }}
      >
        <AnimatePresence mode="popLayout" initial={false} custom={dir}>
          <motion.span
            key={value.toFixed(decimals)}
            initial={{ opacity: 0, y: dir * 13, filter: 'blur(2px)' }}
            animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, y: -dir * 13, filter: 'blur(2px)' }}
            transition={ROPPO_SPRING_SNAPPY}
          >
            {value.toFixed(decimals)}
            {suffix}
          </motion.span>
        </AnimatePresence>
      </div>

      <motion.button
        type="button"
        aria-label="增加" disabled={value >= max}
        whileHover={value < max ? { backgroundColor: 'var(--roppo-surface, #FFFFFF)' } : undefined}
        whileTap={value < max ? { scale: 0.88 } : undefined}
        transition={ROPPO_SPRING_SNAPPY}
        onClick={() => adjust(step)}
        style={{
          width: 28,
          height: 28,
          borderRadius: 999,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: value >= max ? 'var(--workspace-border-strong, #C0C0C8)' : 'var(--roppo-ink, #18181B)',
        }}
      >
        <Plus size={13.5} strokeWidth={2.2} />
      </motion.button>
    </div>
  );
};

/* ============================================================================
 * 8. RoppoSwitch — Liquid Thumb Squash-Stretch Tactile Toggle Switch
 * ========================================================================== */
export const RoppoSwitch: React.FC<{
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  description?: string;
  ariaLabel?: string;
  disabled?: boolean;
  accent?: 'ink' | 'green';
}> = ({ checked, onChange, label, description, ariaLabel, disabled, accent = 'ink' }) => {
  const [pressed, setPressed] = useState(false);
  const activeBg = accent === 'green' ? '#22C55E' : 'var(--roppo-active, #18181B)';

  const switchEl = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel ?? label}
      disabled={disabled}
      onPointerDown={() => setPressed(true)}
      onPointerUp={() => setPressed(false)}
      onPointerLeave={() => setPressed(false)}
      onClick={() => { if (!disabled) onChange(!checked); }}
      style={{
        width: 38,
        height: 22,
        borderRadius: 999,
        padding: 2,
        backgroundColor: checked ? activeBg : 'var(--roppo-switch-track, #E5E5EA)',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: checked ? 'flex-end' : 'flex-start',
        flexShrink: 0,
        transition: 'background-color 0.18s ease',
      }}
    >
      <motion.span
        layout
        animate={{ width: pressed ? 21 : 18 }}
        transition={{
          layout: { type: 'spring', stiffness: 580, damping: 32 },
          width: { type: 'spring', stiffness: 520, damping: 28 },
        }}
        style={{
          height: 18,
          borderRadius: 999,
          background: checked && accent !== 'green' ? 'var(--roppo-on-active, #FFFFFF)' : '#FFFFFF',
          boxShadow: '0 1px 3px rgba(0, 0, 0, 0.18)',
          display: 'block',
        }}
      />
    </button>
  );

  if (!label) return switchEl;

  return (
    <div
      onClick={() => { if (!disabled) onChange(!checked); }}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        cursor: 'pointer',
        userSelect: 'none',
      }}
    >
      <div>
        <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--workspace-control-ink, #18181B)' }}>
          {label}
        </div>
        {description && (
          <div style={{ fontSize: 11.8, color: 'var(--workspace-subtle, #8E8E96)', marginTop: 2 }}>
            {description}
          </div>
        )}
      </div>
      <div onClick={(e) => e.stopPropagation()}>{switchEl}</div>
    </div>
  );
};

/* ============================================================================
 * 9. RoppoCheckbox — Animated SVG Stroke-Draw Squircle Checkbox
 * ========================================================================== */
export const RoppoCheckbox: React.FC<{
  checked: boolean;
  indeterminate?: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  disabled?: boolean;
}> = ({ checked, indeterminate = false, onChange, label, disabled }) => {
  const active = checked || indeterminate;

  return (
    <label
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 9,
        cursor: 'pointer',
        userSelect: 'none',
      }}
    >
      <motion.button
        type="button"
        role="checkbox"
        aria-checked={indeterminate ? 'mixed' : checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        whileHover={{ scale: 1.06 }}
        whileTap={{ scale: 0.88 }}
        animate={{
          backgroundColor: active ? 'var(--roppo-active, #18181B)' : 'var(--workspace-control, #FFFFFF)',
          borderColor: active ? 'var(--roppo-active, #18181B)' : 'var(--workspace-border-strong, #D6D6DE)',
        }}
        transition={ROPPO_SPRING_SNAPPY}
        style={{
          width: 19,
          height: 19,
          borderRadius: 6.5,
          border: '1.5px solid var(--workspace-border-strong, #D6D6DE)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <svg width="12" height="12" viewBox="0 0 14 14" fill="none">
          {indeterminate ? (
            <motion.path
              d="M3 7H11"
              pathLength={1}
              strokeDasharray="1"
              stroke="var(--roppo-on-active, #FFFFFF)"
              strokeWidth="2.2"
              strokeLinecap="round"
              initial={{ strokeDashoffset: 1 }}
              animate={{ strokeDashoffset: 0 }}
              transition={{ duration: 0.18 }}
            />
          ) : (
            <motion.path
              d="M2.8 7.3L5.7 10.2L11.3 4.2"
              pathLength={1}
              strokeDasharray="1"
              stroke="var(--roppo-on-active, #FFFFFF)"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={false}
              animate={{
                strokeDashoffset: checked ? 0 : 1,
                opacity: checked ? 1 : 0,
              }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
            />
          )}
        </svg>
      </motion.button>
      {label && (
        <span
          style={{
            fontSize: 13,
            color: checked ? 'var(--roppo-ink, #18181B)' : 'var(--roppo-muted, #3A3A42)',
            fontWeight: checked ? 500 : 400,
          }}
        >
          {label}
        </span>
      )}
    </label>
  );
};

/* ============================================================================
 * 10. RoppoRadioCards — Signature [A] / [B] / [C] Keycap Radio Group
 * ========================================================================== */
export interface RoppoRadioOption {
  value: string;
  keycap: string;
  title: string;
  desc?: string;
}

export const RoppoRadioCards: React.FC<{
  options: RoppoRadioOption[];
  value: string;
  onChange: (val: string) => void;
}> = ({ options, value, onChange }) => {
  const name = useId();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <motion.label
            key={opt.value}
            whileHover={{ y: -0.5 }}
            whileTap={{ scale: 0.985 }}
            animate={{
              borderColor: selected ? 'var(--workspace-control-ink, #18181B)' : 'var(--workspace-border, #EAEAEF)',
              backgroundColor: selected ? 'var(--workspace-control-hover, #FAFAFC)' : 'var(--workspace-control, #FFFFFF)',
            }}
            transition={ROPPO_SPRING_SNAPPY}
            style={{
              width: '100%',
              padding: '10px 12px',
              borderRadius: 14,
              border: '1px solid var(--workspace-border, #EAEAEF)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              textAlign: 'left',
              cursor: 'pointer',
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
              <motion.span
                aria-hidden="true"
                animate={{
                  backgroundColor: selected ? '#248BF5' : 'var(--workspace-border, #EFEFF2)',
                  color: selected ? '#FFFFFF' : 'var(--workspace-subtle, #55555D)',
                  scale: selected ? 1.04 : 1,
                }}
                transition={{ duration: 0.16 }}
                style={{
                  width: 21,
                  height: 21,
                  borderRadius: 6.5,
                  fontSize: 11.5,
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                {opt.keycap}
              </motion.span>
              <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <span
                  style={{
                    display: 'block',
                    fontSize: 13,
                    fontWeight: selected ? 600 : 500,
                    color: 'var(--workspace-control-ink, #18181B)',
                  }}
                >
                  {opt.title}
                </span>
                {opt.desc && (
                  <span style={{ display: 'block', fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                    {opt.desc}
                  </span>
                )}
              </span>
            </span>

            <input
              type="radio"
              name={name}
              value={opt.value}
              checked={selected}
              onChange={() => onChange(opt.value)}
              style={{
                appearance: 'none',
                cursor: 'inherit',
                margin: 0,
                width: 16,
                height: 16,
                borderRadius: 999,
                border: selected ? '5px solid var(--workspace-control-ink, #18181B)' : '1.5px solid var(--workspace-border-strong, #D4D4DC)',
                transition: 'all 0.16s ease',
                flexShrink: 0,
              }}
            />
          </motion.label>
        );
      })}
    </div>
  );
};

/* ============================================================================
 * 11. RoppoSlider — Elastic Thumb + Floating Value Capsule
 * ========================================================================== */
export const RoppoSlider: React.FC<{
  value: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  label?: string;
  onChange: (val: number) => void;
}> = ({
  value,
  min = 0,
  max = 100,
  step = 1,
  unit = '',
  label,
  onChange,
}) => {
  const [dragging, setDragging] = useState(false);
  const pct = Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));

  return (
    <div style={{ width: '100%' }}>
      {label && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 8,
            fontSize: 12.5,
          }}
        >
          <span style={{ color: 'var(--workspace-control-ink, #48484F)', fontWeight: 500 }}>{label}</span>
          <span
            style={{
              fontFamily: 'SF Mono, ui-monospace, monospace',
              fontSize: 12,
              fontWeight: 600,
              color: 'var(--workspace-control-ink, #18181B)',
              background: 'var(--workspace-control-hover, #F3F3F5)',
              padding: '1.5px 7px',
              borderRadius: 999,
            }}
          >
            {value}
            {unit}
          </span>
        </div>
      )}

      <div
        style={{
          position: 'relative',
          height: 24,
          display: 'flex',
          alignItems: 'center',
        }}
      >
        {/* Track */}
        <div
          style={{
            width: '100%',
            height: dragging ? 7 : 5,
            borderRadius: 999,
            background: 'var(--workspace-border, #EAEAEF)',
            overflow: 'hidden',
            transition: 'height 0.16s ease',
          }}
        >
          <div
            style={{
              width: `${pct}%`,
              height: '100%',
              background: 'var(--roppo-active, #18181B)',
              borderRadius: 999,
            }}
          />
        </div>

        {/* Visual Spring Thumb */}
        <motion.div
          animate={{
            scale: dragging ? 1.22 : 1,
            boxShadow: dragging
              ? '0 4px 14px rgba(0,0,0,0.22)'
              : '0 1px 4px rgba(0,0,0,0.16)',
          }}
          transition={ROPPO_SPRING_SNAPPY}
          style={{
            position: 'absolute',
            left: `calc(${pct}% - 9px)`,
            width: 18,
            height: 18,
            borderRadius: 999,
            background: 'var(--workspace-control, #FFFFFF)',
            border: '2px solid var(--workspace-control-ink, #18181B)',
            pointerEvents: 'none',
          }}
        />

        {/* Native accessible range input overlay */}
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onPointerDown={() => setDragging(true)}
          onPointerUp={() => setDragging(false)}
          onBlur={() => setDragging(false)}
          onChange={(e) => onChange(Number(e.target.value))}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            opacity: 0,
            cursor: 'pointer',
          }}
        />
      </div>
    </div>
  );
};

/* ============================================================================
 * 12. RoppoSegmented — Tracked OR Borderless Floating Pill Tabs (`layoutId`)
 * ========================================================================== */
export interface SegmentedItem {
  value: string;
  label: string;
  badge?: string;
}

export const RoppoSegmented: React.FC<{
  id: string;
  items: SegmentedItem[];
  value: string;
  onChange: (val: string) => void;
  variant?: 'track' | 'floating' | 'underline';
  ariaLabel?: string;
  disabled?: boolean;
  /** Associate each tab with the panel named `id-panel-value`. */
  tabs?: boolean;
}> = ({ id, items, value, onChange, variant = 'track', ariaLabel, disabled, tabs }) => {
  const reduced = useReducedMotionConfig();
  return (
    <div
      role={tabs ? 'tablist' : ariaLabel ? 'group' : undefined}
      aria-label={ariaLabel}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        padding: variant === 'track' ? 3 : 0,
        gap: variant === 'underline' ? 16 : 3,
        borderRadius: variant === 'track' ? 999 : 0,
        background: variant === 'track' ? 'var(--roppo-track, #F2F2F5)' : 'transparent',
        borderBottom:
          variant === 'underline' ? '1px solid var(--workspace-border, #ECECEF)' : undefined,
      }}
    >
      {items.map((item, index) => {
        const active = item.value === value;
        return (
          <motion.button
            type="button"
            key={item.value}
            role={tabs ? 'tab' : undefined}
            id={tabs ? id + '-tab-' + item.value : undefined}
            aria-selected={tabs ? active : undefined}
            aria-controls={tabs ? id + '-panel-' + item.value : undefined}
            tabIndex={tabs && !active ? -1 : undefined}
            aria-pressed={tabs ? undefined : active}
            onKeyDown={tabs ? event => {
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                : event.key === 'ArrowRight' ? (index + 1) % items.length
                : event.key === 'ArrowLeft' ? (index + items.length - 1) % items.length : undefined;
              if (next === undefined) return;
              event.preventDefault();
              event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus();
              onChange(items[next].value);
            } : undefined}
            disabled={disabled}
            onClick={() => { if (!active) onChange(item.value); }}
            whileTap={disabled ? undefined : { scale: 0.96 }}
            style={{
              position: 'relative',
              padding:
                variant === 'underline' ? '7px 2px 9px' : tabs ? '5px var(--roppo-tab-padding, 15px)' : '5.5px 13px',
              borderRadius: variant === 'underline' ? 0 : 999,
              fontSize: 12.5,
              fontWeight: active ? 600 : 500,
              color: active ? 'var(--roppo-ink, #161618)' : 'var(--roppo-muted, #7C7C85)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              transition: 'color 0.15s ease',
            }}
          >
            {active && variant !== 'underline' && (
              <motion.span
                layoutId={reduced ? undefined : `seg-pill-${id}`}
                transition={ROPPO_SPRING_GLIDE}
                style={{
                  position: 'absolute',
                  inset: 0,
                  borderRadius: 999,
                  background: variant === 'track' ? 'var(--roppo-hover, #FFFFFF)' : 'var(--roppo-hover, #EFEFF2)',
                  boxShadow:
                    variant === 'track'
                      ? '0 1px 4px rgba(0, 0, 0, 0.07)'
                      : 'none',
                  zIndex: 0,
                }}
              />
            )}

            {active && variant === 'underline' && (
              <motion.span
                layoutId={reduced ? undefined : `seg-line-${id}`}
                transition={ROPPO_SPRING_GLIDE}
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  bottom: -1,
                  height: 2,
                  borderRadius: 999,
                  background: 'var(--roppo-active, #18181B)',
                }}
              />
            )}

            <span style={{ position: 'relative', zIndex: 1 }}>
              {item.label}
            </span>
            {item.badge && (
              <span
                style={{
                  position: 'relative',
                  zIndex: 1,
                  fontSize: 10.5,
                  padding: '0.5px 5.5px',
                  borderRadius: 999,
                  background: active ? 'var(--roppo-active, #18181B)' : 'var(--workspace-border, #E5E5EA)',
                  color: active ? 'var(--roppo-on-active, #FFFFFF)' : 'var(--workspace-subtle, #5E5E66)',
                }}
              >
                {item.badge}
              </span>
            )}
          </motion.button>
        );
      })}
    </div>
  );
};

/* ============================================================================
 * 13. RoppoSelect — Elevated Floating Menu with Sliding Hover Highlight
 * ========================================================================== */
export interface RoppoSelectOption {
  value: string;
  label: string;
  hint?: string;
}

export const RoppoSelect: React.FC<{
  options: RoppoSelectOption[];
  value: string;
  onChange: (val: string) => void;
  prefixLabel?: string;
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  fitDialog?: boolean;
}> = ({ options, value, onChange, prefixLabel, placeholder, ariaLabel, disabled, fitDialog }) => {
  const [open, setOpen] = useState(false);
  const [hoveredVal, setHoveredVal] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const keyboardOpen = useRef(false);
  const [placement, setPlacement] = useState<MotionStyle>();
  const dialog = fitDialog ? trigger.current?.closest('dialog') : null;
  useLayoutEffect(() => {
    const anchor = trigger.current;
    const viewport = anchor?.closest('.settings-scroll');
    if (!open || !dialog || !anchor || !viewport) return;
    const placeMenu = () => {
      const bounds = anchor.getBoundingClientRect();
      const visible = viewport.getBoundingClientRect();
      if (bounds.bottom <= visible.top || bounds.top >= visible.bottom) {
        setOpen(false);
        return;
      }
      const gap = 6;
      const maxHeight = Math.min(window.innerHeight * 0.36, 240);
      const below = visible.bottom - bounds.bottom - gap;
      const above = bounds.top - visible.top - gap;
      const opensUp = below < Math.min(maxHeight, options.length * 36 + 12) && above > below;
      setPlacement({
        position: 'fixed',
        left: bounds.left,
        width: bounds.width,
        maxHeight: Math.min(maxHeight, Math.max(30, opensUp ? above : below)),
        ...(opensUp
          ? { bottom: window.innerHeight - bounds.top + gap, transformOrigin: 'bottom center' }
          : { top: bounds.bottom + gap, transformOrigin: 'top center' }),
      });
    };
    placeMenu();
    viewport.addEventListener('scroll', placeMenu, { passive: true });
    window.addEventListener('resize', placeMenu);
    return () => {
      viewport.removeEventListener('scroll', placeMenu);
      window.removeEventListener('resize', placeMenu);
    };
  }, [open, dialog, options.length]);
  const focusOption = (direction: number) => {
    const items = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);
    if (!items.length) return;
    const active = items.indexOf(document.activeElement as HTMLButtonElement);
    const selected = items.findIndex(item => item.getAttribute('aria-selected') === 'true');
    const next = active < 0 ? Math.max(0, selected) : (active + direction + items.length) % items.length;
    items[next]?.focus();
  };
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      if (keyboardOpen.current) focusOption(0);
      keyboardOpen.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node) && !menu.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onDocClick);
    return () => window.removeEventListener('mousedown', onDocClick);
  }, [open]);

  const current = options.find((o) => o.value === value) ?? (placeholder ? undefined : options[0]);
  const dropdown = (
    <div aria-hidden={!open} ref={element => { if (element) element.inert = !open; }}>
      <AnimatePresence>
        {open && (
          <motion.div
            id={menuId}
            role="listbox"
            aria-label={ariaLabel}
            ref={menu}
            initial={{ opacity: 0, y: -6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.97 }}
            transition={ROPPO_SPRING_SNAPPY}
            onMouseLeave={() => setHoveredVal(null)}
            style={{
              ...(dialog && placement ? placement : { position: 'absolute', left: 0, right: 0, top: 'calc(100% + 6px)', maxHeight: 'min(36vh, 240px)' }),
              background: 'var(--roppo-surface, #FFFFFF)',
              border: '1px solid var(--roppo-line, rgba(0, 0, 0, 0.085))',
              borderRadius: 15,
              padding: 5,
              overflowY: 'auto',
              boxShadow: 'var(--shadow-popover)',
              zIndex: 55,
            }}
          >
            {options.map((opt) => {
              const selected = opt.value === value;
              const highlighted =
                hoveredVal !== null ? hoveredVal === opt.value : selected;
              return (
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  key={opt.value}
                  onMouseEnter={() => setHoveredVal(opt.value)}
                  onFocus={() => setHoveredVal(opt.value)}
                  onClick={() => {
                    onChange(opt.value);
                    setHoveredVal(null);
                    setOpen(false);
                    trigger.current?.focus();
                  }}
                  style={{
                    position: 'relative',
                    width: '100%',
                    padding: '8px 10px',
                    borderRadius: 10,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: 12.8,
                    color: 'var(--roppo-ink, #18181B)',
                    textAlign: 'left',
                  }}
                >
                  {highlighted && (
                    <motion.span
                      layoutId={menuId + '-selection'}
                      transition={{
                        type: 'spring',
                        stiffness: 520,
                        damping: 36,
                      }}
                      style={{
                        position: 'absolute',
                        inset: 0,
                        borderRadius: 10,
                        background: 'var(--roppo-hover, #F3F3F6)',
                        zIndex: 0,
                      }}
                    />
                  )}
                  <span
                    className="roppo-select__option-label"
                    style={{
                      position: 'relative',
                      zIndex: 1,
                      fontWeight: selected ? 600 : 450,
                    }}
                  >
                    {opt.label}
                    {opt.hint && (
                      <span
                        style={{
                          marginLeft: 6,
                          fontSize: 11.5,
                          color: 'var(--roppo-muted, #8E8E96)',
                          fontWeight: 400,
                        }}
                      >
                        {opt.hint}
                      </span>
                    )}
                  </span>
                  {selected && (
                    <span style={{ position: 'relative', zIndex: 1 }}>
                      <Check size={13.5} strokeWidth={2.3} />
                    </span>
                  )}
                </button>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );

  return (
    <div ref={containerRef} className="roppo-select" data-expanded={open || undefined}
      style={{ position: 'relative', width: '100%' }}
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (disabled) return;
          if (open) focusOption(event.key === 'ArrowDown' ? 1 : -1);
          else { keyboardOpen.current = true; setOpen(true); }
        }
      }}>
      <motion.button
        type="button"
        ref={trigger}
        role="combobox"
        aria-haspopup="listbox"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
        whileHover={disabled ? undefined : { borderColor: 'var(--roppo-line, #D6D6DF)' }}
        whileTap={{ scale: 0.985 }}
        transition={ROPPO_SPRING_SNAPPY}
        style={{
          width: '100%',
          minHeight: 38,
          padding: '0 12px',
          borderRadius: 13,
          background: 'var(--roppo-surface, #FFFFFF)',
          border: open ? '1px solid var(--roppo-ink, #18181B)' : '1px solid var(--roppo-line, #E5E5EA)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          fontSize: 13,
        }}
      >
        <span style={{ color: 'var(--roppo-ink, #18181B)', fontWeight: 500 }}>
          {prefixLabel ? `${prefixLabel}：` : ''}
          {current?.label ?? placeholder}
        </span>
        <motion.span
          animate={{ rotate: open ? 180 : 0 }}
          transition={ROPPO_SPRING_SNAPPY}
          style={{ display: 'inline-flex', color: 'var(--workspace-subtle, #787880)' }}
        >
          <ChevronDown size={14} />
        </motion.span>
      </motion.button>

      {dialog && placement ? createPortal(dropdown, dialog) : dropdown}
    </div>
  );
};

/* ============================================================================
 * 14. RoppoAccordion — Smooth Progressive Disclosure Group
 * ========================================================================== */
export interface AccordionEntry {
  id: string;
  title: string;
  meta?: string;
  content: React.ReactNode;
  description?: string;
  icon?: React.ReactNode;
  actionLabel?: string;
  additionalAction?: React.ReactNode;
}

export const RoppoAccordion: React.FC<{
  items: AccordionEntry[];
  initialOpen?: boolean;
  inset?: boolean;
  revealOnOpen?: boolean;
}> = ({
  items, initialOpen = true, inset = false, revealOnOpen = false,
}) => {
  const reduced = useReducedMotionConfig();
  const reveal = useRef<HTMLButtonElement | null>(null);
  const [openId, setOpenId] = useState<string | null>(initialOpen ? items[0]?.id ?? null : null);
  const id = useId();

  return (
    <div
      style={{
        border: inset ? undefined : '1px solid var(--roppo-line, #ECECEF)',
        borderRadius: 16,
        background: 'var(--roppo-surface, #FFFFFF)',
        overflow: inset ? 'visible' : 'hidden',
      }}
    >
      {items.map((item, idx) => {
        const isOpen = openId === item.id;
        return (
          <div
            key={item.id}
            data-accordion-entry=""
            style={{
              borderTop: idx > 0 ? '1px solid var(--roppo-line, #F1F1F4)' : undefined,
            }}
          >
            <div className={inset ? 'roppo-accordion-row' : undefined}>
              <motion.button
                type="button"
                aria-label={item.actionLabel ? item.actionLabel + ' ' + item.title : undefined}
                aria-expanded={isOpen}
                aria-controls={id + item.id}
                onClick={event => {
                  if (revealOnOpen) reveal.current = isOpen ? null : event.currentTarget;
                  setOpenId(isOpen ? null : item.id);
                }}
                whileTap={{ backgroundColor: 'var(--workspace-control-hover, #F7F7FA)' }}
                style={{
                  width: '100%',
                  minWidth: 0,
                  padding: '12px 15px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  textAlign: 'left',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  {item.icon && <span className="roppo-accordion-icon" aria-hidden="true">{item.icon}</span>}
                  <span
                    style={{
                      fontSize: 13,
                      fontWeight: 550,
                      color: 'var(--roppo-ink, #18181B)',
                    }}
                  >
                    {item.title}
                    {item.description && <span className="roppo-accordion-description">{item.description}</span>}
                  </span>
                  {item.meta && (
                    <span
                      style={{
                        fontSize: 11,
                        padding: '1px 6.5px',
                        borderRadius: 999,
                        background: 'var(--roppo-track, #F3F3F5)',
                        color: 'var(--roppo-muted, #787880)',
                      }}
                    >
                      {item.meta}
                    </span>
                  )}
                </div>

                <span className="roppo-accordion-action">
                {item.actionLabel && <span>{item.actionLabel}</span>}
                <motion.span
                  animate={{ rotate: isOpen ? 180 : 0 }}
                  transition={ROPPO_SPRING_SNAPPY}
                  style={{ color: 'var(--workspace-subtle, #8E8E96)', display: 'inline-flex' }}
                >
                  <ChevronDown size={15} />
                </motion.span>
                </span>
              </motion.button>
              {item.additionalAction && <div className="roppo-accordion-extra">{item.additionalAction}</div>}
            </div>

            <AnimatePresence initial={false}>
              {isOpen && (
                <motion.div
                  id={id + item.id}
                  onAnimationComplete={() => {
                    const trigger = reveal.current;
                    if (!trigger || trigger.getAttribute('aria-controls') !== id + item.id ||
                      trigger.getAttribute('aria-expanded') !== 'true') return;
                    reveal.current = null;
                    trigger.closest('[data-accordion-entry]')?.scrollIntoView({ block: 'nearest', behavior: reduced ? 'instant' : 'smooth' });
                  }}
                  initial={{ height: 0, opacity: 0, overflow: 'hidden' }}
                  animate={{ height: 'auto', opacity: 1, transitionEnd: { overflow: inset ? 'visible' : 'hidden' } }}
                  exit={{ height: 0, opacity: 0, overflow: 'hidden' }}
                  transition={reduced ? { duration: 0 } : {
                    height: { type: 'spring', stiffness: 440, damping: 35 },
                    opacity: { duration: 0.16 },
                  }}
                >
                  <div
                    style={{
                      padding: inset ? 0 : '0 15px 13px',
                      fontSize: 12.8,
                      lineHeight: 1.58,
                      color: 'var(--roppo-muted, #5E5E68)',
                    }}
                  >
                    {item.content}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        );
      })}
    </div>
  );
};

/* ============================================================================
 * 15. RoppoBadge — Status Pills with Optional Live Breathing Dot
 * ========================================================================== */
export const RoppoBadge: React.FC<{
  tone?: 'neutral' | 'running' | 'blue' | 'amber' | 'danger' | 'ink';
  dot?: boolean;
  children: React.ReactNode;
}> = ({ tone = 'neutral', dot = false, children }) => {
  const styles = {
    neutral: { bg: 'var(--workspace-control-hover, #F3F3F5)', color: 'var(--workspace-subtle, #52525B)', dotColor: 'var(--workspace-subtle, #8E8E96)' },
    running: { bg: 'var(--workspace-success-bg, #ECFDF3)', color: 'var(--workspace-success, #15803D)', dotColor: '#22C55E' },
    blue: { bg: 'var(--workspace-info-bg, #EFF6FF)', color: 'var(--workspace-info, #1D6FE2)', dotColor: '#248BF5' },
    amber: { bg: 'var(--workspace-warning-bg, #FFFBEB)', color: 'var(--workspace-warning, #B45309)', dotColor: '#F59E0B' },
    danger: { bg: 'var(--workspace-danger-bg, #FFF1F2)', color: 'var(--workspace-danger, #BE123C)', dotColor: '#FA3348' },
    ink: { bg: '#18181B', color: '#FFFFFF', dotColor: '#4ADE80' },
  }[tone];

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5.5,
        minHeight: 24,
        padding: '0 9.5px',
        borderRadius: 999,
        background: styles.bg,
        color: styles.color,
        fontSize: 11.8,
        fontWeight: 500,
      }}
    >
      {dot && (
        <motion.span
          animate={
            tone === 'running' || tone === 'ink'
              ? { scale: [1, 1.3, 1], opacity: [0.75, 1, 0.75] }
              : undefined
          }
          transition={{ duration: 1.8, repeat: Infinity, ease: 'easeInOut' }}
          style={{
            width: 6,
            height: 6,
            borderRadius: 999,
            background: styles.dotColor,
            display: 'block',
          }}
        />
      )}
      {children}
    </span>
  );
};
