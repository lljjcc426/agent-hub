import { MascotVariant } from '../components/BlobMascot';
import { ChatMessageItem } from './bots';

export type ApprovalMode = 'ask' | 'full';
export type { SendShortcut as SendShortcutMode } from '../../../shared/send-shortcut';
export type ReasoningEffort =
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max';

export interface ModelConnection {
  id: string;
  label: string;
  defaultModel: string;
  models: Array<{
    id: string;
    contextWindow: number;
    badge?: string;
    efforts: ReasoningEffort[];
  }>;
}

export const MODEL_CONNECTIONS: ModelConnection[] = [
  {
    id: 'codex',
    label: 'OpenAI · Codex',
    defaultModel: 'gpt-5.2-sol',
    models: [
      {
        id: 'gpt-5.2-sol',
        contextWindow: 256_000,
        badge: '默认',
        efforts: ['none', 'low', 'medium', 'high', 'xhigh'],
      },
      {
        id: 'gpt-5.2-codex',
        contextWindow: 200_000,
        badge: '代码',
        efforts: ['low', 'medium', 'high', 'xhigh'],
      },
      {
        id: 'o3-pro',
        contextWindow: 200_000,
        badge: '深度推理',
        efforts: ['medium', 'high', 'xhigh', 'max'],
      },
    ],
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    defaultModel: 'claude-sonnet-4.5',
    models: [
      {
        id: 'claude-sonnet-4.5',
        contextWindow: 200_000,
        badge: '均衡',
        efforts: ['none', 'low', 'medium', 'high'],
      },
      {
        id: 'claude-opus-4.5',
        contextWindow: 200_000,
        badge: '旗舰',
        efforts: ['low', 'medium', 'high', 'max'],
      },
    ],
  },
  {
    id: 'google',
    label: 'Google Gemini',
    defaultModel: 'gemini-3.5-pro',
    models: [
      {
        id: 'gemini-3.5-pro',
        contextWindow: 1_000_000,
        badge: '1M 窗口',
        efforts: ['minimal', 'low', 'medium', 'high'],
      },
      {
        id: 'gemini-3.5-flash',
        contextWindow: 1_000_000,
        badge: '极速',
        efforts: ['none', 'minimal', 'low', 'medium'],
      },
    ],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    defaultModel: 'deepseek-r1-0528',
    models: [
      {
        id: 'deepseek-r1-0528',
        contextWindow: 128_000,
        badge: '推理',
        efforts: ['medium', 'high'],
      },
    ],
  },
];

export const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  none: '关闭',
  minimal: '最少',
  low: '低',
  medium: '中等',
  high: '高',
  xhigh: '超高',
  max: '极高',
};

export function formatEffortLabel(effort: ReasoningEffort | null): string {
  return effort === null ? '模型默认' : EFFORT_LABELS[effort];
}

export function findModelSpec(backendId: string, modelId: string) {
  const conn =
    MODEL_CONNECTIONS.find((c) => c.id === backendId) ?? MODEL_CONNECTIONS[0];
  const spec =
    conn.models.find((m) => m.id === modelId) ??
    conn.models[0];
  return { conn, spec };
}

export interface DirectProject {
  id: string;
  label: string;
  cwd: string;
  sandbox: 'read-only' | 'workspace-write';
  branch: string;
}

export const DIRECT_PROJECTS: DirectProject[] = [
  {
    id: 'roppo',
    label: 'Roppo',
    cwd: '~/workspace/roppo',
    sandbox: 'workspace-write',
    branch: 'roppo/harness-tools-dev',
  },
  {
    id: 'roppo-ui',
    label: 'roppo-ui',
    cwd: '~/workspace/roppo-ui',
    sandbox: 'workspace-write',
    branch: 'main',
  },
  {
    id: 'slack-worker',
    label: 'slack-listener-worker',
    cwd: '~/workspace/slack-listener-worker',
    sandbox: 'workspace-write',
    branch: 'feat/mention-wake',
  },
  {
    id: 'memory-paper',
    label: 'agent-memory-survey',
    cwd: '~/Documents/research/agent-memory-survey',
    sandbox: 'read-only',
    branch: 'main',
  },
];

export interface ChatSkillItem {
  id: string;
  name: string;
  description: string;
  source: string;
  promptHint: string;
}

