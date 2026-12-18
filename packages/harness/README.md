# @roppo/harness

Roppo 的独立 TypeScript Agent 运行时。一个模型可以完成普通问答、连续调用工具或带多个助手工作。宿主也可以为角色选择不同模型。Node.js 最低版本为 22.19。

## 连接器与工具

从 `@roppo/harness/connectors` 导入 `ConnectorManager`。宿主通过 `register` 注册原生动作，或通过 `connectMcp` 接入 stdio、Streamable HTTP 服务。每个连接绑定主体与版本。将 `manager.bind(principal, grants)` 作为 `runHarness` 的 `connectors` 参数传入即可。

```ts
const grants = [{ connection: 'github', tool: 'issue_get', where: { number: 42 } }]
const scope = manager.bind('alice', grants)
const run = await runHarness({
  principal: 'alice', scopeKey: 'support', requestId, prompt, provider, store,
  connectors: scope, allowDelegation: true,
  roles: { analyst: { connectorGrants: grants } },
  codeMode: true,
})
```

单 Agent 可以省略角色和委派配置。启用渐进暴露后，大目录每次搜索最多展示三个匹配。下一轮携带最新匹配和 `toolExposure.inline` 指定工具的 schema。本任务先前发现的工具仍可直接调用，也能在同一段 Code Mode 程序里组合。每个任务默认记住 32 个激活动作，宿主可设 `toolExposure.maxActive`。超过上限时按最近一次发现的顺序淘汰最早项，重新搜索即可恢复。`tool_describe` 分页提供完整定义。`rootActions: []` 可让协调者只看到协作工具。每次执行仍检查当前任务授权。

普通 `runHarness({ tools, ... })` 默认会完整保存超过 32 KiB 的工具结果。渐进暴露和连接器默认内联 3 KiB。模型先看到预览、摘要哈希、`ref` 和保存范围，需要细节时用 `tool_result({ref, offset, limit})` 读取原始 JSON。偏移按 Unicode 码点计算。读取入口随首个引用出现。宿主工具占用同名时，回执中的 `reader` 给出实际入口。

`code_mode` 里的普通调用，如 `await tools.github__issue_get({number:42})`，可直接处理不超过 128 KiB 的已保存数据。更大的原件以引用交付。使用 `await tools.github__issue_get({number:42}, {receipt:true})` 可以直接取得该次子调用的回执，在代理之间传递小引用。每个子调用独立计入工具调用预算并执行适用的审批。其他任务读取连接器数据还须满足交接关系和当前资源授权。

| 原件策略 | 效果 |
| --- | --- |
| `resultRetention.inlineBytes` | 控制普通执行结果完整内联的字节数，最高 32 KiB。 |
| `resultRetention.maxBytes` | 限制单个留存原件的大小。超过显式上限的成功操作返回 `retained:false`、大小、原因和预览。 |
| `resultRetention.store` | 宿主可提供按主体、运行和引用寻址的 `OriginalBodyStore`，用稳定的 `id` 绑定存储位置。 |
| `resultRetention.ttlMs` | 到期即停止原件分页。SQLite 在打开数据库和写入新原件时清理到期载荷。其他存储负责物理清理。运行事件中的历史预览另按宿主审计策略保留。 |

文件型 SQLite 回执标记 `durable`，同一运行恢复后可以继续分页。SQLite 内存数据库标记 `process`，关闭该实例后数据消失。缺少执行账本时，回执标记 `invocation`，有效期到本次 `runHarness` 调用结束。自定义账本可用 `durability` 声明保证范围，未声明时显示 `unspecified`。

CLI 的 `--connector-profile FILE` 读取宿主配置，`--code-mode` 开启脚本，`--delegate` 开启助手。下面的配置把官方 GitHub MCP 服务绑定到指定账号和仓库。进程环境为源，配置中的环境变量名用于解析凭据。使用可写工作区时，将配置放在工作区之外。

```json
{
  "connections": [{
    "id": "github", "revision": "account-grant-1",
    "transport": {
      "kind": "stdio", "command": "github-mcp-server", "args": ["stdio"],
      "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "MY_GITHUB_TOKEN" }
    },
    "githubIssue": { "account": "alice", "repository": "example/project" }
  }],
  "grants": [{ "connection": "github", "tool": "issue_get", "where": { "number": 42 } }],
  "roles": { "analyst": [{ "connection": "github", "tool": "issue_get", "where": { "number": 42 } }] }
}
```

