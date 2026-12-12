import React, { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileDiff,
  GitBranch,
  Globe,
  Hand,
  History,
  MessageSquarePlus,
  RotateCcw,
  ShieldAlert,
  Terminal,
  X,
} from 'lucide-react';
import { BlobMascot, MascotVariant } from '../BlobMascot';
import {
  ROPPO_SPRING_GLIDE,
  ROPPO_SPRING_SNAPPY,
  RoppoBadge,
  RoppoButton,
  RoppoSegmented,
} from '../ui/RoppoPrimitives';

/* ============================================================================
 * 1. RoppoApprovalCard — Permission Gate that Collapses into a Crisp Receipt
 * ========================================================================== */
export const RoppoApprovalCard: React.FC<{
  title?: string;
  command?: string;
  scope?: string;
  onDecision?: (decision: 'allow' | 'always' | 'deny') => void | Promise<boolean>;
  onceOnly?: boolean;
  blocked?: boolean;
}> = ({
  title = '请求挂载 Slack 频道监听钩子',
  command = 'slack-cli hooks register --channel "#ai开发小分队" --filter "@manager"',
  scope = '仅读取被 @ 点名消息并在原线程回复，不写入其他频道',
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

/* ============================================================================
 * 2. RoppoWorkInboxCard — Multi-Bot Pending Triage & Question Queue
 * ========================================================================== */
interface InboxQuestion {
  id: string;
  botName: string;
  variant: MascotVariant;
  question: string;
  optA: string;
  optB: string;
}

const INITIAL_INBOX: InboxQuestion[] = [
  {
    id: 'inq-1',
    botName: 'X 情报',
    variant: 'x-intel',
    question: 'Webhook 密钥已过期，暂存的 6 条推文怎么处理？',
    optA: '直接展示摘要',
    optB: '等待换新密钥',
  },
  {
    id: 'inq-2',
    botName: 'Harness 审核',
    variant: 'harness-audit',
    question: '发现 5 个重复 Issue，是否直接打标并关闭？',
    optA: '确认关闭',
    optB: '仅打标保留',
  },
];

export const RoppoWorkInboxCard: React.FC = () => {
  const [items, setItems] = useState<InboxQuestion[]>(INITIAL_INBOX);

  return (
    <div
      style={{
        width: '100%',
        border: '1px solid var(--workspace-border, #ECECEF)',
        borderRadius: 18,
        background: 'var(--workspace-control, #FFFFFF)',
        padding: '13px 15px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <span style={{ fontSize: 12.8, fontWeight: 600, color: 'var(--workspace-control-ink, #161618)' }}>
          分身待拍板收件箱
        </span>
        <RoppoBadge tone={items.length > 0 ? 'blue' : 'running'}>
          {items.length > 0 ? `${items.length} 项待确认` : '全部清空'}
        </RoppoBadge>
      </div>

      <AnimatePresence mode="popLayout" initial={false}>
        {items.length === 0 ? (
          <motion.div
            key="empty"
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            style={{
              padding: '18px 12px',
              borderRadius: 14,
              background: 'var(--workspace-control-hover, #FAFAFC)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <BlobMascot
                variant="alex"
                size={28}
                state="celebrate"
                interactive={false}
              />
              <span style={{ fontSize: 12.5, color: 'var(--workspace-subtle, #52525B)' }}>
                所有分身都在顺畅推进，没有阻塞项。
              </span>
            </div>
            <RoppoButton
              size="sm"
              variant="secondary"
              onClick={() => setItems(INITIAL_INBOX)}
            >
              恢复示例
            </RoppoButton>
          </motion.div>
        ) : (
          items.map((item) => (
            <motion.div
              layout
              key={item.id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, x: 16 }}
              transition={ROPPO_SPRING_GLIDE}
              style={{
                padding: '10px 12px',
                borderRadius: 14,
                background: 'var(--workspace-control-hover, #F8F8FA)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <BlobMascot
                  variant={item.variant}
                  size={22}
                  state="curious"
                  interactive={false}
                />
                <span style={{ fontSize: 12.3, fontWeight: 600, color: 'var(--workspace-control-ink, #18181B)' }}>
                  {item.botName}
                </span>
                <span style={{ fontSize: 12.3, color: 'var(--workspace-subtle, #52525B)' }}>
                  {item.question}
                </span>
              </div>

              <div style={{ display: 'flex', gap: 7, paddingLeft: 30 }}>
                {[
                  { k: 'A', label: item.optA },
                  { k: 'B', label: item.optB },
                ].map((opt) => (
                  <motion.button
                    key={opt.k}
                    type="button"
                    whileHover={{ backgroundColor: 'var(--workspace-border, #EAEAEF)' }}
                    whileTap={{ scale: 0.94 }}
                    onClick={() =>
                      setItems((prev) => prev.filter((x) => x.id !== item.id))
                    }
                    style={{
                      padding: '4.5px 10px 4.5px 6px',
                      borderRadius: 999,
                      background: 'var(--workspace-control, #FFFFFF)',
                      border: '1px solid var(--workspace-border, #E5E5EA)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 11.8,
                      color: 'var(--workspace-control-ink, #18181B)',
                      fontWeight: 500,
                    }}
                  >
                    <span
                      style={{
                        width: 16,
                        height: 16,
                        borderRadius: 5,
                        background: '#248BF5',
                        color: '#FFFFFF',
                        fontSize: 10,
                        fontWeight: 600,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {opt.k}
                    </span>
                    <span>{opt.label}</span>
                  </motion.button>
                ))}
              </div>
            </motion.div>
          ))
        )}
      </AnimatePresence>
    </div>
  );
};

/* ============================================================================
 * 3. RoppoHandoffSequence — Coordinator -> Sub-Agent Delegation Pipeline
 * ========================================================================== */
export const RoppoHandoffSequence: React.FC<{ slowMotion?: boolean }> = ({
  slowMotion = false,
}) => {
  const [selectedWorker, setSelectedWorker] = useState<'slack' | 'harness'>(
    'slack'
  );

  return (
    <div
      style={{
        border: '1px solid var(--workspace-border, #ECECEF)',
        borderRadius: 18,
        background: 'var(--workspace-control, #FFFFFF)',
        padding: '15px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 13,
      }}
    >
      {/* Visual Handoff Pipeline */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        {/* Coordinator Node */}
        <div
          style={{
            padding: '8px 12px',
            borderRadius: 14,
            background: 'var(--workspace-control-hover, #F7F7F9)',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 9,
          }}
        >
          <BlobMascot
            variant="alex"
            size={30}
            showStarBadge
            starBgColor="var(--workspace-control-hover, #F7F7F9)"
            slowMotion={slowMotion}
          />
          <div>
            <div style={{ fontSize: 12.5, fontWeight: 600 }}>Alex · 路由拆解</div>
            <div style={{ fontSize: 11, color: 'var(--workspace-subtle, #8E8E96)' }}>并行派发 2 名分身</div>
          </div>
        </div>

        {/* Animated Handoff Connector */}
        <div
          style={{
            flex: 1,
            minWidth: 36,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            position: 'relative',
          }}
        >
          <div
            style={{
              width: '100%',
              height: 1.5,
              background: 'var(--workspace-border, #E5E5EA)',
              position: 'relative',
              overflow: 'hidden',
            }}
          >
            <motion.span
              animate={{ x: ['-100%', '220%'] }}
              transition={{ duration: 1.8, repeat: Infinity, ease: 'easeInOut' }}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '40%',
                height: '100%',
                background: 'var(--roppo-active, #18181B)',
              }}
            />
          </div>
          <ArrowRight size={13} color="var(--workspace-subtle, #8E8E96)" style={{ flexShrink: 0, marginLeft: -3 }} />
        </div>

        {/* Worker Target Pills */}
        <div style={{ display: 'flex', gap: 8 }}>
          {(
            [
              {
                key: 'slack',
                name: 'Slack 经理',
                variant: 'slack-manager' as MascotVariant,
                state: 'working' as const,
                badge: '监听中',
              },
              {
                key: 'harness',
                name: 'Harness 审核',
                variant: 'harness-audit' as MascotVariant,
                state: 'orbit' as const,
                badge: '跑测中',
              },
            ] as const
          ).map((w) => {
            const active = selectedWorker === w.key;
            return (
              <motion.button
                key={w.key}
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => setSelectedWorker(w.key)}
                style={{
                  padding: '8px 12px',
                  borderRadius: 14,
                  background: active ? 'var(--workspace-control, #FFFFFF)' : 'var(--workspace-control-hover, #F7F7F9)',
                  border: active ? '1.5px solid var(--workspace-control-ink, #18181B)' : '1.5px solid transparent',
                  boxShadow: active ? '0 3px 12px rgba(0,0,0,0.06)' : 'none',
                  color: 'var(--workspace-control-ink, #18181B)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 9,
                  textAlign: 'left',
                  transition: 'all 0.16s ease',
                }}
              >
                <BlobMascot
                  variant={w.variant}
                  size={28}
                  state={w.state}
                  slowMotion={slowMotion}
                />
                <div>
                  <div style={{ fontSize: 12.3, fontWeight: 600 }}>{w.name}</div>
                  <div
                    style={{
                      fontSize: 10.8,
                      color: 'var(--workspace-success, #16A34A)',
                      fontWeight: 500,
                    }}
                  >
                    {w.badge}
                  </div>
                </div>
              </motion.button>
            );
          })}
        </div>
      </div>

      {/* Scoped Handoff Brief Detail */}
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={selectedWorker}
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.15 }}
          style={{
            padding: '10px 12px',
            borderRadius: 13,
            background: 'var(--workspace-control-hover, #FAFAFC)',
            border: '1px solid var(--workspace-control-hover, #F0F0F4)',
            fontSize: 12.2,
            color: 'var(--workspace-control-ink, #484852)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          {selectedWorker === 'slack' ? (
            <span>
              交接上下文：监听 <span className="inline-token">#ai开发小分队</span> 中{' '}
              <span className="inline-token">@luongtueb85</span> 的点名，出现{' '}
              <span className="inline-token">deploy</span> 时同步给 Harness。
            </span>
          ) : (
            <span>
              交接上下文：在独立云端沙盒验证{' '}
              <span className="inline-token">socket-reconnect</span> 补丁并回归 32 个未关闭 Issue。
            </span>
          )}
          <span
            style={{
              fontFamily: 'SF Mono, ui-monospace, monospace',
              fontSize: 11,
              color: 'var(--workspace-subtle, #8E8E96)',
              flexShrink: 0,
            }}
          >
            handoff · 42ms
          </span>
        </motion.div>
      </AnimatePresence>
    </div>
  );
};

/* ============================================================================
 * 4. RoppoTaskTreeAndBranches — Sub-Task Hierarchy + Checkpoint & Branch Scrubber
 * ========================================================================== */
export const RoppoTaskTreeAndBranches: React.FC = () => {
  const [activeCheckpoint, setActiveCheckpoint] = useState('cp-2');
  const [treeExpanded, setTreeExpanded] = useState(true);

  const checkpoints = [
    { id: 'cp-1', label: '#1 扫描成员', branch: 'main', time: '14:38' },
    { id: 'cp-2', label: '#2 仅 @我 唤醒', branch: 'branch-A (当前)', time: '14:40' },
    { id: 'cp-3', label: '#2b 全量关键词', branch: 'branch-B', time: '14:41' },
  ];

  return (
    <div
      style={{
        border: '1px solid var(--workspace-border, #ECECEF)',
        borderRadius: 18,
        background: 'var(--workspace-control, #FFFFFF)',
        padding: '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
      }}
    >
      {/* Checkpoint & Branch Timeline Pill Bar */}
      <div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 8,
            fontSize: 11.8,
            color: 'var(--workspace-subtle, #787880)',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <History size={13} />
            <span>检查点与对话分支（点击切换快照）</span>
          </span>
          <span style={{ fontFamily: 'SF Mono, ui-monospace, monospace', fontSize: 11 }}>
            {checkpoints.find((c) => c.id === activeCheckpoint)?.branch}
          </span>
        </div>

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 6,
            padding: 4,
            borderRadius: 13,
            background: 'var(--workspace-control-hover, #F4F4F6)',
          }}
        >
          {checkpoints.map((cp) => {
            const active = cp.id === activeCheckpoint;
            return (
              <button
                key={cp.id}
                type="button"
                onClick={() => setActiveCheckpoint(cp.id)}
                style={{
                  position: 'relative',
                  flex: 1,
                  minWidth: 115,
                  padding: '6.5px 10px',
                  borderRadius: 10,
                  fontSize: 12,
                  fontWeight: active ? 600 : 450,
                  color: active ? 'var(--workspace-control-ink, #161618)' : 'var(--workspace-subtle, #6E6E77)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                {active && (
                  <motion.span
                    layoutId="checkpoint-active-pill"
                    transition={ROPPO_SPRING_GLIDE}
                    style={{
                      position: 'absolute',
                      inset: 0,
                      borderRadius: 10,
                      background: 'var(--workspace-control, #FFFFFF)',
                      boxShadow: '0 1px 4px rgba(0,0,0,0.07)',
                      zIndex: 0,
                    }}
                  />
                )}
                <span
                  style={{
                    position: 'relative',
                    zIndex: 1,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  {cp.id === 'cp-3' && <GitBranch size={11.5} />}
                  {cp.label}
                </span>
                <span
                  style={{
                    position: 'relative',
                    zIndex: 1,
                    fontSize: 10.5,
                    color: 'var(--workspace-subtle, #9A9AA2)',
                  }}
                >
                  {cp.time}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Collapsible Task Decomposition Tree */}
      <div
        style={{
          paddingTop: 10,
          borderTop: '1px solid var(--workspace-control-hover, #F2F2F5)',
        }}
      >
        <button
          type="button"
          onClick={() => setTreeExpanded((e) => !e)}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 12.6,
            fontWeight: 600,
            color: 'var(--workspace-control-ink, #161618)',
            width: '100%',
          }}
        >
          <motion.span
            animate={{ rotate: treeExpanded ? 90 : 0 }}
            style={{ display: 'inline-flex', color: 'var(--workspace-subtle, #8E8E96)' }}
          >
            <ChevronRight size={14} />
          </motion.span>
          <BlobMascot variant="alex" size={18} interactive={false} />
          <span>主任务树：跨群指令监听与回归验证</span>
          <span
            style={{
              marginLeft: 'auto',
              fontSize: 11,
              color: 'var(--workspace-success, #16A34A)',
              fontWeight: 500,
            }}
          >
            2 子树并行
          </span>
        </button>

        <AnimatePresence initial={false}>
          {treeExpanded && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ height: ROPPO_SPRING_GLIDE, opacity: { duration: 0.15 } }}
              style={{ overflow: 'hidden' }}
            >
              <div
                style={{
                  marginTop: 8,
                  marginLeft: 15,
                  paddingLeft: 14,
                  borderLeft: '1.5px solid var(--workspace-border, #E6E6EC)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                {[
                  {
                    bot: 'slack-manager' as MascotVariant,
                    title: '绑定 @luongtueb85 同线程唤醒规则',
                    meta:
                      activeCheckpoint === 'cp-3'
                        ? '关键词触发 · 预估 1.2k tok/日'
                        : '仅 @我 触发 · 空闲 0 tok',
                    done: true,
                  },
                  {
                    bot: 'harness-audit' as MascotVariant,
                    title: '沙盒运行 socket-reconnect 断线重连测试',
                    meta: '通过 18/18 用例 · 640ms',
                    done: activeCheckpoint !== 'cp-1',
                  },
                ].map((node, i) => (
                  <div
                    key={i}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '7px 10px',
                      borderRadius: 11,
                      background: 'var(--workspace-control-hover, #F8F8FA)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <BlobMascot
                        variant={node.bot}
                        size={18}
                        state={node.done ? 'idle' : 'working'}
                        interactive={false}
                      />
                      <div>
                        <div style={{ fontSize: 12.2, fontWeight: 500, color: 'var(--workspace-control-ink, #18181B)' }}>
                          {node.title}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--workspace-subtle, #8E8E96)' }}>
                          {node.meta}
                        </div>
                      </div>
                    </div>
                    <RoppoBadge tone={node.done ? 'running' : 'neutral'}>
                      {node.done ? '就绪' : '排队'}
                    </RoppoBadge>
                  </div>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};

/* ============================================================================
 * 5. RoppoFileDiffCard — Clean Worker File Diff Review Card
 * ========================================================================== */
const DIFF_LINES = [
  { num: 45, kind: 'ctx', code: 'export function onChannelEvent(evt: SlackEvent) {' },
  { num: 46, kind: 'del', code: '-  if (evt.channel === "#ai开发小分队") return runAgentTurn(evt);' },
  { num: 47, kind: 'add', code: '+  const isLuongTu = evt.user === "U_LUONGTUEB85";' },
  { num: 48, kind: 'add', code: '+  const mentionedMe = evt.text.includes("@manager");' },
  { num: 49, kind: 'add', code: '+  if (isLuongTu && mentionedMe) {' },
  { num: 50, kind: 'add', code: '+    return runAgentTurn(evt, { replyInThread: evt.thread_ts ?? evt.ts });' },
  { num: 51, kind: 'add', code: '+  }' },
  { num: 52, kind: 'ctx', code: '  return null; // idle: zero token burn' },
];

export const RoppoFileDiffCard: React.FC = () => {
  const [viewMode, setViewMode] = useState('unified');
  const [status, setStatus] = useState<'review' | 'accepted' | 'reverted'>('review');

  const lines =
    viewMode === 'added'
      ? DIFF_LINES.filter((l) => l.kind === 'add')
      : DIFF_LINES;

  return (
    <div
      style={{
        border: '1px solid var(--workspace-border, #ECECEF)',
        borderRadius: 18,
        background: 'var(--workspace-control, #FFFFFF)',
        overflow: 'hidden',
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: '10px 14px',
          borderBottom: '1px solid var(--workspace-control-hover, #F1F1F4)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <FileDiff size={14.5} color="var(--workspace-subtle, #52525B)" />
          <span
            style={{
              fontFamily: 'SF Mono, ui-monospace, monospace',
              fontSize: 12.2,
              fontWeight: 600,
              color: 'var(--workspace-control-ink, #18181B)',
            }}
          >
            src/listeners/slackSocket.ts
          </span>
          <span
            style={{
              fontFamily: 'SF Mono, ui-monospace, monospace',
              fontSize: 11.2,
              color: 'var(--workspace-success, #16A34A)',
              fontWeight: 600,
            }}
          >
            +5
          </span>
          <span
            style={{
              fontFamily: 'SF Mono, ui-monospace, monospace',
              fontSize: 11.2,
              color: 'var(--workspace-danger, #E11D48)',
              fontWeight: 600,
            }}
          >
            -1
          </span>
        </div>

        <RoppoSegmented
          id="diff-view-seg"
          variant="floating"
          value={viewMode}
          onChange={setViewMode}
          items={[
            { value: 'unified', label: '完整对比' },
            { value: 'added', label: '仅看新增' },
          ]}
        />
      </div>

      {/* Code Lines */}
      <div
        style={{
          padding: '6px 0',
          fontFamily: 'SF Mono, ui-monospace, Menlo, monospace',
          fontSize: 11.6,
          lineHeight: 1.65,
          overflowX: 'auto',
        }}
      >
        {lines.map((line) => {
          const bg =
            line.kind === 'add'
              ? 'var(--workspace-success-bg, #F0FDF4)'
              : line.kind === 'del'
                ? 'var(--workspace-danger-bg, #FFF1F2)'
                : 'transparent';
          const color =
            line.kind === 'add'
              ? 'var(--workspace-success, #14532D)'
              : line.kind === 'del'
                ? 'var(--workspace-danger, #9F1239)'
                : 'var(--workspace-subtle, #52525B)';
          return (
            <div
              key={line.num}
              style={{
                display: 'flex',
                padding: '0 14px',
                background: bg,
                color,
                whiteSpace: 'pre',
              }}
            >
              <span
                style={{
                  width: 28,
                  color: 'var(--workspace-subtle, #A1A1AA)',
                  userSelect: 'none',
                  flexShrink: 0,
                }}
              >
                {line.num}
              </span>
              <span>{line.code}</span>
            </div>
          );
        })}
      </div>

      {/* Footer Actions */}
      <div
        style={{
          padding: '9px 14px',
          borderTop: '1px solid var(--workspace-control-hover, #F1F1F4)',
          background: 'var(--workspace-control-hover, #FAFAFC)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <span style={{ fontSize: 11.8, color: 'var(--workspace-subtle, #787880)' }}>
          {status === 'review' && '由 Slack 经理 生成 · 通过类型检查'}
          {status === 'accepted' && '✓ 已合入工作区'}
          {status === 'reverted' && '已回退变更，等待重新生成'}
        </span>

        <div style={{ display: 'flex', gap: 7 }}>
          {status !== 'review' ? (
            <RoppoButton
              size="sm"
              variant="secondary"
              onClick={() => setStatus('review')}
            >
              重置状态
            </RoppoButton>
          ) : (
            <>
              <RoppoButton
                size="sm"
                variant="ghost"
                onClick={() => setStatus('reverted')}
              >
                打回修改
              </RoppoButton>
              <RoppoButton
                size="sm"
                variant="primary"
                onClick={() => setStatus('accepted')}
              >
                采纳补丁
              </RoppoButton>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

/* ============================================================================
 * 6. RoppoBrowserAndTerminalCard — Embedded Agent Browser & Sandbox Terminal
 * ========================================================================== */
export const RoppoBrowserAndTerminalCard: React.FC = () => {
  const [pane, setPane] = useState('browser');
  const [userControl, setUserControl] = useState(false);
  const [copiedTerm, setCopiedTerm] = useState(false);

  return (
    <div
      style={{
        border: '1px solid var(--workspace-border, #ECECEF)',
        borderRadius: 18,
        background: 'var(--workspace-control, #FFFFFF)',
        overflow: 'hidden',
      }}
    >
      {/* Top Workbench Switcher */}
      <div
        style={{
          padding: '9px 14px',
          borderBottom: '1px solid var(--workspace-control-hover, #F1F1F4)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <RoppoSegmented
          id="workbench-pane"
          variant="track"
          value={pane}
          onChange={setPane}
          items={[
            { value: 'browser', label: '内嵌浏览器' },
            { value: 'terminal', label: '沙盒终端' },
          ]}
        />

        {pane === 'browser' ? (
          <motion.button
            type="button"
            whileTap={{ scale: 0.94 }}
            onClick={() => setUserControl((u) => !u)}
            style={{
              height: 28,
              padding: '0 11px',
              borderRadius: 999,
              background: userControl ? 'var(--roppo-active, #18181B)' : 'var(--workspace-control-hover, #F3F3F5)',
              color: userControl ? 'var(--roppo-on-active, #FFFFFF)' : 'var(--workspace-control-ink, #27272C)',
              fontSize: 11.8,
              fontWeight: 500,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
            }}
          >
            <Hand size={12} />
            <span>{userControl ? '人工接管中（点击交还）' : '接管浏览器'}</span>
          </motion.button>
        ) : (
          <motion.button
            type="button"
            whileTap={{ scale: 0.92 }}
            onClick={() => {
              setCopiedTerm(true);
              window.setTimeout(() => setCopiedTerm(false), 1500);
            }}
            style={{
              height: 28,
              padding: '0 10px',
              borderRadius: 999,
              background: 'var(--workspace-control-hover, #F3F3F5)',
              fontSize: 11.5,
              color: copiedTerm ? 'var(--workspace-success, #16A34A)' : 'var(--workspace-subtle, #52525B)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            {copiedTerm ? <Check size={12} /> : <Copy size={12} />}
            <span>{copiedTerm ? '已复制输出' : '复制日志'}</span>
          </motion.button>
        )}
      </div>

      {/* Body */}
      <AnimatePresence mode="wait" initial={false}>
        {pane === 'browser' ? (
          <motion.div
            key="browser-view"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16 }}
            style={{ padding: 14, background: 'var(--workspace-control-hover, #F8F8FA)' }}
          >
            {/* URL Capsule */}
            <div
              style={{
                height: 30,
                borderRadius: 999,
                background: 'var(--workspace-control, #FFFFFF)',
                border: '1px solid var(--workspace-border, #EAEAEF)',
                padding: '0 12px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: 11.5,
                color: 'var(--workspace-subtle, #6E6E77)',
                marginBottom: 10,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Globe size={12} />
                <span>api.slack.com/apps/A08ROPPO/event-subscriptions</span>
              </span>
              <span style={{ color: '#22C55E', fontWeight: 500 }}>● Live</span>
            </div>

            {/* Simulated Clean Page Canvas + Gliding Agent Cursor */}
            <div
              style={{
                position: 'relative',
                height: 148,
                borderRadius: 13,
                background: 'var(--workspace-control, #FFFFFF)',
                border: '1px solid var(--workspace-border, #ECECEF)',
                padding: 14,
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
              }}
            >
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--workspace-control-ink, #18181B)' }}>
                  Subscribe to bot events
                </div>
                <div
                  style={{
                    marginTop: 8,
                    display: 'flex',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <span className="inline-token">app_mention ✓</span>
                  <span
                    className="inline-token"
                    style={{ opacity: 0.45, textDecoration: 'line-through' }}
                  >
                    message.channels (paused)
                  </span>
                </div>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 11.3,
                  color: 'var(--workspace-subtle, #8E8E96)',
                }}
              >
                <span>Request URL Verified · 0 background polling</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <MessageSquarePlus size={12} />
                  <span>可点击页面元素添加批注</span>
                </span>
              </div>

              {/* Floating Agent Cursor Pill */}
              {!userControl && (
                <motion.div
                  animate={{
                    x: [18, 165, 110, 18],
                    y: [16, 36, 68, 16],
                  }}
                  transition={{
                    duration: 5.5,
                    repeat: Infinity,
                    ease: 'easeInOut',
                  }}
                  style={{
                    position: 'absolute',
                    top: 12,
                    left: 24,
                    pointerEvents: 'none',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '3.5px 9px 3.5px 6px',
                    borderRadius: 999,
                    background: 'var(--roppo-active, #18181B)',
                    color: 'var(--roppo-on-active, #FFFFFF)',
                    fontSize: 10.8,
                    fontWeight: 500,
                    boxShadow: '0 6px 16px rgba(0,0,0,0.16)',
                  }}
                >
                  <BlobMascot
                    variant="slack-manager"
                    size={13}
                    interactive={false}
                  />
                  <span>Slack 经理 正在校验订阅事件</span>
                </motion.div>
              )}
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="terminal-view"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16 }}
            style={{
              padding: '13px 16px',
              background: '#141417',
              color: '#E5E5EA',
              fontFamily: 'SF Mono, ui-monospace, Menlo, monospace',
              fontSize: 11.6,
              lineHeight: 1.68,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                color: '#8E8E98',
                marginBottom: 8,
                paddingBottom: 6,
                borderBottom: '1px solid rgba(255,255,255,0.08)',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Terminal size={12.5} />
                <span>sandbox · zsh</span>
              </span>
              <span style={{ color: '#4ADE80' }}>exit 0 · 312ms</span>
            </div>
            <div style={{ color: '#9CA3AF' }}>
              $ npx vitest run test/slack-mention-filter.test.ts
            </div>
            <div style={{ color: '#4ADE80' }}>
              ✓ ignores regular #ai开发小分队 chatter (0 tokens billed)
            </div>
            <div style={{ color: '#4ADE80' }}>
              ✓ wakes on @luongtueb85 mentioning @manager and replies in thread_ts
            </div>
            <div style={{ color: '#E5E7EB', marginTop: 4 }}>
              Test Files  1 passed (1) · Tests 6 passed (6)
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