export const CHAT_SKILLS: ChatSkillItem[] = [
  {
    id: 'skill-code-review',
    name: 'code-review',
    description: '审查未提交改动，定位潜在回归、边界条件与类型隐患',
    source: '工作区',
    promptHint: '请对当前工作区未提交改动进行深度代码审查',
  },
  {
    id: 'skill-harness-audit',
    name: 'harness-audit',
    description: '巡检 Harness 工具链、检查点与上下文预算占用',
    source: '内置',
    promptHint: '执行 Harness 工具链与检查点健康度巡检',
  },
  {
    id: 'skill-release-notes',
    name: 'release-notes',
    description: '汇总最近提交轨迹，自动生成结构化发布说明',
    source: '内置',
    promptHint: '根据最近的提交轨迹整理一份发布说明',
  },
  {
    id: 'skill-slack-listen',
    name: 'slack-listen',
    description: '配置 Slack 频道按需 @ 唤醒监听与零空闲耗流规则',
    source: '团队模板',
    promptHint: '帮我核对并优化 Slack 频道按需监听配置',
  },
  {
    id: 'skill-research-brief',
    name: 'research-brief',
    description: '多源网页检索并输出带站点引用徽标的调研简报',
    source: '工作区',
    promptHint: '检索最新资料并整理结构化调研简报',
  },
];

export interface ScheduledTaskItem {
  id: string;
  title: string;
  cron: string;
  target: string;
  enabled: boolean;
  lastRun: string;
}

export const INITIAL_SCHEDULES: ScheduledTaskItem[] = [
  {
    id: 'sch-1',
    title: '晨间未关闭 Issue 与 PR 巡检',
    cron: '每天 09:00',
    target: 'Harness 审核',
    enabled: true,
    lastRun: '今天 09:00 · 通过',
  },
  {
    id: 'sch-2',
    title: 'AI 记忆论文与 ArXiv 每日追踪',
    cron: '工作日 10:30',
    target: '主会话 · Roppo',
    enabled: true,
    lastRun: '今天 10:30 · 新增 4 篇',
  },
  {
    id: 'sch-3',
    title: 'Slack #ai开发小分队 增量摘要',
    cron: '每天 19:00',
    target: 'Slack 经理',
    enabled: false,
    lastRun: '昨天 19:00 · 已暂停',
  },
];

export interface ConnectorItem {
  id: string;
  name: string;
  category: string;
  connected: boolean;
  statusText: string;
  latencyMs: number;
}

export const INITIAL_CONNECTORS: ConnectorItem[] = [
  {
    id: 'github',
    name: 'GitHub',
    category: '代码与 Issue',
    connected: true,
    statusText: '已授权 Roppo',
    latencyMs: 68,
  },
  {
    id: 'slack',
    name: 'Slack',
    category: '消息协作',
    connected: true,
    statusText: '#ai开发小分队 · Socket Mode',
    latencyMs: 42,
  },
  {
    id: 'feishu',
    name: '飞书 / Lark',
    category: '文档与审批',
    connected: true,
    statusText: '云文档 + 多维表格已就绪',
    latencyMs: 55,
  },
  {
    id: 'linear',
    name: 'Linear',
    category: '项目管理',
    connected: true,
    statusText: 'Team ROP · 双向同步',
    latencyMs: 84,
  },
  {
    id: 'notion',
    name: 'Notion',
    category: '知识库',
    connected: false,
    statusText: '未连接',
    latencyMs: 0,
  },
  {
    id: 'docker',
    name: 'Docker Sandbox',
    category: '运行环境',
    connected: true,
    statusText: '本地容器引擎运行中',
    latencyMs: 14,
  },
];

export interface ContextComposition {
  system: number;
  tools: number;
  memory: number;
  conversation: number;
  attachments: number;
  toolOutput: number;
  reasoning: number;
}

export interface ContextUsageSnapshot {
  compaction?: import('../../../../src/usage-contract').ContextCompaction;
  capacitySource?: import('../../../../src/usage-contract').ContextWindowSource;
  model: string;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  capacity: number;
  composition?: ContextComposition;
  budget?: {
    bytes: number;
    reservedBytes: number;
    maxBytes: number;
  };
  teamActors?: Array<{
    id: string;
    name: string;
    role: string;
    model: string;
    inputTokens: number;
    cachedInputTokens: number;
    capacity: number;
    taskLabel: string;
  }>;
}