通用 MCP 可将 `githubIssue` 替换为 `"allowTools": {"remote.tool": "read"}`，再在 grants 里使用原始的 `remote.tool`。模型看到的名字形如 `docs__remote_tool`。HTTP 传输可用 `headerEnv` 把请求头绑定到环境变量。仅当返回值在同主体、同运行、同参数、同资源约束下等价时才启用 `shareReads`。外部权限或账号发生变化时，宿主应更新 `revision` 或撤销绑定，让新会话及历史结果适用新的授权范围。

## 安装并运行

在本目录执行 `npm ci && npm test`。构建后的 CLI 入口为 `node dist/cli/bin.js`。安装打包后的 npm 包会提供 `roppo-harness`。Roppo 源码仓库还提供 `node bin/roppo.mjs harness`。运行 `npm run test:packed` 会在另一个空项目中安装打包产物，再经安装后的 CLI 验收。

```sh
export HARNESS_MODEL=qwen3-8b
export HARNESS_BASE_URL=http://127.0.0.1:19272/v1
node dist/cli/bin.js capabilities
node dist/cli/bin.js run --workspace ./project --write --extended-files --request-id edit-01 \
  '查找 README.md 中的旧标题，按读取的版本修正，然后重新读取核对。'
node dist/cli/bin.js run --workspace ./project --write --delegate \
  '用两个助手审阅两个文件。助手若有修改建议，在自己的 writeFiles 中编辑，父任务核查后调用 apply_artifact。'
```

工作区目录须已存在。省略 `--workspace` 可进行纯问答。`--write` 启用按版本的写入，`--extended-files` 增加内容搜索、批量局部替换和写挂载支持的文件移动与删除。支持目录列举的挂载可搜索授权目录树；助手在自己的快照中搜索，命中按文件分组，共用一份路径和版本。`--output-schema FILE` 验证根任务的 JSON 输出，`--require-file PATH` 可重复使用，收尾时重新读取交付文件并记录内容摘要。`--require-change PATH` 在首次推理前固定该文件的内容摘要，收尾时检查新建或改动已经落盘。要求程序语义正确时，宿主可用 `acceptOutput` 运行独立验收程序并返回修正意见。

通过模型调用内置 `file_edit` 整体替换已有文件时，同一任务须先用 `file_read` 完整读取该路径的当前版本。读取可分页、乱序或并行，偏移量按 Unicode 码点计算。若有缺页，工具回执给出下一处待补读的偏移量。局部修改可直接用 `file_patch` 在指定版本上匹配原文。创建文件使用 `revision: "new"`。助手与父任务各自记录读取范围，父任务仍可按基线版本应用助手已提交的完整提案。

可用 `file_list({directory, glob: "**/*.ts"})` 查找文件，再用 `file_search({query, regex: true, contextLines: 1})` 查找 RE2 正则。路径列表可含文件和子目录，与 `directory` 同时传入时取交集。助手的候选始终来自自己的快照。同一批助手同时搜索同一授权快照和相同参数时共用正在进行的搜索；独立调用直接执行。拿到命中后调用 `file_read({path, revision, startLine, lineCount})`。行号从 1 开始，字符页继续用 `nextOffset`。范围内有重复原文时，在每项替换上设置包含首尾的 `startLine`、`endLine`。

本地可写扩展工具提供 `file_change({action: "move", path, revision, to})` 和 `action: "delete"`。移动要求目标目录存在、目标文件缺席且位于同一文件系统。SDK 挂载可通过 `changeFile` 提供同样的条件修改。

`run --workspace DIR --write --shell` 允许主 Agent 以当前用户权限在可信项目运行通用命令。用 `job_start` 开始，`job_status` 查看结果，`job_stop` 停止。需要继续输入时启动参数加 `inputMode: "pipe"` 或 `"terminal"`，再用 `job_input({jobId,text,eof})`。终端依赖可选的 node-pty 平台包，管道使用 Node 原生接口。普通运行默认只挂载显式授权的工具。SDK 宿主可继续注入自己的 SandboxDriver。

在支持会话作业的驱动中，`job_start({command, background:true})` 为根任务的具名会话启动非交互命令。独立 CLI 使用相同的 `--session`、数据库、工作区和授权可以从另一个进程查询或停止它。初始回执给出作业号和观察到的状态。读取 `job_status` 的终态和退出码可以判断测试是否通过。默认的命令寿命仍限本次运行。

## 模型连接

