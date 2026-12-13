import { useUiText } from '../live/interfaceText';
import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Clock, FileText, X } from 'lucide-react';
import { BotProfile } from '../data/bots';
import { RoppoBotState } from '../engine/roppo-player.js';
import { BlobMascot, type MascotVariant } from './BlobMascot';
import { RoppoPalette } from './RoppoPalette';
import { ROPPO_SPRING_SNAPPY } from './ui/RoppoPrimitives';

interface CompanionPopoverProps {
  open: boolean;
  onClose: () => void;
  bot: BotProfile;
  botState: RoppoBotState;
  onToggleRoutine: (botId: string, routineId: string) => void;
  onChangeVariant: (botId: string, variant: MascotVariant) => void;
  onRequestRenameConversation: () => void;
  onOpenComputer: () => void;
}

export const CompanionPopover: React.FC<CompanionPopoverProps> = ({
  open,
  onClose,
  bot,
  botState,
  onToggleRoutine,
  onChangeVariant,
  onRequestRenameConversation,
  onOpenComputer,
}) => {
  const ui = useUiText();
  const [subTab, setSubTab] = useState<'activity' | 'knowledge'>('activity');
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) setSubTab('activity');
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        e.target instanceof Node &&
        cardRef.current &&
        !cardRef.current.contains(e.target) &&
        !(e.target instanceof Element && e.target.closest('[data-top-roppo-trigger]'))
      ) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          ref={cardRef}
          key="top-companion-popover"
          initial={{ opacity: 0, y: -10, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -8, scale: 0.97 }}
          transition={ROPPO_SPRING_SNAPPY}
          style={{
            position: 'absolute',
            top: 116,
            left: 'max(8px, calc(50% - 154px))',
            width: 308,
            maxWidth: 'calc(100% - 16px)',
            maxHeight: 'calc(100dvh - 128px)',
            overflowY: 'auto',
            background: 'var(--workspace-control, rgba(255, 255, 255, 0.97))',
            backdropFilter: 'blur(22px)',
            WebkitBackdropFilter: 'blur(22px)',
            border: '1px solid var(--border-card)',
            borderRadius: 22,
            boxShadow:
              '0 22px 54px rgba(0, 0, 0, 0.12), 0 2px 8px rgba(0, 0, 0, 0.04)',
            padding: '12px 16px 18px',
            zIndex: 75,
          }}
          className="clean-scroll roppo-appearance-panel"
        >
          {/* Close button */}
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <motion.button
              type="button"
              whileHover={{ backgroundColor: 'var(--workspace-control-hover, #F3F3F5)', color: 'var(--workspace-control-ink, #18181B)' }}
              whileTap={{ scale: 0.92 }}
              aria-label={ui('关闭')}
              onClick={onClose}
              style={{
                width: 26,
                height: 26,
                borderRadius: 999,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--text-secondary)',
              }}
            >
              <X size={15} />
            </motion.button>
          </div>

          {/* Living 3D Roppo Hero */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              paddingBottom: 16,
            }}
          >
            <BlobMascot
              variant={bot.variant}
              size={74}
              state={botState}
              enableClickPoke
            />
            <button
              type="button"
              className="roppo-name"
              title={bot.name}
              aria-label={ui('重命名会话')}
              disabled={bot.id === 'new'}
              onClick={onRequestRenameConversation}
              style={{
                marginTop: 11,
                width: '100%',
                maxWidth: 220,
                textAlign: 'center',
                fontSize: 16,
                fontWeight: 600,
                color: 'var(--text-primary)',
                padding: '4px 10px',
                borderRadius: 10,
              }}
            >
              {bot.name}
            </button>

            <div
              style={{
                marginTop: 10,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              {(
                [
                  { key: 'activity', label: '动态' },
                  { key: 'knowledge', label: '资料库' },
                ] as const
              ).map((t) => {
                const active = subTab === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setSubTab(t.key)}
                    style={{
                      position: 'relative',
                      padding: '4.5px 12px',
                      borderRadius: 999,
                      fontSize: 12.2,
                      fontWeight: active ? 600 : 500,
                      color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                    }}
                  >
                    {active && (
                      <motion.span
                        layoutId="top-companion-tab-pill"
                        transition={{
                          type: 'spring',
                          stiffness: 480,
                          damping: 34,
                        }}
                        style={{
                          position: 'absolute',
                          inset: 0,
                          borderRadius: 999,
                          background: 'var(--workspace-control-hover, #EFEFF1)',
                          zIndex: 0,
                        }}
                      />
                    )}
                    <span style={{ position: 'relative', zIndex: 1 }}>
                      {ui(t.label)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {subTab === 'activity' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <RoppoPalette variant={bot.variant} onChange={variant => onChangeVariant(bot.id, variant)} />

              {/* 例行任务 */}
              {bot.routines.length > 0 && <section>
                <div
                  style={{
                    fontSize: 11.4,
                    color: 'var(--text-secondary)',
                    marginBottom: 7,
                    paddingLeft: 2,
                  }}
                >
                  {ui('例行任务')}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {bot.routines.map((routine) => (
                    <div
                      key={routine.id}
                      style={{
                        border: '1px solid var(--border-card)',
                        borderRadius: 14,
                        padding: '10px 12px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        background: 'var(--workspace-control, #FFFFFF)',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 9,
                          minWidth: 0,
                        }}
                      >
                        <Clock
                          size={14.5}
                          color="var(--workspace-subtle, #A0A0A8)"
                          style={{ flexShrink: 0 }}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: 12.4,
                              fontWeight: 500,
                              color: 'var(--text-primary)',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {routine.title}
                          </div>
                          <div
                            style={{
                              fontSize: 11.2,
                              marginTop: 2,
                              color: routine.enabled ? 'var(--workspace-success, #16A34A)' : 'var(--text-secondary)',
                            }}
                          >
                            {routine.enabled
                              ? routine.scheduleHint || ui('运行中')
                              : ui('已暂停')}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onToggleRoutine(bot.id, routine.id)}
                        style={{
                          width: 34,
                          height: 20,
                          borderRadius: 999,
                          padding: 2,
                          background: routine.enabled ? 'var(--bg-user-bubble)' : 'var(--workspace-border, #E6E6EB)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: routine.enabled
                            ? 'flex-end'
                            : 'flex-start',
                          flexShrink: 0,
                        }}
                      >
                        <motion.span
                          layout
                          transition={{
                            type: 'spring',
                            stiffness: 560,
                            damping: 32,
                          }}
                          style={{
                            width: 16,
                            height: 16,
                            borderRadius: 999,
                            background: '#FFFFFF',
                            boxShadow: '0 1px 3px rgba(0,0,0,0.16)',
                          }}
                        />
                      </button>
                    </div>
                  ))}
                </div>
              </section>}

              {/* 电脑 */}
              <section>
                <div
                  style={{
                    fontSize: 11.4,
                    color: 'var(--text-secondary)',
                    marginBottom: 7,
                    paddingLeft: 2,
                  }}
                >
                  {ui('电脑')}
                </div>
                <motion.button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenComputer();
                  }}
                  whileHover={{ y: -1, borderColor: 'var(--workspace-border-strong, #DFDFE6)' }}
                  whileTap={{ scale: 0.985 }}
                  style={{
                    width: '100%',
                    border: '1px solid var(--border-card)',
                    borderRadius: 14,
                    padding: '10px 12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    background: 'var(--workspace-control, #FFFFFF)',
                    textAlign: 'left',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        display: 'flex',
                        gap: 4,
                        whiteSpace: 'nowrap',
                        fontSize: 12.5,
                        fontWeight: 500,
                        color: 'var(--text-primary)',
                      }}
                    >
                      <span className="roppo-name" title={bot.name}>{bot.name}</span>
                      <span>· {ui('电脑')}</span>
                    </div>
                    <div
                      style={{
                        fontSize: 11.4,
                        marginTop: 2,
                        color:
                          bot.computerStatus === 'running'
                            ? '#22C55E'
                            : 'var(--text-secondary)',
                      }}
                    >
                      {ui(bot.computerStatus === 'running' ? '运行中' : '休眠中')}
                    </div>
                  </div>
                  <div
                    style={{
                      width: 54,
                      height: 34,
                      flexShrink: 0,
                      borderRadius: 7,
                      background:
                        'linear-gradient(135deg, #d7d8dc 0%, #b5b7bd 52%, #e3e4e8 100%)',
                      border: '1px solid rgba(0,0,0,0.06)',
                    }}
                  />
                </motion.button>
              </section>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {bot.knowledge.map((item) => (
                <div
                  key={item.id}
                  style={{
                    border: '1px solid var(--border-card)',
                    borderRadius: 14,
                    padding: '10px 12px',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 9,
                  }}
                >
                  <FileText
                    size={14}
                    color="var(--workspace-subtle, #8E8E96)"
                    style={{ marginTop: 2, flexShrink: 0 }}
                  />
                  <div style={{ flex: 1 }}>
                    <div
                      style={{
                        fontSize: 12.4,
                        fontWeight: 500,
                        color: 'var(--text-primary)',
                      }}
                    >
                      {item.title}
                    </div>
                    <div
                      style={{
                        marginTop: 4,
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 11.2,
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <span>{item.meta}</span>
                      <span
                        style={{
                          padding: '1px 6px',
                          borderRadius: 6,
                          background: 'var(--workspace-control-hover, #F4F4F6)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {item.tag}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
};