export function contextWindowLabel(source: ContextUsageSnapshot['capacitySource']) {
  if (source === 'muse-code') return 'Muse Code 参考窗口';
  if (source === 'input-limit') return '模型输入上限';
  if (source === 'catalog') return '模型目录窗口';
  return undefined;
}

export interface AttachedFileItem {
  id: string;
  name: string;
  sizeBytes: number;
  path?: string;
  file?: File;
  previewUrl?: string;
  conversationId?: string;
}

export interface QuotedMessageRef {
  messageId: string;
  role: 'user' | 'bot';
  speaker: string;
  text: string;
}

export interface CheckpointRecord {
  id: string;
  kind: 'user' | 'assistant' | 'tool' | 'edit' | 'delivery';
  speaker?: string;
  label: string;
  text: string;
  at: number;
  files?: string[];
  parentId?: string;
  branchTitle?: string;
  branchThreadId?: string;
  branches?: Array<{ threadId: string; title: string; at: number }>;
}

export interface CommitRecord {
  hash: string;
  title: string;
  author: string;
  at: number;
  files: Array<{ path: string; added: number; removed: number }>;
}

export interface WorkspaceThread {
  id: string;
  title: string;
  updatedAt: number;
  project?: string;
  projectBranch?: string;
  executionMode: 'direct' | 'team';
  forkedFrom?: { threadId: string; checkpointLabel: string };
  mascotVariant: MascotVariant;
  messages: ChatMessageItem[];
  usage: ContextUsageSnapshot;
  checkpoints: CheckpointRecord[];
}

export interface WorkspaceFileEntry {
  path: string;
  language: string;
  size: string;
  changed?: boolean;
  lines: string[];
}

export const WORKSPACE_FILES: WorkspaceFileEntry[] = [
  {
    path: 'web/chat/composer-commands.tsx',
    language: 'TSX',
    size: '6.8 KB',
    changed: true,
    lines: [
      'export const commands = [',
      "  { id: 'model', title: (L) => L('Model connection', '模型连接'), Icon: SlidersHorizontal },",
      "  { id: 'attach', title: (L) => L('Add files', '添加文件'), Icon: Paperclip },",
      "  { id: 'permissions', title: (L) => L('Approval policy', '审批策略'), Icon: ShieldCheck },",
      "  { id: 'context', title: (L) => L('Context usage', '上下文用量'), Icon: CircleGauge },",
      "  { id: 'commits', title: (L) => L('Commit trail', '提交轨迹'), Icon: GitCommitHorizontal },",
      "  { id: 'checkpoints', title: (L) => L('Checkpoints', '检查点'), Icon: GitBranch },",
      "  { id: 'diff', title: (L) => L('File changes', '文件改动'), Icon: GitCompareArrows },",
      "  { id: 'ref', title: (L) => L('Reference a message', '引用消息'), Icon: Quote },",
      "  { id: 'plan', title: (L) => L('Plan before executing', '先规划再执行'), Icon: ClipboardList },",
      '] as const;',
    ],
  },
  {
    path: 'src/listeners/slackSocket.ts',
    language: 'TS',
    size: '4.1 KB',
    changed: true,
    lines: [
      '// Press-on-demand mention filter for #ai开发小分队',
      'export function onChannelEvent(evt: SlackEvent) {',
      '  const isLuongTu = evt.user === "U_LUONGTUEB85";',
      '  const mentionedMe = evt.text.includes("@manager");',
      '  if (isLuongTu && mentionedMe) {',
      '    return runAgentTurn(evt, {',
      '      replyInThread: evt.thread_ts ?? evt.ts,',
      '    });',
      '  }',
      '  return null; // idle: zero background token burn',
      '}',
    ],
  },
  {
    path: 'web/chat/lumina/ContextUsageInspector.tsx',
    language: 'TSX',
    size: '11.2 KB',
    lines: [
      'const parts: Part[] = [',
      "  { id: 'system', label: '系统提示词', value: composition?.system, color: '#4f83d1' },",
      "  { id: 'tools', label: '工具与 MCP', value: composition?.tools, color: '#7e6bd6' },",
      "  { id: 'memory', label: '记忆', value: composition?.memory, color: '#3aa7b0' },",
      "  { id: 'conversation', label: '对话历史', value: composition?.conversation, color: '#3ea87b' },",
      "  { id: 'attachments', label: '附件引用', value: composition?.attachments, color: '#db943b' },",
      '];',
    ],
  },
  {
    path: 'src/transport/reconnect.ts',
    language: 'TS',
    size: '3.4 KB',
    changed: true,
    lines: [
      'socket.on("pong", () => {',
      '  this.lastPong = Date.now();',
      '  this.backoffAttempt = 0;',
      '  this.emit("healthy");',
      '});',
      'export function nextRetryDelay(attempt: number) {',
      '  return Math.min(30_000, 600 * Math.pow(1.8, attempt));',
      '}',
    ],
  },
  {
    path: 'docs/slack-listen-policy.md',
    language: 'MD',
    size: '1.9 KB',
    lines: [
      '# #ai开发小分队 按需监听规范',
      '',
      '- 触发对象：Lương Tú (@luongtueb85 / muelsyse)',
      '- 唤醒条件：仅显式包含 @manager 时唤醒单轮上下文',
      '- 回复规范：统一复用原消息 thread_ts，避免污染主频道',
      '- 成本控制：旧全量自动轮询保持已暂停，空闲期 0 Token 消耗',
    ],
  },
];

