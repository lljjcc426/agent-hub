import { version } from '../../../../../package.json';
import { useUiText } from '../../live/interfaceText';
import { LayoutGroup, MotionConfig, motion, useReducedMotion } from 'framer-motion';
import { BarChart3, Blocks, Brain, ChevronLeft, Cpu, GitBranch, Plug, Search, Server, ShieldCheck, SlidersHorizontal, UserRound, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useAppearance } from '../../../../shared/appearance-store';
import { sendModifier, type SendShortcut } from '../../../../shared/send-shortcut';
import { useWorkspaceData } from '../../live/WorkspaceData';
import { ROPPO_SPRING_GLIDE, ROPPO_SPRING_SNAPPY } from '../ui/RoppoPrimitives';
import { AccountSettings, GeneralSettings, type GeneralPreferences } from './GeneralSettings';
import { ConnectorSettings } from './ConnectorSettings';
import { DeviceSettings, type DeviceEditorHeader } from '../../../../shared/device-settings';
import { useInterfacePreferences } from '../../live/interfacePreferences';
import { McpSettings } from './McpSettings';
import { ModelSettings } from './ModelSettings';
import { GitSettings, MemorySettings, SafetySettings } from './RuntimeSettings';
import { UsageSettings } from './UsageSettings';
import { WorkflowSettings } from './WorkflowSettings';
import { Workflow } from 'lucide-react';
import { useSettingsResource, type AccountStatus } from './settings-data';
import './settings.css';

const groups = [
  { id: 'general', title: '通用', description: '个性化助理形象、外观基线、通知与快捷键', terms: '发送 enter 深色 浅色 主题 diff 进度 颜色 通知 快捷键 动效 称呼 语言 提醒 勿扰 风格 音效 字号', Icon: SlidersHorizontal },
  { id: 'models', title: '模型与推理', description: '默认模型路由、决策层前置判断与服务商连接管理', terms: '决策层 服务商 provider api cli 订阅 延迟', Icon: Cpu },
  { id: 'safety', title: '安全与边界', description: '审批策略、沙盒隔离、子代理并发与执行时限', terms: '审批 权限 沙箱 隔离 并发 运行 网络', Icon: ShieldCheck },
  { id: 'git', title: 'Git 与交付', description: '分支前缀、Worktree 隔离、提交规范与 PR 合并策略', terms: '分支 worktree 提交 commit 合并 pr squash rebase', Icon: GitBranch },
  { id: 'memory', title: '记忆与规则', description: '长期偏好记忆与对所有助理生效的全局行为规则', terms: '记忆 学习 提示词 规则 markdown', Icon: Brain },
  { id: 'connectors', title: '连接器', description: '内置浏览器、网页检索与外部应用和会话渠道授权', terms: '浏览器 网页 检索 github gitlab slack 飞书 钉钉 企业微信 notion linear', Icon: Plug },
  { id: 'devices', title: '设备连接', description: '通过 SSH 连接远程机器，AI 可以按用途和标签查找已授权的设备', terms: '设备 远程 主机 服务器 用户名 端口 ssh gpu remote server tags', Icon: Server },
  { id: 'mcp', title: 'MCP 服务', description: 'Model Context Protocol 扩展服务器管理与单工具授权', terms: 'mcp stdio http sse 插件 服务 授权 工具', Icon: Blocks },
  { id: 'workflows', title: '工作流', description: '管理已保存的工作流和历史版本', terms: '画布 workflow 流程 自动化 版本 验证', Icon: Workflow },
  { id: 'usage', title: '用量', description: 'Token 活动热力图、连续活跃统计、调用趋势与模型分布', terms: 'token 缓存 统计 消耗 调用 用量', Icon: BarChart3 },
  { id: 'account', title: '账号与数据', description: '账号信息与本地数据重置', terms: '账户 账号 登录 退出 清空 重置 数据 昵称', Icon: UserRound },
] as const;

type SettingsTab = (typeof groups)[number]['id'];

interface SettingsProps extends GeneralPreferences {
  initialTab?: SettingsTab;
  onOpenWorkflow: (id?: string) => void;
  onBuildWorkflow: (prompt: string) => Promise<void>;
  onOpenContext?: () => void;
  onClose: () => void;
  onProfileChange: (displayName: string) => void;
  onClearDrafts: () => void;
}

export function SettingsDialog({ open, ...props }: SettingsProps & { open: boolean }) {
  const [appearance] = useAppearance();
  const [mounted, setMounted] = useState(open);
  useLayoutEffect(() => { if (open) setMounted(true); }, [open]);
  if (!mounted && !open) return null;
  return (
    <MotionConfig reducedMotion={appearance.motion === 'on' ? 'always' : 'user'}>
      <SettingsWindow open={open} onExitComplete={() => setMounted(false)} {...props} />
    </MotionConfig>
  );
}

