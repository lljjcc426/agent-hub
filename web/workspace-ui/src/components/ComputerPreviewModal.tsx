import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Power, Terminal, Wifi, X } from 'lucide-react';
import { BotProfile } from '../data/bots';
import { BlobMascot } from './BlobMascot';

interface ComputerPreviewModalProps {
  bot: BotProfile | null;
  onClose: () => void;
  onTogglePower: (botId: string) => void;
}

export const ComputerPreviewModal: React.FC<ComputerPreviewModalProps> = ({
  bot,
  onClose,
  onTogglePower,
}) => {
  React.useEffect(() => {
    if (!bot) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [bot, onClose]);

  return (
    <AnimatePresence>
      {bot && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' }}
          transition={{ duration: 0.18 }}
          onClick={onClose}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 15, 18, 0.24)',
            backdropFilter: 'blur(6px)',
            WebkitBackdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 100,
            padding: 24,
          }}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{
              type: 'spring',
              stiffness: 450,
              damping: 32,
              mass: 0.8,
            }}
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 560,
              background: 'var(--workspace-control, #FFFFFF)',
              borderRadius: 22,
              border: '1px solid rgba(0,0,0,0.08)',
              boxShadow: '0 24px 64px rgba(0,0,0,0.14)',
              overflow: 'hidden',
            }}
          >
            {/* Header */}
            <div
              style={{
                padding: '14px 18px',
                borderBottom: '1px solid var(--workspace-border, #EFEFF2)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <BlobMascot
                  variant={bot.variant}
                  size={24}
                  interactive={false}
                />
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      display: 'flex',
                      gap: 4,
                      whiteSpace: 'nowrap',
                      fontSize: 13.5,
                      fontWeight: 600,
                      color: 'var(--workspace-control-ink, #161618)',
                    }}
                  >
                    <span className="roppo-name" title={bot.name}>{bot.name}</span>
                    <span>的云端电脑</span>
                  </div>
                  <div
                    style={{
                      fontSize: 11.5,
                      color:
                        bot.computerStatus === 'running'
                          ? 'var(--workspace-success, #16A34A)'
                          : 'var(--workspace-subtle, #8E8E96)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                    }}
                  >
                    <Wifi size={11} />
                    <span>
                      {bot.computerStatus === 'running'
                        ? '运行中 · 按需唤醒零空转'
                        : '已休眠 · 收到事件自动唤醒'}
                    </span>
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                <motion.button
                  whileHover={{ scale: 1.04 }}
                  whileTap={{ scale: 0.95 }}
                  onClick={() => onTogglePower(bot.id)}
                  style={{
                    padding: '5px 11px',
                    borderRadius: 999,
                    background: 'var(--workspace-control-hover, #F4F4F6)',
                    fontSize: 12,
                    fontWeight: 500,
                    color: 'var(--workspace-control-ink, #2C2C32)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                  }}
                >
                  <Power size={12.5} />
                  <span>
                    {bot.computerStatus === 'running' ? '休眠沙盒' : '唤醒沙盒'}
                  </span>
                </motion.button>

                <motion.button
                  whileHover={{ scale: 1.08, backgroundColor: 'var(--workspace-control-hover, #F3F3F5)' }}
                  whileTap={{ scale: 0.92 }}
                  onClick={onClose}
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 999,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: 'var(--workspace-subtle, #5E5E66)',
                  }}
                >
                  <X size={16} />
                </motion.button>
              </div>
            </div>

            {/* Simulated Crisp Sandbox Screen */}
            <div style={{ padding: 16, background: 'var(--workspace-control-hover, #F7F7F9)' }}>
              <div
                style={{
                  borderRadius: 14,
                  background: '#141417',
                  color: '#E5E5EA',
                  padding: '14px 16px',
                  fontFamily:
                    "'SF Mono', ui-monospace, Menlo, Monaco, Consolas, monospace",
                  fontSize: 12,
                  lineHeight: 1.65,
                  minHeight: 190,
                  boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.06)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    color: '#8E8E98',
                    marginBottom: 10,
                    paddingBottom: 8,
                    borderBottom: '1px solid rgba(255,255,255,0.08)',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Terminal size={13} />
                    {bot.computerTask}
                  </span>
                  <span>0.00 tok/min (idle)</span>
                </div>

                {bot.computerStatus === 'running' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ color: '#9CA3AF' }}>
                      $ agent-daemon status --bot "{bot.id}"
                    </div>
                    <div style={{ color: '#4ADE80' }}>
                      ✓ Event trigger armed: wake only on explicit match
                    </div>
                    {bot.id === 'slack-manager' ? (
                      <>
                        <div>
                          • channel: <span style={{ color: '#60A5FA' }}>#ai开发小分队</span>
                        </div>
                        <div>
                          • actor_filter: <span style={{ color: '#FBBF24' }}>@luongtueb85 (Lương Tú / muelsyse)</span>
                        </div>
                        <div>
                          • wake_condition: <span style={{ color: '#F472B6' }}>mention == "@manager"</span> (reply in same thread)
                        </div>
                        <div style={{ color: '#6B7280', marginTop: 6 }}>
                          [waiting for matching webhook event — zero background token burn]
                        </div>
                      </>
                    ) : (
                      <>
                        <div>
                          • routines: {bot.routines.filter((r) => r.enabled).length} active /{' '}
                          {bot.routines.length} configured
                        </div>
                        <div style={{ color: '#6B7280', marginTop: 6 }}>
                          [sandbox warm & ready — awaiting next scheduled or @mention wake]
                        </div>
                      </>
                    )}
                  </div>
                ) : (
                  <div
                    style={{
                      height: 120,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: 'var(--workspace-subtle, #6E6E77)',
                    }}
                  >
                    沙盒电脑处于深度休眠状态，有新指令时将在 180ms 内恢复快照。
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