export const REPO_COMMITS: Record<string, Record<string, CommitRecord[]>> = {
  'roppo': {
    'roppo/harness-tools-dev': [
      {
        hash: 'a4f92c1',
        title: 'feat(chat): add composer slash menu, model dial & context ring',
        author: 'alex',
        at: Date.now() - 18 * 60_000,
        files: [
          { path: 'web/chat/composer-commands.tsx', added: 142, removed: 18 },
          { path: 'web/ui/chat-composer.tsx', added: 88, removed: 21 },
        ],
      },
      {
        hash: '9e21b07',
        title: 'feat(workbench): wire checkpoints fork rail & commit trail',
        author: 'alex',
        at: Date.now() - 95 * 60_000,
        files: [
          { path: 'web/chat/lumina/AgentCheckpoints.tsx', added: 210, removed: 12 },
          { path: 'web/chat/commit-trail-panel.tsx', added: 94, removed: 0 },
        ],
      },
      {
        hash: '5c83d44',
        title: 'fix(transport): reset reconnect backoff on pong heartbeat',
        author: 'Roppo',
        at: Date.now() - 4 * 3600_000,
        files: [{ path: 'src/transport/reconnect.ts', added: 14, removed: 5 }],
      },
    ],
    main: [
      {
        hash: '2b110ef',
        title: 'chore(release): prepare Roppo workspace 0.9.4',
        author: 'alex',
        at: Date.now() - 26 * 3600_000,
        files: [{ path: 'package.json', added: 2, removed: 2 }],
      },
    ],
  },
  'roppo-ui': {
    main: [
      {
        hash: 'f73c18a',
        title: 'feat(roppo): 120Hz 3D proximity gaze and working animations',
        author: 'alex',
        at: Date.now() - 35 * 60_000,
        files: [
          { path: 'src/components/BlobMascot.tsx', added: 312, removed: 48 },
          { path: 'src/components/roppo-mascot.css', added: 196, removed: 14 },
        ],
      },
    ],
  },
};

export interface FileDiffSummary {
  file: string;
  patchId?: string;
  binary?: boolean;
  added: number;
  removed: number;
  lines: Array<{ num: number; kind: 'ctx' | 'add' | 'del'; code: string }>;
}