| HARNESS_PROTOCOL | 基础 URL 示例 | 行为 |
| --- | --- | --- |
| `chat-completions`（默认） | `http://127.0.0.1:19272/v1` | OpenAI 兼容的工具调用和回执 |
| `responses` | `https://api.openai.com/v1` | OpenAI Responses，按调用 ID 配对，保留后续轮次需要的协议状态 |
| `anthropic` | `https://api.anthropic.com/v1` | Anthropic Messages，保留内容块和签名 |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta` | Google Gemini generateContent 和 streamGenerateContent，保留 functionCall、functionResponse 与 thoughtSignature |

`HARNESS_API_KEY` 由宿主提供。省略基础 URL 时按选定协议使用其默认服务。`--stream` 将正文增量输出到 stderr，stdout 始终用于最终 JSON。`HARNESS_STREAM=1` 可启用流式传输而仅打印最终结果。工具只有在模型完成本轮响应且参数通过校验后才进入执行。

```sh
HARNESS_PROTOCOL=gemini HARNESS_MODEL="$MY_GEMINI_MODEL" HARNESS_API_KEY="$GEMINI_API_KEY" \
  HARNESS_BASE_URL=https://generativelanguage.googleapis.com/v1beta \
  node dist/cli/bin.js run --workspace ./project --stream '读取 README.md 并概括用途。'
```

Gemini 保留模型返回的签名历史。Roppo 的同一对话可切换 SSE、JSON 输出约束和每轮输出上限。续接会核对原模型、端点、项目请求头和凭据指纹。更换凭据，或旧记录缺少该绑定时，需要新开对话。

### 模型容量、费用和重试

宿主用 `contextWindowTokens` 指定输入与输出共享的窗口，`maxInputTokens` 指定独立的输入上限，`maxOutputTokens` 是本轮输出预留。Harness 按最终请求计算工具 schema、协议字段和要回放的模型状态。超过窗口时先重新选择历史并复算。必须保留的指令、任务和工具协议仍放不下时，记录 `model.admission_rejected`，本次生成请求数为零。

```ts
const provider = createModelProvider({
  protocol: 'responses',
  model: deployment.model,
  baseUrl: deployment.baseUrl,
  apiKey: deployment.apiKey,
  contextWindowTokens: deployment.contextWindowTokens,
  maxOutputTokens: 1024,
})
```

该配置会调用 Responses 的 `/responses/input_tokens`。计数服务需要支持当前模型和请求格式。其他部署可传 `tokenCounter: { id, count(wireBody, signal) }`，返回 `{tokens, kind: 'exact' | 'upper-bound'}`。已验证分词器每个请求字节至多产生一个 token、且模板额外开销有已知上限时，可用 `utf8TokenUpperBound(overhead)`。普通兼容端点若没有声明窗口，仍执行协议字节限制，并处理服务端报告的上下文超限。CLI 的 `HARNESS_CONTEXT_WINDOW_TOKENS` 设置共享窗口，`HARNESS_TEMPLATE_OVERHEAD_TOKENS` 启用上述字节上界。[Responses 输入计数规范](https://developers.openai.com/api/docs/guides/token-counting)

严格运行预算用 `limits.maxTokens` 和 `limits.maxCostMicros`。有计量时，`meteredProvider` 按本次输入与输出预留报价。只有部署额度的旧适配器继续按固定上界预留。子任务默认给根任务保留其最近一次调用的整笔报价和一个模型步骤。宿主可以用 `parentReserveTokens` 和 `parentReserveCostMicros` 指定保留额。未上报用量的已发送请求消耗全部预留额。

内置适配器默认每轮最多尝试三次（含首次），支持 `modelRetry: {maxAttempts, baseDelayMs, maxDelayMs}`。限流、暂时性服务故障和中断的流使用带抖动的限次退避。`Retry-After` 同时支持秒数和 HTTP 日期，等待超过宿主上限即结束尝试。上下文超限须缩小请求再发送，鉴权及参数错误立即反馈。每次生成独立准入、计量并受原运行截止时间约束。宿主从 `model.failed` 事件读取分类、HTTP 状态、请求 ID、部分输出和用量状态。[HTTP Retry-After 规范](https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3)

流式 UI 可用 `onText(delta, taskId, step)` 标记增量来源，收到 `onTextReset(taskId, step)` 后删除该次尝试的临时文本。账本同步记录 `model.output_discarded`。只实现旧版追加回调的宿主，在已显示部分文本后结束该次失败请求。外部写操作仍依据工具回执恢复，结果未明时须先核对。

## 嵌入宿主

```ts
import { createModelProvider, createWorkspace, runHarness, SqliteRunStore } from '@roppo/harness'

