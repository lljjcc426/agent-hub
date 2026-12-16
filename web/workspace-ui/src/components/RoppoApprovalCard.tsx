import React, { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ChevronDown, RotateCcw, ShieldAlert, X } from 'lucide-react';
import { ROPPO_SPRING_GLIDE, ROPPO_SPRING_SNAPPY, RoppoBadge, RoppoButton } from './ui/RoppoPrimitives';

export const RoppoApprovalCard: React.FC<{
  title: string;
  command: string;
  scope: string;
  onDecision?: (decision: 'allow' | 'always' | 'deny') => void | Promise<boolean>;
  onceOnly?: boolean;
  blocked?: boolean;
}> = ({
  title,
  command,
  scope,
  onDecision,
  onceOnly = false,
  blocked = false,
}) => {
  const [decision, setDecision] = useState<'pending' | 'allow' | 'always' | 'deny'>(
    'pending'
  );
  const [showDetail, setShowDetail] = useState(false);

  const [saving, setSaving] = useState(false);
  const choose = async (value: 'allow' | 'always' | 'deny') => {
    if (saving || (blocked && value !== 'deny') || (onceOnly && value === 'always')) return;
    setSaving(true);
    try {
      if (await onDecision?.(value) !== false) setDecision(value);
    } finally {
      setSaving(false);
    }
  };

  return (
    <motion.div
      layout
      transition={{ layout: ROPPO_SPRING_GLIDE }}
      style={{
        width: '100%',
        maxWidth: 516,
        background: 'var(--workspace-control, #FFFFFF)',
        border: '1px solid var(--workspace-border, #EAEAEF)',
        borderRadius: 18,
        padding: decision === 'pending' ? '14px 16px' : '10px 14px',
        boxShadow: 'var(--shadow-card)',
        overflow: 'hidden',
      }}
    >
      <AnimatePresence mode="wait" initial={false}>
        {decision === 'pending' ? (
          <motion.div
            key="pending"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            style={{ display: 'flex', flexDirection: 'column', gap: 11 }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: 8,
                    background: 'var(--workspace-warning-bg, #FFFBEB)',
                    color: 'var(--workspace-warning, #D97706)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <ShieldAlert size={13.5} />
                </span>
                <span
                  style={{ fontSize: 13.2, fontWeight: 600, color: 'var(--workspace-control-ink, #161618)' }}
                >
                  {title}
                </span>
              </div>
              <RoppoBadge tone="amber">需授权</RoppoBadge>
            </div>

            <div
              style={{
                padding: '8px 10px',
                borderRadius: 11,
                background: 'var(--workspace-control-hover, #F7F7F9)',
                fontFamily: 'SF Mono, ui-monospace, monospace',
                fontSize: 11.5,
                color: 'var(--workspace-control-ink, #27272C)',
                lineHeight: 1.5,
                overflowWrap: 'anywhere',
                whiteSpace: 'pre-wrap',
                maxHeight: 280,
                overflowY: 'auto',
              }}
            >
              {onceOnly ? command : '$ ' + command}
            </div>
            {blocked && <span role="alert">操作详情不完整，暂时无法允许。</span>}

            <button
              type="button"
              onClick={() => setShowDetail((s) => !s)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 11.8,
                color: 'var(--workspace-subtle, #787880)',
                alignSelf: 'flex-start',
              }}
            >
              <span>权限边界说明</span>
              <motion.span
                animate={{ rotate: showDetail ? 180 : 0 }}
                style={{ display: 'inline-flex' }}
              >
                <ChevronDown size={12.5} />
              </motion.span>
            </button>

            <AnimatePresence initial={false}>
              {showDetail && (
                <motion.p
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  style={{
                    fontSize: 12,
                    color: 'var(--workspace-subtle, #63636B)',
                    lineHeight: 1.5,
                    overflow: 'hidden',
                  }}
                >
                  {scope}
                </motion.p>
              )}
            </AnimatePresence>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, paddingTop: 2 }}>
              <RoppoButton
                size="sm"
                variant="primary"
                disabled={saving || blocked}
                onClick={() => void choose('allow')}
              >
                允许一次
              </RoppoButton>
              <RoppoButton
                size="sm"
                variant="secondary"
                disabled={saving || blocked || onceOnly}
                onClick={() => void choose('always')}
              >
                本会话始终允许
              </RoppoButton>
              <RoppoButton
                size="sm"
                variant="ghost"
                disabled={saving}
                onClick={() => void choose('deny')}
              >
                拒绝
              </RoppoButton>
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="resolved"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={ROPPO_SPRING_SNAPPY}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: 999,
                  background: decision === 'deny' ? 'var(--workspace-danger-bg, #FFF1F2)' : 'var(--workspace-success-bg, #ECFDF3)',
                  color: decision === 'deny' ? 'var(--workspace-danger, #E11D48)' : 'var(--workspace-success, #16A34A)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {decision === 'deny' ? (
                  <X size={12} strokeWidth={2.4} />
                ) : (
                  <Check size={12} strokeWidth={2.5} />
                )}
              </span>
              <span style={{ fontSize: 12.6, fontWeight: 500, color: 'var(--workspace-control-ink, #18181B)' }}>
                {decision === 'allow' && '已授权执行一次'}
                {decision === 'always' && '已授权（本会话免确认）'}
                {decision === 'deny' && '已拒绝该指令执行'}
              </span>
              <span
                style={{
                  fontSize: 11.5,
                  color: 'var(--workspace-subtle, #8E8E96)',
                }}
              >
                · {title}
              </span>
            </div>

            <motion.button
              type="button"
              whileTap={{ scale: 0.92 }}
              onClick={() => setDecision('pending')}
              style={{
                fontSize: 11.3,
                color: 'var(--workspace-subtle, #8E8E96)',
                background: 'var(--workspace-control-hover, #F4F4F6)',
                padding: '2.5px 8px',
                borderRadius: 999,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <RotateCcw size={10.5} />
              <span>重审</span>
            </motion.button>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
};