export const WORKSPACE_DIFFS: FileDiffSummary[] = [
  {
    file: 'src/listeners/slackSocket.ts',
    added: 4,
    removed: 1,
    lines: [
      { num: 45, kind: 'ctx', code: 'export function onChannelEvent(evt: SlackEvent) {' },
      { num: 46, kind: 'del', code: '  if (evt.channel === "C_AI_SQUAD") return runAgentTurn(evt);' },
      { num: 47, kind: 'add', code: '  const isTarget = evt.user === "U_LUONGTUEB85";' },
      { num: 48, kind: 'add', code: '  const mentionedMe = evt.text.includes("@manager");' },
      { num: 49, kind: 'add', code: '  if (isTarget && mentionedMe) return runAgentTurn(evt);' },
      { num: 50, kind: 'add', code: '  return null; // zero idle token burn' },
      { num: 51, kind: 'ctx', code: '}' },
    ],
  },
  {
    file: 'src/transport/reconnect.ts',
    added: 3,
    removed: 1,
    lines: [
      { num: 84, kind: 'ctx', code: 'socket.on("pong", () => {' },
      { num: 85, kind: 'del', code: '  this.lastPong = Date.now();' },
      { num: 86, kind: 'add', code: '  this.lastPong = Date.now();' },
      { num: 87, kind: 'add', code: '  this.backoffAttempt = 0;' },
      { num: 88, kind: 'add', code: '  this.emit("healthy");' },
      { num: 89, kind: 'ctx', code: '});' },
    ],
  },
];

const NOW = Date.now();

