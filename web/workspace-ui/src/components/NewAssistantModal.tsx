import { useUiText } from '../live/interfaceText';
import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import { agentDisplayName } from '../data/bots';
import { DirectProject } from '../data/harness';
import { BlobMascot, type MascotVariant } from './BlobMascot';
import { RoppoPalette } from './RoppoPalette';
import { ROPPO_SPRING_SNAPPY } from './ui/RoppoPrimitives';

interface NewAssistantModalProps {
  open: boolean;
  project: DirectProject | null;
  defaultVariant?: MascotVariant;
  onClose: () => void;
  onCreate: (options: { name: string; variant: MascotVariant }) => void;
}

export const NewAssistantModal: React.FC<NewAssistantModalProps> = ({
  open,
  project,
  defaultVariant = 'slack-manager',
  onClose,
  onCreate,
}) => {
  const ui = useUiText();
  const [name, setName] = useState(agentDisplayName);
  const [variant, setVariant] = useState<MascotVariant>(defaultVariant);

  useEffect(() => {
    if (!open) return;
    setName(agentDisplayName);
    setVariant(defaultVariant);
  }, [open, project, defaultVariant]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const submit = () => {
    onCreate({ name: name.trim() || agentDisplayName, variant });
    onClose();
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' }}
          transition={{ duration: 0.16 }}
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
            zIndex: 120,
            padding: 24,
          }}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={ROPPO_SPRING_SNAPPY}
            className="roppo-appearance-panel"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 380,
              maxHeight: 'calc(100dvh - 48px)',
              overflowY: 'auto',
              background: 'var(--workspace-control, #FFFFFF)',
              borderRadius: 22,
              border: '1px solid rgba(0,0,0,0.08)',
              boxShadow: '0 24px 64px rgba(0,0,0,0.14)',
              padding: '16px 18px 18px',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>
                {ui('新建助理')}
              </div>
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

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                marginTop: 6,
              }}
            >
              <BlobMascot variant={variant} size={76} state="idle" enableClickPoke />
              <input
                autoFocus
                value={name}
                maxLength={24}
                aria-label={ui('会话名称')}
                title={ui('会话名称')}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submit();
                }}
                style={{
                  marginTop: 10,
                  width: '100%',
                  maxWidth: 240,
                  textAlign: 'center',
                  fontSize: 15,
                  fontWeight: 600,
                  color: 'var(--text-primary)',
                  padding: '6px 12px',
                  borderRadius: 11,
                  border: '1px solid var(--border-card)',
                  background: 'var(--workspace-control-hover, #FAFAFC)',
                  outline: 'none',
                }}
              />
              {project && (
                <div
                  style={{
                    marginTop: 6,
                    fontSize: 11.4,
                    color: 'var(--text-secondary)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    maxWidth: '100%',
                  }}
                >
                  {project.cwd} · {project.branch}
                </div>
              )}
            </div>

            <div style={{ marginTop: 16 }}>
              <RoppoPalette variant={variant} onChange={setVariant} />
            </div>

            <div
              style={{
                marginTop: 18,
                display: 'flex',
                justifyContent: 'flex-end',
                gap: 8,
              }}
            >
              <motion.button
                type="button"
                whileTap={{ scale: 0.97 }}
                onClick={onClose}
                style={{
                  height: 32,
                  padding: '0 14px',
                  borderRadius: 999,
                  background: 'var(--workspace-control-hover, #F4F4F6)',
                  fontSize: 12.6,
                  fontWeight: 500,
                  color: 'var(--text-primary)',
                }}
              >
                {ui('取消')}
              </motion.button>
              <motion.button
                type="button"
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.97 }}
                onClick={submit}
                style={{
                  height: 32,
                  padding: '0 16px',
                  borderRadius: 999,
                  background: 'var(--text-primary)',
                  fontSize: 12.6,
                  fontWeight: 600,
                  color: 'var(--bg-canvas)',
                }}
              >
                {ui('创建')}
              </motion.button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
