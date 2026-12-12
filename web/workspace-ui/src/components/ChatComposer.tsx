import { useLayoutEffect, useRef, type ComponentPropsWithoutRef, type RefObject } from 'react';
import { motion } from 'framer-motion';
import { ArrowUp, Square } from 'lucide-react';
import { modifierEnterLabel, type SendShortcut } from '../../../shared/send-shortcut';
import './chat-composer.css';

export function isComposerSend(event: React.KeyboardEvent<HTMLTextAreaElement>, shortcut: SendShortcut) {
  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return false;
  return shortcut === 'enter' ? !event.shiftKey : event.metaKey || event.ctrlKey;
}

export function ChatComposerInput({ inputRef, value, ...props }: ComponentPropsWithoutRef<'textarea'> & {
  inputRef?: RefObject<HTMLTextAreaElement>;
}) {
  const localRef = useRef<HTMLTextAreaElement>(null);
  const ref = inputRef ?? localRef;
  useLayoutEffect(() => {
    const input = ref.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = value ? `${Math.min(input.scrollHeight, 136)}px` : '24px';
  }, [ref, value]);

  return <textarea {...props} className="chat-composer-input" ref={ref} rows={1} value={value} />;
}

export function ChatComposerSend({ disabled, shortcut, onSend, onStop }: {
  disabled: boolean;
  shortcut: SendShortcut;
  onSend: () => void;
  onStop?: () => void;
}) {
  const label = onStop ? '终止当前生成' : '发送消息';
  return (
    <motion.button
      className="chat-composer-send"
      type="button"
      aria-label={label}
      disabled={!onStop && disabled}
      whileHover={onStop || !disabled ? { scale: 1.05 } : undefined}
      whileTap={{ scale: 0.92 }}
      onClick={onStop ?? onSend}
      title={onStop ? label : disabled ? '输入内容后可发送'
        : label + ' · ' + (shortcut === 'enter' ? 'Enter' : modifierEnterLabel)}
    >
      {onStop ? <Square size={12} fill="currentColor" /> : <ArrowUp size={16} strokeWidth={2.2} />}
    </motion.button>
  );
}
