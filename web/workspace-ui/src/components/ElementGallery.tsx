import { useInterfacePreferences } from '../live/interfacePreferences';
import { useUiText } from '../live/interfaceText';
import React, { useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowUp,
  CalendarClock,
  FolderOpen,
  LayoutGrid,
  Plug,
  Plus,
  Settings,
  Sparkles,
  SquarePen,
  X,
} from 'lucide-react';
import { InlineChoiceCardData } from '../data/bots';
import { RoppoBotState } from '../engine/roppo-player.js';
import {
  BlobMascot,
  MASCOT_SKIN_OPTIONS,
  MascotVariant,
} from './BlobMascot';
import { InlineChoiceCard } from './InlineChoiceCard';
import { RoppoApprovalCard } from './agent/RoppoAgentExecutionUnits';
import {
  PreservedProcessEntry,
  ThinkingActivityCard,
} from './preserved/ThinkingActivityCard';
import { RoppoActions, RoppoPalette } from './RoppoPalette';
import type { Gesture } from './roppo-gestures';

interface ElementGalleryProps {
  open: boolean;
  onClose: () => void;
}

const STATES: Array<{ state: RoppoBotState; label: string }> = [
  { state: 'idle', label: '待机' },
  { state: 'listening', label: '倾听 · 点头' },
  { state: 'reading', label: '阅读 · 扫读' },
  { state: 'working', label: '工作 · 笔记本' },
  { state: 'searching', label: '检索 · 文档放大镜' },
  { state: 'thinking', label: '思考 · 信号点' },
  { state: 'orbit', label: '等待 · 轨道环' },
  { state: 'sleeping', label: '休眠 · zZ' },
  { state: 'happy', label: '开心 · 月牙眼' },
  { state: 'failed', label: '失败 · 螺旋眼' },
];

const SIZES = [18, 22, 33, 48, 74];

const SAMPLE_ENTRIES: PreservedProcessEntry[] = [
  {
    key: 'c1',
    kind: 'commentary',
    text: '先把 #ai开发小分队 里点名我的消息捞出来，再决定要不要回。',
  },
  {
    key: 't1',
    kind: 'tool',
    actorLabel: 'Slack 经理',
    call: {
      id: 't1',
      name: 'slack.search',
      kind: 'tool',
      state: 'completed',
      target: '#ai开发小分队',
      trace: { kind: 'search', label: '命中 3 条 @manager 消息' },
    },
  },
  {
    key: 't2',
    kind: 'tool',
    actorLabel: 'Harness 审核',
    call: {
      id: 't2',
      name: 'git.diff',
      kind: 'tool',
      state: 'running',
      target: 'src/transport/reconnect.ts',
      trace: { kind: 'read', label: '读取 84–102 行' },
    },
  },
  {
    key: 'a1',
    kind: 'agents',
    agents: [
      { id: 'a1', name: 'Roppo' },
      { id: 'a2', name: 'Slack 经理', skinIndex: 1 },
      { id: 'a3', name: 'Harness 审核', skinIndex: 2 },
    ],
  },
];

const SAMPLE_CHOICE: InlineChoiceCardData = {
  id: 'gallery-choice',
  question: '先推进哪一步？',
  selectedKey: null,
  options: [
    {
      key: 'A',
      label: '先修断线重连',
      description: '影响面最大，改动集中在 reconnect.ts',
      followUpBubbles: [],
    },
    {
      key: 'B',
      label: '先补回归测试',
      description: '风险更可控，但修复合并会延后',
      followUpBubbles: [],
    },
  ],
};

const Section: React.FC<{ title: string; hint?: string; children: React.ReactNode }> = ({
  title,
  hint,
  children,
}) => (
  <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <div>
      <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--workspace-control-ink, #161618)' }}>
        {title}
      </div>
      {hint && (
        <div style={{ fontSize: 11.6, color: 'var(--workspace-subtle, #8E8E96)', marginTop: 2 }}>
          {hint}
        </div>
      )}
    </div>
    {children}
  </section>
);

const Cell: React.FC<{ label?: string; children: React.ReactNode }> = ({
  label,
  children,
}) => (
  <div
    style={{
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      gap: 7,
      padding: '12px 14px',
      borderRadius: 14,
      border: '1px solid var(--workspace-border, #EFEFF2)',
      background: 'var(--workspace-control, #FFFFFF)',
    }}
  >
    {children}
    {label && (
      <span style={{ fontSize: 11.2, color: 'var(--workspace-subtle, #8E8E96)' }}>{label}</span>
    )}
  </div>
);

const Row: React.FC<{ children: React.ReactNode; gap?: number }> = ({
  children,
  gap = 10,
}) => (
  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap }}>
    {children}
  </div>
);

