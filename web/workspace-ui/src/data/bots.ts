import type { QuestionCard } from '../live/request-cards';
import { MascotVariant } from '../components/BlobMascot';
import { PreservedProcessEntry } from '../components/preserved/ThinkingActivityCard';

export interface ChoiceOption {
  key: string;
  label: string;
  description?: string;
  followUpBubbles: string[][];
}

export interface InlineChoiceCardData {
  id: string;
  question: string;
  selectedKey: string | null;
  options: ChoiceOption[];
}

export interface TurnProcessBlock {
  running?: boolean;
  elapsedSeconds?: number;
  entries: PreservedProcessEntry[];
}

export interface ChatMessageAttachment {
  id?: string;
  name: string;
  sizeLabel: string;
  url?: string;
  previewUrl?: string;
  thumbnailUrl?: string;
  isImage?: boolean;
}

export interface ChatMessageItem {
  methodReceipt?: import('../live/contracts').MethodReceipt;
  id: string;
  renderKey?: string;
  role: 'user' | 'bot';
  createdAt?: number;
  privateChat?: { roomId: string; peerId: string; peerName: string; outgoing: boolean; createdAt: number };
  /** Original message source, including Markdown whitespace. */
  text?: string;
  /** Paragraphs used by the bundled demo conversations and cards. */
  paragraphs?: string[];
  /** Optional sender badge for multi-bot group thread (草台班子) */
  senderName?: string;
  senderVariant?: MascotVariant;
  mentions?: string[];
  deliveryStatus?: { pending: number; incomplete: string[] };
  /** Preserved original Thinking + Tool Execution + Web Search block */
  processActivity?: TurnProcessBlock;
  /** Roppo-styled inline interactive choice card */
  choiceCard?: InlineChoiceCardData;
  questionCard?: QuestionCard;
  systemPermission?: import('../live/contracts').SystemPermissionCard & { conversationId: string };
  /** Roppo-styled inline code diff or approval card */
  diffCard?: {
    file: string;
    added: number;
    removed: number;
    lines: Array<{ num: number; kind: 'ctx' | 'add' | 'del'; code: string }>;
  };
  approvalCard?: {
    id: string;
    title: string;
    command: string;
    scope: string;
    blocked?: boolean;
    status?: 'pending' | 'approved' | 'rejected';
  };
  /** Optional quoted message block from /ref */
  quote?: {
    speaker: string;
    text: string;
  };
  /** Optional attached files from /attach */
  attachments?: ChatMessageAttachment[];
  imageShares?: Array<{ id: string; files: ChatMessageAttachment[] }>;
  /** Optional interactive plan card triggered by /plan */
  planCard?: {
    id: string;
    title: string;
    steps: string[];
    planId?: string;
    confirmed?: boolean;
  };
  /** Set on bubbles auto-appended by a choice card, so re-picking or resetting replaces them */
  choiceFollowUpFor?: string;
}

export interface RoutineTask {
  id: string;
  title: string;
  enabled: boolean;
  scheduleHint?: string;
}

export interface KnowledgeItem {
  id: string;
  title: string;
  meta: string;
  tag: string;
}

export const agentDisplayName = 'roppo';

export interface BotProfile {
  id: string;
  name: string;
  conversationTitle?: string;
  displayTitle?: string;
  variant: MascotVariant;
  isCoordinator?: boolean;
  forkedFrom?: { conversation: string; point: string };
  statusPopoverText?: string;
  preview: string;
  updatedAt?: number;
  computerStatus: 'running' | 'sleeping';
  computerTask: string;
  routines: RoutineTask[];
  knowledge: KnowledgeItem[];
  messages: ChatMessageItem[];
  quickPrompts: string[];
}