const project = await createWorkspace('./project', { writable: true, extendedTools: true })
const store = new SqliteRunStore('./private/run-ledger.sqlite')
try {
  const run = await runHarness({
    ...project,
    store,
    provider: createModelProvider({ protocol: 'chat-completions', model: 'qwen3-8b',
      baseUrl: 'http://127.0.0.1:19272/v1' }),
    principal: 'local-user',
    requestId: 'review-01',
    prompt: '请委派调查并核对结论。所有修改先以提案提交。',
    allowDelegation: true,
    asyncTeam: true,
    roles: { reviewer: { tools: ['file_read'], instructions: '给出可复核的证据', maxSteps: 4 } },
    limits: { maxSteps: 30, maxToolCalls: 60, maxDepth: 2, maxChildren: 4, concurrency: 2 },
  })
  console.log(run.status, run.output)
} finally {
  store.close()
}
```

`principal` 由宿主认证。`scopeKey` 必须绑定工作区、账号、授权和适配器配置版本。本地工作区提供自身的范围指纹，增加其他连接、回调或工具时，宿主应把它们的非机密绑定标识并入范围。用户身份、额度或权限不能由模型自行声明。

## 串行与并行 Todo

在 `runHarness` 中传入 `todos: true` 即可启用清单。默认保持原有工具列表。每个任务有独立清单，助手的角色工具范围仍然生效。宿主也可单独使用 `todoTools`、`writeTodos`、`readTodos`、`todoReceipt` 和 `todoGuidance` 接入自己的存储与界面。

```js
let board = writeTodos(undefined, { items: [
  { id: 'source', title: '核对输入数据' },
  { id: 'chart', title: '制作图表', after: ['source'] },
  { id: 'summary', title: '整理指标', after: ['source'] },
  { id: 'check', title: '核对图表与指标', after: ['chart', 'summary'] },
] })
board = writeTodos(board, { updates: [{ id: 'source', status: 'completed' }] })
const result = todoReceipt(board, true) // ready 为 ['chart', 'summary']
```

- `todo_write` 用 `items` 追加步骤，默认没有前置条件。需要串行执行时，显式填写 `after` 中的前置步骤 ID。用 `updates` 按 ID 更新字段，省略 `after` 保留原依赖，传 `[]` 清除依赖。用 `remove` 删除 ID。三类操作在同一批次验证，删除被依赖的步骤时需同时调整关联项。可附带当前 `revision` 避免覆盖较新的修改。
- 支持 `pending`、`running`、`completed`、`blocked`。前置任务完成后才能将后续步骤标为进行中或完成。并行只表示多项工作已就绪。启用委派时，主 Agent 会收到可选的分工建议。写清单不会调度任务，子任务返回也不会改变父清单状态。
- `todo_read` 可按 `id`、`filter`（`all`、`ready`、`blocked`）或 `since` 版本号读取。增量结果中的 `removed` 列出删除的 ID，游标过期时 `reset: true` 表示需替换旧视图。恢复运行时，SDK 依次重放日志中已确认的清单变更。新运行从空清单开始。

## 多 Agent 协作

- `delegate` 提交一组任务后等待全部报告。每项含 `prompt` 和 `files`，可指定 `key`、`after`、`role`、`writeFiles`。依赖图先验证未知节点和环。下游收到成功的直接上游报告。如果双方获准读取同一文件，上游提交的候选版本会进入下游的私有快照，供其用 `file_read` 或已授权的 `file_search` 核查。多名直接上游对同一路径提交不同版本时，该下游任务报告冲突。继续编辑候选版时，新提案以候选版为基线，根任务按版本顺序应用。上游失败会阻止依赖它的任务继续执行。
- 新运行默认保留合计不超过 3 KiB 的一批报告原文。长报告返回 `taskId`、`preview`、`characters` 和 `nextOffset`。只需结尾时，可按总字符数直接定位最后一页。有省略时才向同步调用方展示 `task_result`。父任务和显式声明了该上游依赖的助手可在本次运行中调用 `task_result({id, offset, limit})` 继续读取，偏移按 Unicode 码点计；`section: "artifacts"` 分页取提案元数据。宿主日志保留完整报告。有连续会话时，根会话历史按原内联上限保留本轮已交付的报告，下一轮可以据此继续提问。SDK 的 `reportDelivery: "inline"` 可使用原交接方式进行对照。
- `--async-team` 或 SDK 的 `asyncTeam: true, allowDelegation: true` 开放 `spawn_tasks`、`wait_tasks`（任一或全部）、`task_result`、`message_task` 和 `stop_task`。父任务仅能控制自己的直接子任务。取消会沿子树传播。父任务准备结束时会等待尚未领取的结果并进行汇总。
- 同一父任务下，启用异步团队的 SDK 助手可用 `message_peer({id,text,question:true})` 提问。对方用 `replyTo` 指向原消息，根任务用 `team_board({since})` 按游标读取变更。同级消息在 SDK 中于模型轮次边界投递，双方须有兼容的文件版本和依赖授权。自定义读取器及连接器角色的宿主可通过 `PeerTeam` 和 `PeerInbox` 在发送与投递时检查各自授权。
- Roppo 普通模式复用 `assistant_message`。子助手通过 `{scope:"peer",list:true}` 查询同伴，发送时指定 `id` 和 `message`。主助手通过 `team_status` 查看阶段、等待对象和交付物引用。普通通知进入收件箱，待答问题可唤醒同一任务已完成的助手。用户停止后会撤销待投递消息。宿主重启后，只有明确恢复的助手才继续读取保留消息，投递结果不确定时会标记需要协调。
- 默认最多委派一层。`--depth N` 可开启嵌套。各助手拥有独立消息、任务 ID 和工具授权，可读取指定版本的快照。`writeFiles` 必须是其输入文件的子集。私有文件提案保留原始版本、修改内容和摘要。父任务用 `apply_artifact` 在原始版本仍匹配时提交到工作区，冲突会生成可读回执。多文件提案逐文件应用。
- 开启扩展文件工具后，有写权限的助手可从搜索命中取得版本，直接用 `file_patch` 提出局部更改。父任务收到候选后，可用 `read_artifact({id, view: "change"})` 审阅修改。单处分歧返回原文和替换文本，多处分散修改按行分成独立 diff hunk。使用 `view: "hunks"`、`offset` 和 `limit` 按 hunk 索引分页；超大重写可按提示切到文件页。`view: "file"` 支持 `offset`、`limit`，返回完整候选的指定页。省略选项时，分散修改优先展示 hunk，小型单处修改沿用完整结果。
- 多份提案一起审阅可调用 `read_artifact({ids: [id1, id2]})`。一次接受 1 至 8 个 ID，`items` 按首次出现的顺序返回各自的改动摘要。格式错误用从 0 开始的输入索引标记，找不到的 ID 返回 `unavailable`。同类错误共用一条修正提示，其他项仍可读取。单项和批量都支持 `view:"file"`，同一偏移和页长分别作用于每个文件。越界项返回本文件的最大合法偏移。应用时每次传一个已审阅的 ID。
- `--steps`、`--max-children`、`--concurrency`、`--timeout-ms` 管理整次运行的资源。SDK 可限制工具调用数和角色模型轮数。模型步骤、工具调用和失败尝试均有记录。跨层等待会释放推理槽。角色还可指定 `outputSchema`，上游报告通过校验后才会交给依赖任务。
- 需要严格 token 或金额上限时，模型适配器须提供每次推理的保证上界。已知部署上限可用 `meteredProvider` 或 CLI 的 `HARNESS_CONTEXT_TOKENS`、`HARNESS_MAX_OUTPUT_TOKENS` 绑定。金额还须配置输入和输出每百万 token 的价格，单位为货币最小计量的百万分之一（例如美元的 microdollar），用 `HARNESS_INPUT_MICROS_PER_MILLION`、`HARNESS_OUTPUT_MICROS_PER_MILLION` 指定。`--max-tokens` 与 `--max-cost-micros` 在并发推理前预留额度。缺失用量的请求消耗预留额。模型端的上下文和输出上限须与宿主声明相符。

## 可选的阶段记录与恢复

宿主可按需加载 `@roppo/harness/team`。`decideTeam` 是纯函数，只处理显式传入的派工、阅读、验收、重开和停止记录。它不会创建 Todo、调用模型或安排助手。下例使用已有的 SQLite 连接 `db`，记录宿主已分配的任务。

```js
import { SqliteTeamJournal, recoverTeam } from '@roppo/harness/team'