export const ElementGallery: React.FC<ElementGalleryProps> = ({
  open,
  onClose,
}) => {
  const ui = useUiText();
  const english = useInterfacePreferences().language === 'en';
  const play = useRef<(kind: Gesture) => void>(null);
  const [preview, setPreview] = useState<MascotVariant>('iris');
  const [pillOpen, setPillOpen] = useState(false);
  const [choice, setChoice] = useState(SAMPLE_CHOICE);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' }}
          transition={{ duration: 0.16 }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 140,
            background: 'var(--workspace-control-hover, #F7F7F9)',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '14px 20px',
              borderBottom: '1px solid var(--workspace-border, #E8E8EC)',
              background: 'var(--workspace-control, #FFFFFF)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <LayoutGrid size={15} color="var(--workspace-subtle, #52525B)" />
              <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--workspace-control-ink, #161618)' }}>
                元素总览
              </span>
              <span style={{ fontSize: 11.6, color: 'var(--workspace-subtle, #8E8E96)' }}>
                所有小 Roppo 与界面元素同屏对比
              </span>
            </div>
            <motion.button
              type="button"
              whileHover={{ backgroundColor: 'var(--workspace-control-hover, #F3F3F5)', color: 'var(--workspace-control-ink, #18181B)' }}
              whileTap={{ scale: 0.92 }}
              onClick={onClose}
              title="关闭"
              style={{
                width: 28,
                height: 28,
                borderRadius: 999,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--workspace-subtle, #5E5E66)',
              }}
            >
              <X size={16} />
            </motion.button>
          </div>

          <div
            className="clean-scroll"
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: '22px 24px 40px',
              display: 'flex',
              flexDirection: 'column',
              gap: 30,
            }}
          >
            <Section title={ui('小 Roppo · 互动预览')} hint={ui('在这里试试颜色和动作，不会更改助理设置')}>
              <div className="roppo-gallery-controls">
                <BlobMascot variant={preview} size={124} state="idle" playRef={play} enableClickPoke />
                <div style={{ width: 282, maxWidth: '100%' }}>
                  <RoppoPalette variant={preview} onChange={setPreview} />
                </div>
                <div style={{ width: 282, maxWidth: '100%' }}>
                  <RoppoActions onPlay={kind => play.current?.(kind)} />
                </div>
              </div>
            </Section>

            <Section title={ui('小 Roppo · 颜色')}>
              <div className="roppo-gallery-colors">
                {MASCOT_SKIN_OPTIONS.map((skin) => (
                  <Cell key={skin.variant} label={english ? skin.english : skin.label}>
                    <BlobMascot variant={skin.variant} size={68} state="idle" interactive={false} animated={false} />
                  </Cell>
                ))}
              </div>
            </Section>

            <Section title="小 Roppo · 状态与道具" hint="每个状态对应的道具与眼神">
              <Row gap={12}>
                {STATES.map((s) => (
                  <Cell key={s.state} label={s.label}>
                    <BlobMascot
                      variant="slack-manager"
                      size={56}
                      state={s.state}
                    />
                  </Cell>
                ))}
              </Row>
            </Section>

            <Section title="小 Roppo · 尺寸" hint="18 / 22 / 33 / 48 / 74 px，容器内永不溢出">
              <Row gap={12}>
                {SIZES.map((size) => (
                  <Cell key={size} label={`${size}px`}>
                    <BlobMascot variant="alex" size={size} state="working" />
                  </Cell>
                ))}
              </Row>
            </Section>

            <Section title="群聊头像 · 草台班子" hint="静态、互相重叠的四只小 Roppo">
              <Row gap={12}>
                {[33, 48, 64, 96].map((size) => (
                  <Cell key={size} label={`${size}px`}>
                    <BlobMascot variant="grassroots-team" size={size} />
                  </Cell>
                ))}
              </Row>
            </Section>

            <Section title="顶部伴侣胶囊" hint="上：小 Roppo（圆形）· 下：名称（圆角矩形）">
              <Row gap={16}>
                <button
                  type="button"
                  onClick={() => setPillOpen((v) => !v)}
                  style={{
                    display: 'inline-flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                  }}
                >
                  <span
                    style={{
                      width: 64,
                      height: 64,
                      borderRadius: 999,
                      background: pillOpen ? 'var(--workspace-border, #ECECEE)' : 'var(--workspace-control-hover, #F5F5F7)',
                      border: '1px solid rgba(0,0,0,0.05)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      overflow: 'hidden',
                    }}
                  >
                    <BlobMascot variant="slack-manager" size={44} />
                  </span>
                  <span
                    style={{
                      marginTop: -9,
                      position: 'relative',
                      zIndex: 1,
                      padding: '5px 15px',
                      borderRadius: 12,
                      background: pillOpen ? 'var(--workspace-border, #ECECEE)' : 'var(--workspace-control-hover, #F5F5F7)',
                      border: '1px solid rgba(0,0,0,0.05)',
                      boxShadow: '0 4px 14px rgba(0,0,0,0.06)',
                      fontSize: 15,
                      fontWeight: 600,
                      color: 'var(--workspace-control-ink, #161618)',
                    }}
                  >
                    Slack 经理
                  </span>
                </button>
                <Cell label="群聊标题（无头像）">
                  <div
                    style={{
                      padding: '6px 16px',
                      borderRadius: 12,
                      background: 'var(--workspace-control-hover, #F5F5F7)',
                      border: '1px solid rgba(0,0,0,0.05)',
                      fontSize: 15,
                      fontWeight: 600,
                      color: 'var(--workspace-control-ink, #161618)',
                    }}
                  >
                    草台班子
                  </div>
                </Cell>
                <Cell label="侧栏顶部块">
                  <div
                    style={{
                      width: 86,
                      padding: '10px 8px 8px',
                      borderRadius: 18,
                      background: 'var(--workspace-border, #E9E9EB)',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 5,
                    }}
                  >
                    <BlobMascot variant="alex" size={48} state="idle" />
                    <span
                      style={{
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: 'var(--workspace-control-ink, #1C1C1E)',
                        lineHeight: 1.2,
                      }}
                    >
                      Roppo
                    </span>
                  </div>
                </Cell>
                <Cell label="新建助理">
                  <div
                    style={{
                      width: 150,
                      height: 34,
                      borderRadius: 999,
                      background: 'var(--workspace-control, #FFFFFF)',
                      border: '1px solid rgba(0,0,0,0.065)',
                      boxShadow: '0 1px 3px rgba(0,0,0,0.025)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6,
                      fontSize: 12.6,
                      fontWeight: 550,
                      color: 'var(--workspace-control-ink, #18181B)',
                    }}
                  >
                    <SquarePen size={13.5} strokeWidth={1.9} />
                    <span>新建助理</span>
                  </div>
                </Cell>
                <Cell label="工具坞">
                  <div style={{ display: 'flex', gap: 4, color: 'var(--workspace-subtle, #6E6E76)' }}>
                    {[FolderOpen, CalendarClock, Sparkles, Plug, Settings].map(
                      (Icon, i) => (
                        <span
                          key={i}
                          style={{
                            width: 32,
                            height: 28,
                            borderRadius: 9,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <Icon size={14.5} strokeWidth={1.85} />
                        </span>
                      )
                    )}
                  </div>
                </Cell>
              </Row>
            </Section>

            <Section title="输入框工具条" hint="＋ / 模型 / 审批 / 用量环 / 发送">
              <div
                style={{
                  maxWidth: 648,
                  border: '1px solid var(--workspace-border, #E6E6EC)',
                  borderRadius: 18,
                  background: 'var(--workspace-control, #FFFFFF)',
                  padding: '10px 12px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 999,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: 'var(--workspace-subtle, #52525B)',
                    }}
                  >
                    <Plus size={17} />
                  </span>
                  <span
                    style={{
                      height: 28,
                      padding: '0 11px',
                      borderRadius: 999,
                      background: 'var(--workspace-control-hover, #F4F4F6)',
                      fontSize: 12.4,
                      fontWeight: 500,
                      color: 'var(--workspace-control-ink, #2C2C32)',
                      display: 'inline-flex',
                      alignItems: 'center',
                    }}
                  >
                    gpt-5.2-sol
                  </span>
                  <span
                    style={{
                      height: 28,
                      padding: '0 11px',
                      borderRadius: 999,
                      background: 'var(--workspace-control-hover, #F4F4F6)',
                      fontSize: 12.4,
                      fontWeight: 500,
                      color: 'var(--workspace-control-ink, #2C2C32)',
                      display: 'inline-flex',
                      alignItems: 'center',
                    }}
                  >
                    无需审批
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 999,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <svg viewBox="0 0 24 24" width={19} height={19}>
                      <circle
                        cx="12"
                        cy="12"
                        r="9"
                        fill="none"
                        stroke="var(--workspace-border, #E6E6EB)"
                        strokeWidth="2.6"
                      />
                      <circle
                        cx="12"
                        cy="12"
                        r="9"
                        fill="none"
                        stroke="var(--workspace-control-ink, #18181B)"
                        strokeWidth="2.6"
                        strokeLinecap="round"
                        strokeDasharray="35 57"
                        transform="rotate(-90 12 12)"
                      />
                    </svg>
                  </span>
                  <span
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 999,
                      background: 'var(--roppo-active, #18181B)',
                      color: 'var(--roppo-on-active, #FFFFFF)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <ArrowUp size={16} strokeWidth={2.2} />
                  </span>
                </div>
              </div>
            </Section>

            <Section title="会话元素" hint="过程块 / 审批卡 / 选项卡">
              <div
                style={{
                  maxWidth: 648,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 18,
                }}
              >
                <ThinkingActivityCard
                  entries={SAMPLE_ENTRIES}
                  running={false}
                  elapsedSeconds={8}
                />
                <RoppoApprovalCard />
                <InlineChoiceCard
                  card={choice}
                  onSelectOption={(cardId, option) =>
                    setChoice((prev) =>
                      prev.id === cardId
                        ? { ...prev, selectedKey: option.key }
                        : prev
                    )
                  }
                  onResetOption={(cardId) =>
                    setChoice((prev) =>
                      prev.id === cardId ? { ...prev, selectedKey: null } : prev
                    )
                  }
                  isLatestUnanswered
                />
              </div>
            </Section>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