function SettingsWindow({ open, initialTab, onExitComplete, onClose, onProfileChange, onClearDrafts, onOpenContext, onOpenWorkflow, onBuildWorkflow, ...preferences }: SettingsProps & {
  open: boolean; onExitComplete: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const id = useId();
  const reduced = useReducedMotion();
  const [appearance] = useAppearance();
  const noMotion = reduced || appearance.motion === 'on';
  const [selected, select] = useState<SettingsTab>(initialTab ?? 'general');
  const [deviceEditor, setDeviceEditor] = useState<DeviceEditorHeader>();
  const [addSearch, setAddSearch] = useState(false);
  const [query, setQuery] = useState('');
  const account = useSettingsResource<AccountStatus>('/account/status');
  const workspace = useWorkspaceData();
  const t = useUiText();
  const { language } = useInterfacePreferences();
  const tokens = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const visible = groups.filter(group =>
    tokens.every(token => [group.title, t(group.title), group.description, t(group.description), group.terms].join(' ').toLowerCase().includes(token)));
  const current = visible.find(group => group.id === selected) ?? visible[0];

  useLayoutEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement;
    element.showModal();
    title.current?.focus({ preventScroll: true });
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  useLayoutEffect(() => { if (scrollArea.current) scrollArea.current.scrollTop = 0; }, [current?.id]);

  const name = account.value?.user?.displayName ?? workspace?.user ?? 'Roppo';
  const panels: Record<SettingsTab, ReactNode> = {
    general: <GeneralSettings {...preferences} />,
    models: <ModelSettings />,
    safety: <SafetySettings />,
    git: <GitSettings />,
    memory: <MemorySettings />,
    connectors: <ConnectorSettings openMcp={add => { setAddSearch(add); setQuery(''); select('mcp'); }} />,
    devices: <DeviceSettings embedded onEditorHeader={setDeviceEditor} L={(en, zh) => language === 'en' ? en : zh} />,
    mcp: <McpSettings addSearch={addSearch} />,
    workflows: <WorkflowSettings onOpen={id => { onClose(); onOpenWorkflow(id); }}
      onBuild={async prompt => { await onBuildWorkflow(prompt); onClose(); }} />,
    usage: <UsageSettings onOpenContext={onOpenContext} />,
    account: <AccountSettings account={account} onProfileChange={onProfileChange} onClearDrafts={onClearDrafts} />,
  };

  return (
    <dialog ref={dialog} className="settings-dialog" aria-labelledby={id}
      onCancel={event => { event.preventDefault(); onClose(); }}>
      <motion.div className="settings-backdrop" initial={{ opacity: 0 }} animate={{ opacity: open ? 1 : 0 }}
        transition={{ duration: noMotion ? 0 : 0.16 }}
        onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
        <motion.div className="settings-surface"
          initial={noMotion ? false : 'opening'} animate={open ? 'open' : 'closed'}
          variants={{
            opening: { opacity: 0, scale: 0.965, y: 12 },
            open: { opacity: 1, scale: 1, y: 0 },
            closed: noMotion ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 8 },
          }}
          transition={noMotion ? { duration: 0 } : ROPPO_SPRING_SNAPPY}
          onAnimationComplete={variant => { if (variant === 'closed' && !open) onExitComplete(); }}>
          <aside className="settings-rail">
            <div className="settings-rail-title">
              <h2 id={id} ref={title} tabIndex={-1}>{t('设置')}</h2>
              <kbd>{sendModifier.label} ,</kbd>
              <button type="button" className="settings-close settings-close-mobile" aria-label={t('关闭设置')} onClick={onClose}><X size={16} /></button>
            </div>
            <div className="settings-search">
              <Search size={14} aria-hidden="true" />
              <input ref={search} placeholder={t('搜索设置项')+'…'} aria-label={t('搜索设置项')} value={query}
                onChange={event => setQuery(event.target.value)} />
              {query && <button type="button" aria-label="清除搜索" onClick={() => {
                setQuery('');
                search.current?.focus();
              }}><X size={13} /></button>}
            </div>
            <LayoutGroup id={id}>
              <nav className="settings-nav clean-scroll" aria-label="设置分组">
                {visible.map(({ id: tab, title, Icon }) => (
                  <button key={tab} type="button" aria-current={current?.id === tab ? 'page' : undefined}
                    onClick={() => { setAddSearch(false); select(tab); }}>
                    {current?.id === tab && <motion.span className="settings-nav-selection" layoutId="active"
                      transition={noMotion ? { duration: 0 } : ROPPO_SPRING_GLIDE} aria-hidden="true" />}
                    <Icon size={16} strokeWidth={current?.id === tab ? 2.1 : 1.8} aria-hidden="true" /><span>{t(title)}</span>
                  </button>
                ))}
              </nav>
            </LayoutGroup>
            <div className="settings-rail-footer">
              <span className="settings-avatar" aria-hidden="true">{Array.from(name)[0]}</span>
              <span>{name}</span><small>v{version}</small>
            </div>
          </aside>
          <section className="settings-detail">
            <header className="settings-detail-header">
              {current?.id === 'devices' && deviceEditor ? <div className="device-editor-title">
                <button className="settings-close" type="button" disabled={deviceEditor.busy} onClick={deviceEditor.back}
                  aria-label={language === 'en' ? 'Back to devices' : '返回设备列表'}><ChevronLeft size={19}/></button>
                <h2>{deviceEditor.title}</h2>
              </div> : <div>
                <h2>{t(current?.title ?? '未找到匹配的设置项')}</h2>
                {current && <p>{t(current.description)}</p>}
              </div>}
              <motion.button className="settings-close settings-close-desktop" type="button" aria-label={t('关闭设置')}
                title="关闭 (Esc)" whileTap={noMotion ? undefined : { scale: 0.92 }} onClick={onClose}><X size={16} /></motion.button>
            </header>
            <div className="settings-scroll clean-scroll" ref={scrollArea}>
              {current && <motion.div key={current.id} className="settings-content"
                initial={noMotion ? false : { opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }}
                transition={{ duration: noMotion ? 0 : 0.16, ease: 'easeOut' }}>
                {panels[current.id]}
              </motion.div>}
            </div>
          </section>
        </motion.div>
      </motion.div>
    </dialog>
  );
}