const roles = [{ role: 'author' }]
const journal = new SqliteTeamJournal(db, {
  principal: 'demo', conversationId: 'c', runId: 'r', parentInstanceId: 'lead', generation: 1
}, roles)
journal.apply({
  commandId: 'reserve-a', expectedRevision: 0,
  command: { type: 'start', role: 'author', id: 'job-a', actor: 'instance-a' }
})
const progress = recoverTeam(journal.read(), roles)
```

- 把任务预留和 `apply` 放在同一连接的外层事务里，提交后再启动任务。重复命令沿用原 ID，同 ID 不同内容会被拒绝。不同父实例或代次使用不同作用域。内存状态本身无法跨进程恢复。
- 宿主负责核实身份、报告摘要、权限和执行结果。阅读偏移是 UTF-16 半开区间。显式设置 `independentReview: true` 时，须通过 `after` 指定来源，并为双方提供稳定的助手身份 `actor`。复核者必须与每个直接来源的作者不同。
- Roppo Direct 使用同一套状态转换，把记录保存在原会话数据库。部署配置 `execution.direct.teamRecovery` 默认 `off`。显式设置 `read-only` 可恢复能核验的团队工作，`review` 还支持阶段确认卡，`reconcile` 额外核对已保存的连接器回执和已结束的命令。未知写入不会自动重发。该开关控制新请求的恢复能力，不授予工具权限。
- 首个启用恢复的 Direct 团队请求会把宿主数据库升至版本 30。请先停止旧写进程并备份。关闭开关仅影响新请求，在途请求仍使用创建时的模式。旧版宿主无法打开升级后的数据库。不要通过修改版本号降级。

## 运行记录与恢复

CLI 默认使用 `$XDG_STATE_HOME/roppo-harness/runs.sqlite` 或 `~/.local/state/roppo-harness/runs.sqlite`。每条命令均可用 `--db PATH` 选择数据库，数据库须位于模型工作区之外。它包含执行所需的模型记录和工具回执，应按工作数据管理。CLI 领取运行后立即在 stderr 给出 run ID。相同主体和请求键重复提交会返回原运行。改变绑定或输入时会拒绝复用。

```sh
roppo-harness status RUN_ID
roppo-harness metrics RUN_ID
roppo-harness events RUN_ID --follow --after 14
roppo-harness events RUN_ID --wire --after 0 --limit 50
roppo-harness message RUN_ID --task TASK_ID --id note-1 '改用刚确认的验收条件'
roppo-harness stop RUN_ID --task TASK_ID
roppo-harness artifact RUN_ID --id ARTIFACT_ID
```

- **逐操作审批。** `run --approve-tool file_edit --approval-timeout-ms 300000` 启用文件编辑审批。订阅者从 `approval.requested` 获取 challenge，以 `approval RUN_ID --id CHALLENGE` 读取待执行参数，核对后附加 `--decision allow` 或 `--decision deny`。决定绑定主体、运行、任务尝试、操作、参数摘要、授权指纹和截止时间，持久化后可重连读取。
- **订阅和计量。** SDK 的 `subscribeRun(store, principal, runId, {after, signal})` 及 CLI 的 `events --follow` 按已消费的序号续读。`runMetrics` 和 CLI 的 `metrics` 汇总父子及重试的推理、工具、耗时、用量。可用数据覆盖次数由 `metered`、`cacheReported` 和 `costReported` 标记。
- **进程中断。** 使用原来的 prompt、请求 ID、工作区、工具、模型等参数重新执行 `run`，并添加 `--resume`。本地 SQLite 核验前一写入者已经退出，按已确认的模型决策、原始文件快照和工具回执恢复。旧进程存活、身份未知或权限改变时会拒绝接管。
- **外部写入缺少回执。** 用实际外部记录确认结果后运行 `reconcile RUN_ID --operation OP_ID --outcome '{"executed":true,"result":{...}}'`，或在确认未执行后提供 `{"executed":false}`。再用原参数 `run --resume`。未知操作不会自动重发。
- **重试失败分支。** 用 `retry RUN_ID --task TASK_ID --id RETRY_KEY` 准备，然后 `run --resume`。重试保留原预算、成功兄弟和已确认的上游效果，并使受影响的依赖与汇总重新运行。存在未知外部写、已发生的下游不可逆写或会话已推进时，运行时会拒绝局部重算。
- **连续对话。** `--session ID` 将独立请求组织成按顺序执行的会话，后续使用新请求键。主体、工作区、模型等绑定必须一致。一个会话同时只允许一个活动轮次，仅已完成的轮次进入后续历史。运行检查点与会话记录用于本次执行和显式会话续接。

## 模块、扩展与验证

| 目录 | 主要接口与职责 |
| --- | --- |
| `src/contracts` | 模型、工具、运行、工作区、账本与版本化事件协议；`wireEvent`、`parseRunEvent` |
| `src/runtime` | 准入、推理循环、工具调度、父子协作、角色、预算、控制命令、验收和恢复 |
| `src/providers` | 四种模型协议与 SSE 解析、终止校验、用量与可选费率 |
| `src/environments` | 本地文件、快照、私有提案及宿主可注入的沙箱端口 |
| `src/connectors` | 官方 MCP SDK 的 stdio 与 Streamable HTTP；宿主授权表决定工具名、主体和读写范围 |
| `src/executors` | 可选的原生 Codex／Claude CLI 任务。宿主显式指定可执行文件、授权、状态目录和模型。模型步数和费用由原生 CLI 管理 |
| `src/storage` | SQLite WAL、写入者身份、请求去重、执行检查点、会话与选择性重试 |
| `src/cli`、`test`、`bench` | CLI、协议与故障测试、真实模型工作流及公开基准驱动 |
| [`experiments`](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/packages/harness/experiments/README.md) | 历史实验的背景、逐次观察值、失败样本、结论与推送留档方法 |

新增工具时，参数错误优先返回出错字段和一种可执行的修正方式。批量读取将预期的单项错误留在对应项里，同一错误的提示只返回一次。成功回执保持精简。

读取 Git 中的固定版本可使用 `await createGitWorkspace(repository, ref)`。`ref` 默认是 `HEAD`，挂载时解析为不可变的树对象。挂载支持裸仓库、本地目录分页、文本搜索和按文件选择的子任务快照。符号链接与子模块均不在授权范围内。缺失对象会报错；驱动只读取本地对象。需要读取未提交更改时，使用 `createWorkspace` 挂载工作目录。

宿主可用 `createFileSystemWorkspace(driver, options)` 接其他文件系统。驱动提供稳定的挂载标识及一次性批量快照，按能力增加目录分页和单文件条件写入。内核负责校验路径、内容摘要、作用域、大小及写入回执。远端驱动自行核验传入的主体与操作标识。临时项目或契约测试可用 `createMemoryWorkspace(initialFiles)`。`createWorkspace` 面向可信本地项目。它支持可见 UTF-8 项目文件和按摘要的条件写入。进程级隔离由外部环境提供。MCP 通过 `connectMcpTools({principal,namespace,transport,allowTools})` 在宿主建立，加入对应主体的根工具，并在退出时调用 `close()`。MCP 凭据与 stdio 配置始终由宿主提供。

普通模型 API 可独立驱动整段执行。需要复用外部原生 Agent 时，可从 `@roppo/harness/native` 导入 `createNativeExecutor`、`createExternalExecutorTool`，并显式提供已安装的 CLI。已有根入口保持兼容。

原生 CLI 使用独立的显式授权。Codex 模式使用其自身的主机只读能力，逐文件授权不等同于该模式。Claude 的 prompt-only 模式关闭工具。外部运行可能产生无法由内核强制限制的推理费用，配置硬用量上限的运行会拒绝此类工具。沙箱驱动、Roppo 自定义业务工具、自动上下文压缩和跨会话检索记忆均未在此实现。

## 设计依据与实现取舍

| 工程问题 | 本项目的选择 | 一手资料 |
| --- | --- | --- |
| 谁控制运行，谁提供环境？ | Roppo 管理产品会话、用户授权和工作区。Harness 管理运行、工具决策和事件。SDK 可以在没有文件系统的情况下完成任务。 | [OpenAI Agents API 架构](https://developers.openai.com/api/docs/guides/agents-api/architecture)、[Microsoft Agent Harness](https://learn.microsoft.com/en-us/agent-framework/concepts/harness) |
| 单个模型与团队如何共用内核？ | 根任务与子任务使用相同的模型循环。自研的父子调度、角色授权和共享预算负责协调并发。把委派留作可选能力，便于用同一任务实测其开销。 | [Codex 多 Agent 控制器源码](https://github.com/openai/codex/blob/main/codex-rs/core/src/agent/control.rs)、[Anthropic 工作流与 Agent 模式](https://www.anthropic.com/research/building-effective-agents) |
| 如何判断中断前做了什么、交付是否正确？ | 自研运行账本、写入回执和子任务提案，通过 SQLite 事务持久化。宿主可提供独立验收程序，基准从磁盘读取实际交付物。 | [Anthropic 长任务实践](https://www.anthropic.com/research/effective-harnesses-for-long-running-agents)、[OpenAI Harness engineering](https://openai.com/index/harness-engineering/) |
| 哪些底层能力复用开源项目？ | MCP 连接和传输用官方 TypeScript SDK，JSON Schema 校验用 Ajv，事件流分帧用 eventsource-parser，版本化文件从 Git 对象读取。各模型适配器负责把工具结果和签名按原协议送回模型。 | [MCP 工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)、[Gemini 函数调用](https://ai.google.dev/gemini-api/docs/function-calling) |

### 局部编辑失败和公开测试

`file_patch` 在匹配为零、多处、版本过期或同批修改重叠时，拒绝整批写入。已授权文件的工具回执含当前版本、失败编辑的下标、精确匹配次数和有界的真实源码片段。片段从 `offset` 开始，`focusOffset` 指向匹配或参照位置，均按 Unicode 码点计数。没有可靠参照时会明确标注从文件开头展示。可从片段复制一个唯一的原文片段并重新生成新文本。

在可信工作区可以用固定命令开启交卷检查。下例使用项目的 npm 测试脚本。

```sh
roppo-harness run --workspace ./project --write --extended-files \
  --public-test-command '["npm","test"]' '修复问题并验证公开测试。'