export const INITIAL_THREADS: WorkspaceThread[] = [
  {
    id: 'thread-harness-chat',
    title: 'Slack 按需监听与 Harness 排查',
    updatedAt: NOW - 2 * 60_000,
    project: 'roppo',
    projectBranch: 'roppo/harness-tools-dev',
    executionMode: 'direct',
    mascotVariant: 'slack-manager',
    usage: {
      model: 'gpt-5.2-sol',
      inputTokens: 64_820,
      cachedInputTokens: 43_900,
      capacity: 256_000,
      composition: {
        system: 11_400,
        tools: 19_850,
        memory: 5_240,
        conversation: 16_920,
        attachments: 4_810,
        toolOutput: 4_400,
        reasoning: 2_200,
      },
      budget: {
        bytes: 48_620,
        reservedBytes: 12_000,
        maxBytes: 131_072,
      },
      teamActors: [
        {
          id: 'slack-manager',
          name: 'Slack 经理',
          role: 'Worker',
          model: 'gpt-5.2-codex',
          inputTokens: 28_400,
          cachedInputTokens: 19_200,
          capacity: 200_000,
          taskLabel: '配置 #ai开发小分队 按需 @ 唤醒',
        },
        {
          id: 'harness-audit',
          name: 'Harness 审核',
          role: 'Worker',
          model: 'claude-sonnet-4.5',
          inputTokens: 41_120,
          cachedInputTokens: 31_040,
          capacity: 200_000,
          taskLabel: '检查 transport 重连退避逻辑',
        },
      ],
    },
    checkpoints: [
      {
        id: 'cp-1',
        kind: 'user',
        speaker: 'alex',
        label: '排查 Slack 监听与 Token 消耗',
        text: '你可以让听 slack 群里那个 lu tong 什么的命令吗，我怕一直扫频道耗 token',
        at: NOW - 14 * 60_000,
      },
      {
        id: 'cp-2',
        kind: 'tool',
        label: '读取 src/listeners/slackSocket.ts + 网页检索 8 站点',
        text: '定位到 Lương Tú (@luongtueb85) 与 Slack app_mention 事件规范',
        at: NOW - 11 * 60_000,
        files: ['src/listeners/slackSocket.ts', 'web/chat/SocketDispatcher.tsx'],
      },
      {
        id: 'cp-3',
        kind: 'edit',
        label: '修改按需 @manager 唤醒过滤器',
        text: '仅在显式 @manager 时唤醒单轮上下文，空闲期零 Token 消耗',
        at: NOW - 6 * 60_000,
        files: ['src/listeners/slackSocket.ts', 'docs/slack-listen-policy.md'],
      },
      {
        id: 'cp-4',
        kind: 'assistant',
        speaker: 'Roppo',
        label: '已同步按需监听规范与源码实现',
        text: '已完成配置并同步到 docs/slack-listen-policy.md',
        at: NOW - 2 * 60_000,
      },
    ],
    messages: [
      {
        id: 'th-u1',
        role: 'user',
        paragraphs: ['你可以让听slack群里那个lu tong什么的命令吗'],
      },
      {
        id: 'th-u2',
        role: 'user',
        paragraphs: ['是muelsyse，真名是Lương Tú'],
      },
      {
        id: 'th-p1',
        role: 'bot',
        processActivity: {
          running: false,
          elapsedSeconds: 5,
          entries: [
            {
              key: 'th-c1',
              kind: 'commentary',
              text: '先在工作区成员目录与 Slack 频道中检索 muelsyse / Lương Tú，并查阅 Slack app_mention 按需唤醒规范以避免空闲轮询消耗。',
            },
            {
              key: 'th-t1',
              kind: 'tool',
              actorLabel: 'Slack 经理',
              call: {
                id: 'th-c-read',
                name: 'read',
                state: 'completed',
                workerName: 'Slack 经理',
                target: 'src/listeners/slackSocket.ts',
                trace: {
                  kind: 'read',
                  label: 'src/listeners/slackSocket.ts',
                },
              },
            },
            {
              key: 'th-t2',
              kind: 'tool',
              actorLabel: 'Slack 经理',
              call: {
                id: 'th-c-web',
                name: 'opencode/websearch',
                state: 'completed',
                workerName: 'Slack 经理',
                trace: {
                  kind: 'website',
                  webActivity: {
                    kind: 'search',
                    queryCount: 2,
                    sources: [
                      {
                        host: 'api.slack.com',
                        url: 'https://api.slack.com/events/app_mention',
                      },
                      {
                        host: 'github.com',
                        url: 'https://github.com/pythc/agent-hub',
                      },
                      {
                        host: 'open.feishu.cn',
                        url: 'https://open.feishu.cn/document/home/index',
                      },
                      {
                        host: 'docs.docker.com',
                        url: 'https://docs.docker.com/compose/',
                      },
                      {
                        host: 'linear.app',
                        url: 'https://linear.app/docs',
                      },
                      {
                        host: 'notion.so',
                        url: 'https://www.notion.so/developers',
                      },
                      {
                        host: 'gitlab.com',
                        url: 'https://docs.gitlab.com/ee/api/',
                      },
                      {
                        host: 'developer.mozilla.org',
                        url: 'https://developer.mozilla.org/en-US/docs/Web/API/WebSocket',
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
      {
        id: 'th-b1',
        role: 'bot',
        paragraphs: [
          '已经找到了：Lương Tú（`@luongtueb85`，真名 muelsyse），人在 `#ai开发小分队`。我核对了本地监听入口 [slackSocket.ts](src/listeners/slackSocket.ts#L45-L52) 以及官方文档 [Slack app_mention 事件规范](https://api.slack.com/events/app_mention)。',
        ],
      },
      {
        id: 'th-u3',
        role: 'user',
        paragraphs: [
          '等一下，监听指的是什么？你会持续监听吗，还是他@你才会回，我怕token消耗',
        ],
      },
      {
        id: 'th-b2',
        role: 'bot',
        paragraphs: [
          '不会一直扫频道，空闲时不耗用量。只有触发条件命中时我才会醒一次，那一次才会用 token。',
          '若只在他 `@我` 时再回，底层直接走 [SocketDispatcher.tsx](web/chat/SocketDispatcher.tsx#L18-L34) 的按需回调，平时聊天不会触发，最省。',
        ],
      },
      {
        id: 'th-choice',
        role: 'bot',
        choiceCard: {
          id: 'th-choice-1',
          question: '你希望怎么听 Lương Tú 的指令？',
          selectedKey: 'A',
          options: [
            {
              key: 'A',
              label: '只在他 @我 时再回',
              description: '空闲 0 Token，点名才唤醒单轮上下文',
              followUpBubbles: [
                [
                  '已按「只在他 @我 时再回」落盘生效，并同步到 [slack-listen-policy.md](docs/slack-listen-policy.md)。',
                ],
              ],
            },
            {
              key: 'B',
              label: '他在群里发的每条都听',
              description: '实时跟进每条消息，但 Token 消耗会更高',
              followUpBubbles: [
                ['好的，已将 `#ai开发小分队` 调整为全量监听 Lương Tú 的发言。'],
              ],
            },
            {
              key: 'C',
              label: '仅汇总日报，不实时回复',
              description: '每天 19:00 定时汇总一次，省流且不打扰',
              followUpBubbles: [
                ['明白，已改成每日 19:00 定时汇总 Lương Tú 的关键指令。'],
              ],
            },
          ],
        },
      },
      {
        id: 'th-b3',
        role: 'bot',
        paragraphs: [
          '就按只在他 @我 时再回。他在 `#ai开发小分队` 里 `@manager`，我会直接收到并在同一条线程里回复；规则说明已同步到 [slack-listen-policy.md](docs/slack-listen-policy.md)，源码实现见 [slackSocket.ts](src/listeners/slackSocket.ts#L45-L52)。',
        ],
      },
    ],
  },
  {
    id: 'thread-memory-paper',
    title: '我要写一篇智能体记忆综述的论文框架',
    updatedAt: NOW - 64 * 60_000,
    project: 'memory-paper',
    projectBranch: 'main',
    executionMode: 'direct',
    mascotVariant: 'x-intel',
    usage: {
      model: 'gpt-5.2-sol',
      inputTokens: 98_400,
      cachedInputTokens: 61_200,
      capacity: 256_000,
      composition: {
        system: 11_400,
        tools: 16_200,
        memory: 9_800,
        conversation: 34_500,
        attachments: 14_200,
        toolOutput: 8_100,
        reasoning: 4_200,
      },
      budget: {
        bytes: 69_200,
        reservedBytes: 12_000,
        maxBytes: 131_072,
      },
    },
    checkpoints: [
      {
        id: 'mp-1',
        kind: 'user',
        speaker: 'alex',
        label: '确立智能体记忆综述四层分类法',
        text: '帮我梳理 2024–2026 智能体记忆系统综述的大纲与核心代表工作',
        at: NOW - 80 * 60_000,
      },
      {
        id: 'mp-2',
        kind: 'assistant',
        speaker: 'Roppo',
        label: '输出综述四象限结构与参考文献映射',
        text: '按工作记忆、情景记忆、语义记忆与程序性记忆四大维度整理完成',
        at: NOW - 64 * 60_000,
      },
    ],
    messages: [
      {
        id: 'mp-u1',
        role: 'user',
        paragraphs: ['我要写一篇智能体记忆综述，帮我梳理下核心章节与代表系统对比'],
      },
      {
        id: 'mp-p1',
        role: 'bot',
        processActivity: {
          running: false,
          elapsedSeconds: 4,
          entries: [
            {
              key: 'mp-w1',
              kind: 'tool',
              actorLabel: 'Roppo',
              call: {
                id: 'mp-web',
                name: 'opencode/websearch',
                state: 'completed',
                trace: {
                  kind: 'website',
                  webActivity: {
                    kind: 'search',
                    queryCount: 3,
                    sources: [
                      { host: 'github.com', url: 'https://github.com/pythc/agent-hub' },
                      { host: 'notion.so', url: 'https://www.notion.so' },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
      {
        id: 'mp-b1',
        role: 'bot',
        paragraphs: [
          '建议按「**记忆介质 × 读写策略 × 遗忘/压缩机制 × 评估基准**」四个主轴来组织，同时把上下文窗口预算控制（可参考右侧 `上下文用量`）与长程向量/图谱记忆的混合架构单列一章。',
          '我已经把初版提纲和引用索引关联到了 [Roppo 参考仓库](https://github.com/pythc/agent-hub)，输入 `/plan` 可以先锁定每节字数配比再分段起草。',
        ],
      },
    ],
  },
  {
    id: 'thread-harness-diff',
    title: '定位并修复 WebSocket 重连退避抖动',
    updatedAt: NOW - 3 * 3600_000,
    project: 'roppo',
    projectBranch: 'roppo/harness-tools-dev',
    executionMode: 'direct',
    mascotVariant: 'harness-audit',
    usage: {
      model: 'gpt-5.2-codex',
      inputTokens: 158_200,
      cachedInputTokens: 102_500,
      capacity: 200_000,
      composition: {
        system: 12_100,
        tools: 24_600,
        memory: 6_400,
        conversation: 58_300,
        attachments: 22_900,
        toolOutput: 24_700,
        reasoning: 9_200,
      },
      budget: {
        bytes: 94_100,
        reservedBytes: 14_000,
        maxBytes: 131_072,
      },
    },
    checkpoints: [
      {
        id: 'hd-1',
        kind: 'user',
        speaker: 'alex',
        label: '定位 WebSocket 重连退避未清零问题',
        text: '弱网恢复后 WebSocket 重连间隔一直停在 30s，排查一下',
        at: NOW - 4 * 3600_000,
      },
      {
        id: 'hd-2',
        kind: 'edit',
        label: '在 pong 心跳回调中重置 backoffAttempt',
        text: '修改 src/transport/reconnect.ts 并补充单元测试',
        at: NOW - 3 * 3600_000,
        files: ['src/transport/reconnect.ts'],
      },
    ],
    messages: [
      {
        id: 'hd-u1',
        role: 'user',
        paragraphs: ['弱网恢复后 WebSocket 重连间隔一直卡在 30 秒，帮我查下原因并修掉'],
      },
      {
        id: 'hd-b1',
        role: 'bot',
        paragraphs: [
          '已定位根因：[reconnect.ts](src/transport/reconnect.ts#L84-L88) 收到 `pong` 心跳时只更新了 `lastPong`，没有将 `backoffAttempt` 归零，导致下次偶发断连直接沿用历史最大退避。',
        ],
        diffCard: WORKSPACE_DIFFS[1],
      },
    ],
  },
  {
    id: 'thread-yesterday-summary',
    title: '告诉我，当前智能体记忆架构最佳实践',
    updatedAt: NOW - 28 * 3600_000,
    executionMode: 'direct',
    mascotVariant: 'alex',
    usage: {
      model: 'claude-sonnet-4.5',
      inputTokens: 31_400,
      cachedInputTokens: 21_000,
      capacity: 200_000,
      composition: {
        system: 9_600,
        tools: 8_400,
        memory: 4_100,
        conversation: 9_300,
        attachments: 0,
        toolOutput: 0,
        reasoning: 0,
      },
    },
    checkpoints: [
      {
        id: 'ys-1',
        kind: 'user',
        speaker: 'alex',
        label: '询问智能体记忆架构最佳实践',
        text: '告诉我，当前智能体记忆架构最佳实践',
        at: NOW - 28 * 3600_000,
      },
    ],
    messages: [
      {
        id: 'ys-u1',
        role: 'user',
        paragraphs: ['告诉我，当前智能体记忆架构最佳实践'],
      },
      {
        id: 'ys-b1',
        role: 'bot',
        paragraphs: [
          '核心原则是 **分层写入 + 按需召回 + 可审计溯源**：短期工作记忆放上下文窗口并配合动态压缩；长期偏好与项目事实沉淀为结构化 Markdown/索引，每次召回都附带来源引用以便纠偏。',
        ],
      },
    ],
  },
  {
    id: 'thread-yesterday-recap',
    title: '总结下本周组件改版进展',
    updatedAt: NOW - 31 * 3600_000,
    executionMode: 'direct',
    mascotVariant: 'x-ops',
    usage: {
      model: 'gpt-5.2-sol',
      inputTokens: 18_600,
      cachedInputTokens: 12_100,
      capacity: 256_000,
      composition: {
        system: 8_200,
        tools: 4_100,
        memory: 2_300,
        conversation: 4_000,
        attachments: 0,
        toolOutput: 0,
        reasoning: 0,
      },
    },
    checkpoints: [
      {
        id: 'yr-1',
        kind: 'user',
        speaker: 'alex',
        label: '总结本周组件改版进展',
        text: '总结下本周组件改版进展',
        at: NOW - 31 * 3600_000,
      },
    ],
    messages: [
      {
        id: 'yr-u1',
        role: 'user',
        paragraphs: ['总结下本周组件改版进展'],
      },
      {
        id: 'yr-b1',
        role: 'bot',
        paragraphs: [
          '本周完成了 Roppo 极简动效基础组件库、保留原版思考与网页检索组件移植、3D 灵动小 Roppo 物理交互引擎，以及全新工作区侧栏与 `/` 全能命令面板接入。',
        ],
      },
    ],
  },
];

export function createBlankThread(project?: DirectProject): WorkspaceThread {
  return {
    id: `thread-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: project ? `${project.label} · 新线程` : '新线程',
    updatedAt: Date.now(),
    project: project?.id,
    projectBranch: project?.branch,
    executionMode: 'direct',
    mascotVariant: 'alex',
    messages: [],
    usage: {
      model: 'gpt-5.2-sol',
      inputTokens: null,
      cachedInputTokens: null,
      capacity: 256_000,
    },
    checkpoints: [],
  };
}