export const INITIAL_BOTS: BotProfile[] = [
  {
    id: 'alex',
    name: 'Roppo',
    variant: 'alex',
    isCoordinator: true,
    statusPopoverText:
      '先看了一圈，暂时没有要跟进的事。今明两天日历是空的。要是有邮件、文档或跨群任务随时喊我。',
    preview: '先看了一圈，暂时没有要跟进的事。',
    computerStatus: 'running',
    computerTask: 'Roppo Router · Coordinating 4 Workers',
    routines: [
      {
        id: 'rp-r1',
        title: 'Morning Inbox & Calendar Triage',
        enabled: true,
        scheduleHint: '每天 08:30',
      },
      {
        id: 'rp-r2',
        title: 'Sync Worker Daily Digest',
        enabled: true,
        scheduleHint: '每天 19:00',
      },
    ],
    knowledge: [
      { id: 'ak-1', title: '团队排期与日历偏好.md', meta: '更新于 昨天', tag: '偏好' },
      { id: 'ak-2', title: '4 名子 Roppo 职责路由表', meta: '实时同步', tag: '路由' },
    ],
    quickPrompts: [
      '帮我巡检今天所有子 Roppo 的进度并汇总引用链接',
      '给 Slack 经理加一条 deploy 二次确认规则',
    ],
    messages: [
      {
        id: 'al-proc',
        role: 'bot',
        processActivity: {
          elapsedSeconds: 4,
          entries: [
            {
              key: 'rp-p1',
              kind: 'agents',
              agents: [
                { id: 'slack-manager', name: 'Slack 经理', skinIndex: 0 },
                { id: 'harness-audit', name: 'Harness 审核', skinIndex: 2 },
              ],
            },
            {
              key: 'rp-p2',
              kind: 'tool',
              call: {
                id: 'c-rp1',
                name: 'direct_read',
                state: 'completed',
                trace: { kind: 'read', label: 'src/router/schedule.ts' },
              },
            },
          ],
        },
      },
      {
        id: 'al-1',
        role: 'bot',
        paragraphs: [
          '先看了一圈，暂时没有要跟进的事。今明两天日历是空的，调度规则已对齐 [schedule.ts](src/router/schedule.ts#L12-L28)。',
        ],
      },
      {
        id: 'al-2',
        role: 'bot',
        paragraphs: [
          '顺便看了一眼其他几个分身：`Slack 经理` 刚配好 `#ai开发小分队` 的按需点名监听，`Harness 审核` 那边在 [Roppo](https://github.com/pythc/agent-hub) 上的 32 个未关闭 issue 已经过完一轮了。',
        ],
      },
      {
        id: 'al-choice',
        role: 'bot',
        choiceCard: {
          id: 'roppo-digest-choice',
          question: '今晚需要我把各分身的产出整理成一页简报吗？',
          selectedKey: null,
          options: [
            {
              key: 'A',
              label: '要，19:00 发一页精简摘要给我',
              followUpBubbles: [
                ['好，定了今晚 19:00，简报会直接写入 [daily-digest.md](docs/daily-digest.md) 并只挑需要你拍板的结论放最前面。'],
              ],
            },
            {
              key: 'B',
              label: '只汇总异常和卡住的任务就行',
              followUpBubbles: [
                ['明白，正常推进的就不打扰你了，只有阻塞项（比如 `X 情报` 的转发限流）才推给你。'],
              ],
            },
            {
              key: 'C',
              label: '今天不用，有事我直接问对应分身',
              followUpBubbles: [['没问题，今晚保持静默待命。']],
            },
          ],
        },
      },
    ],
  },
  {
    id: 'slack-manager',
    name: 'Slack 经理',
    variant: 'slack-manager',
    preview: '就按只在他 @我 时再回。他在 ...',
    computerStatus: 'running',
    computerTask: 'Slack SocketMode · Watching @manager in #ai开发小分队',
    routines: [
      {
        id: 'sm-r1',
        title: 'Listen to #ai开发小分队',
        enabled: false,
      },
    ],
    knowledge: [
      {
        id: 'sm-k1',
        title: '#ai开发小分队 成员映射表',
        meta: 'Lương Tú (@luongtueb85 / muelsyse)',
        tag: 'Slack',
      },
      {
        id: 'sm-k2',
        title: 'Token 节流策略：仅 @manager 唤醒',
        meta: '生效中 · 空闲零消耗',
        tag: '规则',
      },
    ],
    quickPrompts: [
      '帮我查一下 Slack Socket 断线重连文档并检查本地代码',
      '当他说 deploy 时先弹审批确认卡',
    ],
    messages: [
      {
        id: 'sm-1',
        role: 'user',
        paragraphs: ['你可以让听slack群里那个lu tong什么的命令吗'],
      },
      {
        id: 'sm-2',
        role: 'user',
        paragraphs: ['是muelsyse，真名是Lương Tú'],
      },
      {
        id: 'sm-proc-1',
        role: 'bot',
        processActivity: {
          elapsedSeconds: 5,
          entries: [
            {
              key: 'p-comment-1',
              kind: 'commentary',
              text: '先在工作区成员目录与 Slack 频道中检索 muelsyse / Lương Tú，并查阅 Slack app_mention 按需唤醒规范以避免空闲轮询消耗。',
            },
            {
              key: 'p-tool-read',
              kind: 'tool',
              actorLabel: 'Slack 经理',
              call: {
                id: 'call-read-1',
                name: 'direct_read',
                state: 'completed',
                workerName: 'Slack 经理',
                trace: {
                  kind: 'read',
                  label: 'src/listeners/slackSocket.ts',
                },
              },
            },
            {
              key: 'p-web-search',
              kind: 'tool',
              actorLabel: 'Slack 经理',
              call: {
                id: 'call-web-1',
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
                        title: 'app_mention event | Slack Developer Docs',
                      },
                      {
                        host: 'github.com',
                        url: 'https://github.com/slackapi/node-slack-sdk',
                        title: 'slackapi/node-slack-sdk SocketModeClient',
                      },
                      {
                        host: 'open.feishu.cn',
                        url: 'https://open.feishu.cn/document',
                        title: '事件订阅与按需触发对比',
                      },
                      {
                        host: 'docs.docker.com',
                        url: 'https://docs.docker.com/network/',
                        title: 'Container WebSocket keepalive',
                      },
                      {
                        host: 'linear.app',
                        url: 'https://linear.app/docs',
                        title: 'Webhook mention filtering',
                      },
                      {
                        host: 'notion.so',
                        url: 'https://www.notion.so/help',
                        title: 'Workspace bot permissions',
                      },
                      {
                        host: 'docs.gitlab.com',
                        url: 'https://docs.gitlab.com/ee/user/project/integrations/webhooks.html',
                      },
                      {
                        host: 'arxiv.org',
                        url: 'https://arxiv.org/abs/2401.00001',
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
        id: 'sm-8',
        role: 'bot',
        paragraphs: [
          '已经找到了：Lương Tú（`@luongtueb85`，真名 muelsyse），人在 `#ai开发小分队`。我核对了本地监听入口 [slackSocket.ts](src/listeners/slackSocket.ts#L45-L52) 以及官方文档 [Slack app_mention 事件规范](https://api.slack.com/events/app_mention)。',
        ],
      },
      {
        id: 'sm-9',
        role: 'user',
        paragraphs: [
          '等一下，监听指的是什么？你会持续监听吗，还是他@你才会回，我怕token消耗',
        ],
      },
      {
        id: 'sm-10',
        role: 'bot',
        paragraphs: [
          '不会一直扫频道，空闲时不耗用量。只有触发条件命中时我才会醒一次，那一次才会用 token。',
          '若只在他 @我 时再回，底层直接走 [SocketDispatcher.tsx](web/chat/SocketDispatcher.tsx#L18-L34) 的按需回调，平时聊天不会触发，最省。',
        ],
      },
      {
        id: 'sm-11',
        role: 'bot',
        choiceCard: {
          id: 'luong-tu-listen-mode',
          question: '你希望怎么听 Lương Tú 的指令？',
          selectedKey: 'A',
          options: [
            {
              key: 'A',
              label: '只在他 @我 时再回',
              followUpBubbles: [
                ['好，就按只在他 @我 时再回。我先核对怎么接最省，避免重复触发。'],
                [
                  '已经在 [slackSocket.ts](src/listeners/slackSocket.ts#L48-L51) 锁好规则，并归档至 [slack-listen-policy.md](docs/slack-listen-policy.md)：他在 `#ai开发小分队` 里 `@ manager`，我会直接收到并在同一条线程里回复。',
                ],
              ],
            },
            {
              key: 'B',
              label: '他在频道里发的每条消息都跟进',
              followUpBubbles: [
                ['收到，我把过滤条件设成监听 `@luongtueb85` 在 `#ai开发小分队` 的全部发言，并在 [slackSocket.ts](src/listeners/slackSocket.ts#L60) 加了 15 秒合并窗口。'],
              ],
            },
            {
              key: 'C',
              label: '仅当包含关键字（如 deploy / 排查）或 @我 时触发',
              followUpBubbles: [
                ['已经在 `#ai开发小分队` 配好关键词 + `@ manager` 双条件唤醒规则，详见 [slack-listen-policy.md](docs/slack-listen-policy.md)。'],
              ],
            },
          ],
        },
      },
      {
        id: 'sm-13',
        role: 'bot',
        paragraphs: [
          '就按只在他 @我 时再回。他在 `#ai开发小分队` 里 `@ manager`，我会直接收到并在同一条线程里回复；规则说明已同步到 [slack-listen-policy.md](docs/slack-listen-policy.md)，源码实现见 [slackSocket.ts](src/listeners/slackSocket.ts#L45-L52)。',
        ],
      },
    ],
  },
  {
    id: 'harness-audit',
    name: 'Harness 审核',
    variant: 'harness-audit',
    preview: '32 个未关闭的 issue 已经全部...',
    computerStatus: 'running',
    computerTask: 'GitHub Issue & Eval Triage · Running',
    routines: [
      {
        id: 'ha-r1',
        title: 'Nightly Regression & Issue Audit',
        enabled: true,
      },
    ],
    knowledge: [
      { id: 'ha-k1', title: 'Harness Benchmark 基线 v2.4', meta: '通过率 98.4%', tag: '评测' },
    ],
    quickPrompts: ['把 socket-reconnect 的修复补丁展示给我看', '把重复的 5 个直接标 duplicate'],
    messages: [
      {
        id: 'ha-proc',
        role: 'bot',
        processActivity: {
          elapsedSeconds: 8,
          entries: [
            {
              key: 'ha-1',
              kind: 'tool',
              actorLabel: 'Harness 审核',
              call: {
                id: 'ha-c1',
                name: 'opencode/websearch',
                state: 'completed',
                trace: {
                  kind: 'website',
                  webActivity: {
                    kind: 'search',
                    queryCount: 3,
                    sources: [
                      { host: 'github.com', url: 'https://github.com/pythc/agent-hub/issues' },
                      { host: 'linear.app', url: 'https://linear.app/roppo' },
                      { host: 'docs.docker.com', url: 'https://docs.docker.com' },
                    ],
                  },
                },
              },
            },
            {
              key: 'ha-2',
              kind: 'tool',
              actorLabel: 'Harness 审核',
              call: {
                id: 'ha-c2',
                name: 'workspace_terminal',
                state: 'completed',
                trace: {
                  kind: 'command',
                  label: 'npx vitest run test/socket-reconnect.test.ts',
                },
              },
            },
          ],
        },
      },
      {
        id: 'ha-msg-1',
        role: 'bot',
        paragraphs: [
          '[Roppo](https://github.com/pythc/agent-hub/issues) 上的 32 个未关闭 issue 已经全部过完一遍：19 个已修复待关闭，5 个重复，真正需改代码的只剩 8 个（详见 [issue-triage.csv](reports/issue-triage.csv)）。',
          '最关键的断线重连问题定位在 [reconnect.ts](src/transport/reconnect.ts#L84-L102) 与看板单 [Linear ROPPO-104](https://linear.app/roppo/issue/ROPPO-104)，复现脚本已在沙盒跑通。',
        ],
      },
      {
        id: 'ha-diff',
        role: 'bot',
        diffCard: {
          file: 'src/transport/reconnect.ts',
          added: 3,
          removed: 1,
          lines: [
            { num: 85, kind: 'ctx', code: 'socket.on("pong", () => {' },
            { num: 86, kind: 'del', code: '  this.lastPong = Date.now();' },
            { num: 87, kind: 'add', code: '  this.lastPong = Date.now();' },
            { num: 88, kind: 'add', code: '  this.backoffAttempt = 0;' },
            { num: 89, kind: 'add', code: '  this.emit("healthy");' },
            { num: 90, kind: 'ctx', code: '});' },
          ],
        },
      },
    ],
  },
  {
    id: 'x-intel',
    name: 'X 情报',
    variant: 'x-intel',
    preview: '现在还转不过去：用于转发流量...',
    computerStatus: 'running',
    computerTask: 'X List Streamer · Tracking 42 AI Builders',
    routines: [
      { id: 'xi-r1', title: 'Scan AI Agent Launch Threads', enabled: true },
      { id: 'xi-r2', title: 'Forward High-Signal Clips to Webhook', enabled: false },
    ],
    knowledge: [
      { id: 'xi-k1', title: '高信噪比 AI 账号白名单 (42)', meta: '每 2 小时巡检', tag: '信息源' },
    ],
    quickPrompts: ['把今天抓到的 6 条高优情报列出来', '重试飞书 Webhook 转发'],
    messages: [
      {
        id: 'xi-1',
        role: 'user',
        paragraphs: ['情报流转到飞书群那条线通了吗？'],
      },
      {
        id: 'xi-2',
        role: 'bot',
        paragraphs: [
          '现在还转不过去：[飞书自定义机器人签名校验](https://open.feishu.cn/document) 用的密钥昨晚过期了，抓到的 6 条高优推文（含 [arxiv.org 论文速递](https://arxiv.org/abs/2502.01234)）已暂存在 [pending-queue.json](data/pending-queue.json#L1-L40)。',
        ],
      },
      {
        id: 'xi-3',
        role: 'bot',
        choiceCard: {
          id: 'xi-choice',
          question: '暂存的这 6 条情报你想怎么处理？',
          selectedKey: null,
          options: [
            {
              key: 'A',
              label: '直接在这里挑重点列给我看',
              followUpBubbles: [
                ['好，已从 [pending-queue.json](data/pending-queue.json#L4-L19) 提炼最值得看的两条：一条是程序化角色动效拆解，另一条是本地沙盒零空转省流架构。'],
              ],
            },
            {
              key: 'B',
              label: '先存着，等我换好密钥再批量推过去',
              followUpBubbles: [['行，队列替你锁好了，换好密钥随时喊我重推。']],
            },
          ],
        },
      },
    ],
  },
  {
    id: 'x-ops',
    name: 'X 运营',
    variant: 'x-ops',
    preview: '今天早上的热帖回复推荐来了（...',
    computerStatus: 'sleeping',
    computerTask: 'Browser Draft Studio · Standby',
    routines: [{ id: 'xo-r1', title: 'Morning Reply Drafts (Top 5)', enabled: true }],
    knowledge: [{ id: 'xo-k1', title: '账号语气指南：克制、直接', meta: '避免 AI 腔', tag: '风格' }],
    quickPrompts: ['把第一条回复改得更短更犀利一点', '唤醒沙盒检查今日互动数据'],
    messages: [
      {
        id: 'xo-1',
        role: 'bot',
        paragraphs: [
          '今天早上的热帖回复草稿已写入 [reply-drafts.md](drafts/reply-drafts.md#L1-L26) 并同步至 [Notion 选题库](https://www.notion.so/roppo-ops)，目前沙盒已切入低功耗休眠（看右侧我的小 Roppo 正在打盹 zZ）。',
        ],
      },
    ],
  },
  {
    id: 'grassroots-team',
    name: '草台班子',
    variant: 'grassroots-team',
    preview: '好，按这个顺序没问题。选题 1 ...',
    computerStatus: 'running',
    computerTask: 'Shared Whiteboard · Multi-Roppo Crew',
    routines: [{ id: 'gt-r1', title: 'Weekly Topic Pitch Sync', enabled: true }],
    knowledge: [{ id: 'gt-k1', title: '本周内容选题池 (6 篇)', meta: '4 只 Roppo 协作中', tag: '协作' }],
    quickPrompts: ['让 X 情报和 Harness 审核对一下技术细节', 'Roppo 主理人帮我拍板排期'],
    messages: [
      {
        id: 'gt-1',
        role: 'user',
        paragraphs: ['这周我们先发多智能体极简 UI 拆解，再发沙盒省 token 实践，你们看行吗？'],
      },
      {
        id: 'gt-2',
        role: 'bot',
        senderName: 'X 情报',
        senderVariant: 'x-intel',
        paragraphs: [
          '最近两周社区对极简 Agent 界面的讨论热度很高，参考仓库 [Roppo](https://github.com/pythc/agent-hub) 的案例放第一篇非常合适。',
        ],
      },
      {
        id: 'gt-3',
        role: 'bot',
        senderName: 'Roppo',
        senderVariant: 'alex',
        paragraphs: [
          '好，按这个顺序没问题。初稿大纲已建在 [weekly-plan.md](docs/weekly-plan.md#L10-L32)，我让 `X 运营` 下午准备动效录屏。',
        ],
      },
    ],
  },
];