```

宿主通过 SDK 的 `publicTests: { id, run(context) }` 也可接入已有的测试环境。根 Agent 用无参数的 `run_public_tests` 运行获准套件，读到失败结果后可以继续修改。最后一次可能的写入（包括应用助手提案）会使旧的通过回执失效；成功交卷需要当前运行上的新通过回执。工具遵循现有的预算、授权、审批与写入中断恢复规则。测试回执证明该次公开测试结果，独立的交付校验仍可用 `acceptOutput` 配置。宿主应为并发运行分配独立工作区，并随测试配置的变更更新绑定 ID。

CLI 的测试命令在指定工作区直接执行固定 argv，默认限时 60 秒，通过 `--public-test-timeout-ms` 调整。模型无法传入命令或参数。测试可能执行项目中的代码；对外部项目可指定宿主控制的容器执行器。命令只接收 PATH、语言、临时目录和 Windows 系统目录，输出保留末尾的失败信息。SDK 可使用 `createPublicTestCommand` 构造相同的本地适配器。

### 仓库修复验收

当宿主有可以重复执行的 issue 复现程序时，可以给根任务设置 `repositoryRepair`。宿主提供策略版本 `id`、返回工作树内容标识的 `snapshot(context)`，以及返回 `{ passed, output }` 的 `verify(context)`。首次推理前保存初始树和行为，每次交卷时再验证当前树。起初失败、发生改动且复现通过，记录为 `repository.repaired`。起初已通过、树内容一致且复验通过，记录为 `repository.already-satisfied`。未通过的观察会反馈给模型，沿用现有输出修正预算。策略能与公开测试、指定交付文件和 `acceptOutput` 一起使用。

本地 Git 根目录可用 `--repair-check-command '["/path/to/host-issue-check"]'` 设置固定命令。探针由宿主管理，应位于工作区之外，以只读方式验证用户报告的具体行为。退出 0 表示通过，1 表示复现问题，其他退出状态表示无法验证。使用受信任的检出目录或连接已有隔离执行环境的宿主命令。CLI 对 Git 跟踪文件和未忽略的新文件计算内容、路径、可执行位和符号链接目标的摘要。包含子模块或独立文件系统时，SDK 宿主可提供与实际交付范围相符的 `snapshot`。

同步和异步委派均在创建任何子任务前检查整批角色。省略角色会使用默认助手，未注册的名称会随可用角色提示返回。运行指标的 `children.created`、`children.withInference`、`children.completed` 按子任务去重。某一任务在同一文件版本上重复提交相同失败锚点，或重复同类参数错误时，每三次失败在工具回执中附上调整建议，并记录 `task.progress_hint`。成功分页不计入失败。同一失败累计到六次且还有其他获准动作时，运行时让模型用一轮尝试其他方法，随后恢复原工具。该轮给出的简短计划会回到执行循环。

### Task context and session evidence

`runHarness` projects each task's original messages independently. Its default working window is 64 KiB of serialized messages and tool definitions. Required instructions and user input can expand this default. Set `contextBytes` for a hard limit, or use `0` for full-history replay. The CLI accepts `run --session day --context-bytes 16384`. A role may set a narrower `contextBytes` for its model. Provider token admission and cost limits still apply to the projected request.

The projection keeps task instructions, the current request, user control messages and complete call/result groups. Older material enters as ranked verbatim passages. An oversized result keeps its call ID and can be searched or paged with `context_recall`. The runtime allows two successive recall rounds before returning the decision to the model. `context.compacted` records the local input/output bytes, selected references and archived session revision. SQLite indexes earlier committed turns under the session principal and binding. Short sessions stay inline. Database schema 5 upgrades schemas 1–4 transactionally.

A child can cite a local passage such as `m3.0` or a tool receipt that produced a visible passage in its final report. Its direct parent receives up to four cited originals with the child task ID, inline when they fit or through `task_result` with `section: "evidence"`. A dependent sibling receives the declared upstream report. Read the [paired local evaluations](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/packages/harness/experiments/2026-12-03-context-memory/README.md) for the measured scope and failure cases.
