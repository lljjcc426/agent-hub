# Roppo Connector Manager 设计方案

设计提案 · 2026-12-03 · 面向 Roppo Chat、团队 Worker 和独立 `@roppo/harness`

**建议把 Connector Manager 做成宿主可嵌入的 TypeScript 模块。** 它把“这个账号连着什么服务”转换成“这个任务此刻能对哪些资源做哪些操作”。连接、凭据和供应商会话由宿主管理。每个 Agent 只收到自己能用的动作、完成任务需要的字段，以及有权打开的结果引用。发现工具、裁剪权限、分配配额和整理回执均由确定性代码完成，连接器自身引入零次模型推理。

首批选择 GitHub 的仓库只读查询和飞书的消息读取、原会话回复。GitHub 用来验证多个助手共享证据，也可对照同一动作的 REST 和 MCP 实现。飞书用来验证原生插件的事件身份、目标会话、外发授权和回包丢失。

## 1. 两个分支给出的边界

定稿时核对远端 `main@bdf5d8b` 和 `codex/harness-tools-dev@dd248df`。前者是后者的祖先，两者相差 66 个提交。本地主工作树当时比远端主线落后 4 个提交，以下结论使用两条远端分支对应的 Git 对象。[主线快照][main-tree] · [harness 快照][harness-tree]

| 已有实现 | 对设计的约束 |
| --- | --- |
| 主线 `ConnectorManagement` 是 `SourceRegistry`、settings 和 onboarding 上的配置及诊断视图。`/api/connectors` 已有用户入口，事件、回复、历史、文件与出站 MCP 在视图中有独立含义。 | 继续沿用连接页面、配置修订号和来源权限。一次认证成功只能说明账号状态，提供商对某项操作的回执才是该次执行的证据。[管理视图][management] · [HTTP 入口][server] · [来源注册表][sources] |
| 主线 `ToolConnections` 已按任务检查连接、列举工具、提供单工具 schema、校验参数、保存请求回执。`withProgressiveTools` 延迟完整描述，但仍向模型列出各工具的名字和摘要。 | 旧调用入口可以过渡使用。大目录仍需先按任务筛选，再决定哪些名字进入模型。通用 MCP 的读写分类采用本地受信配置，旧 `permission()` 使用的远端提示不足以作为子任务的只读授权。[工具连接][tools-main] · [渐进式工具][progressive] |
| 主线 GitHub 使用 `github-access/current`，Office MCP 按应用种类保存 Linear、Notion 授权并合并刷新。飞书已有 `message_read`、`thread_read` 及独立的 `deliver`，群消息有持久收件箱。 | 桥接时绑定具体连接实例和原有权限。历史的“当前账号”不能直接推广成任意用户的默认账号。出站动作和入站订阅分别授权。[GitHub 账号][github-main] · [Office 授权][office] · [飞书插件][feishu] · [飞书收件箱][inbox] |
| 分支 `connectMcpTools` 支持 stdio、Streamable HTTP、分页发现、输入输出校验和目录变化失效。它要求 `context.runId === context.taskId`。子任务构造优先选 `workspace.tools`，仅在没有快照且父任务是根时才询问 `childTools`。 | 单改 MCP 判定或给角色添一个工具名，都无法让拿着文件快照的助手正确操作外部资源。应新增与文件挂载独立的任务连接绑定，再组合两类工具。[MCP 适配器][mcp-local] · [子任务构造][child] |
| 网页 Direct 的 `connections(owner)` 对助手返回空集，根任务写入前复核工具版本。API 后端自己组装模型请求。新提交 `dd248df` 也把原生 Codex Direct 的宿主工具交给 harness 派发，原生客户端持有模型会话和历史。两处仍按宿主工具名判定并行读。 | 独立 SDK、网页 Direct 的 API / 原生两条路径、团队 Worker 都要接。候选工具和回执必须进入实际模型请求，外层调度器与内核必须使用同一读写分类。[Direct 授权][direct] · [Direct 调用][direct-call] · [API 请求][api] · [原生 Direct][native] · [Worker 入口][worker] |

## 2. 参考实现与选型

| 参考 | 采用的部分 | Roppo 的取舍 |
| --- | --- | --- |
| MCP 规范、官方 TypeScript SDK、Ajv | 标准工具发现与调用、分页、结构化结果、JSON Schema 校验。2026-07-28 修订将目录缓存范围和有效期纳入协议。 | **直接复用项目锁定的 SDK 1.32.2 和 Ajv 8.20.0。** 本地安装的 SDK 声明最高协议修订为 2025-11-25。首版按实际协商版本工作，保留现有目录变化处理。新版缓存提示经独立兼容测试再启用。两种 schema 方言分别按声明校验。[现有包依赖][pkg] · [MCP 2025 工具规范][mcp25] · [MCP 2026 工具规范][mcp26] · [官方 SDK][sdk] · [Ajv 方言说明][ajv] |
| Anthropic Tool Search、Composio Toolkits | 前者按需加载 schema，后者在会话准许的工具集内发现动作，支持为同一服务指定连接账号。 | **自研任务目录与授权投影。** 吸收按需发现和固定账号的设计，使本地模型、单 Agent 和多种云模型都能使用。Composio 可作为将来的可选上游适配器，首版运行与授权判断在本地完成。[Anthropic 工具发现][anthropic] · [Composio 工具集][composio] · [账号绑定规则][composio-bind] |
| GitHub 官方 MCP Server、飞书官方 Node SDK | GitHub 支持限定工具集和只读模式。飞书 SDK 已在 Roppo 用于事件等平台能力。 | **复用官方实现与现有插件。** GitHub 只读路径继续叠加本地仓库范围，飞书沿用现有身份、群组准入和回执。新增平台时，优先选能表达所需范围、效果和回读能力的官方 MCP 或 SDK。[GitHub MCP 配置][github-mcp] · [飞书 SDK][lark-sdk] |
| Nango、OAuth 规范 | Nango 提供托管凭据和刷新。OAuth 安全最佳实践及 MCP 授权规范定义授权码、PKCE 和目标资源等约束。 | **MCP OAuth 先用现有官方 SDK 与 Office 流程。** 会话归属、撤权、刷新并发和凭据存储接口由 Roppo 负责。Nango 可由部署方显式接入作授权后端。其服务端仓库采用 ELv2，云服务与自托管也有功能差异，首版不把它打包进 Apache-2.0 内核。[Nango Auth][nango] · [项目说明][nango-repo] · [许可证原文][nango-license] · [OAuth BCP][oauth] · [MCP 授权][mcp-auth] |

执行账本、任务授权、结果访问、重试与历史回放直接影响 Roppo 的父子任务语义，归自己维护。传输协议、OAuth 协议细节、供应商 API 和 schema 验证交给成熟库。初版沿用现有 SQLite 与进程内调度，通过宿主端口替换存储。若部署变为多个写入实例，再引入满足相同原子条件的共享存储。仅增加 Agent 数量不要求部署新的网络服务。

## 3. 模块与开发者接口

```mermaid
flowchart LR
    A["网页 Direct / 团队 Worker"] --> H["Roppo 宿主桥"]
    S["独立 SDK / CLI"] --> B["任务绑定与工具投影"]
    H --> B
    H --> O["已有连接、凭据与业务权限"]
    B --> M["Connector Manager"]
    M --> G["授权与动作目录"]
    M --> E["调用、回执与结果读取"]
    E --> D["MCP / 原生适配器"]
    O --> D
    D --> P["GitHub / 飞书 / 其他服务"]
    P --> I["事件适配器与收件箱"]
    I --> H
```

下表是建议的代码归属。首版随现有 `@roppo/harness` 打包，增加显式 `./connectors` 导出。独立使用者可以调用 Manager 的类型化 API，也可以挂载到 `runHarness`。

| 模块位置 | 唯一职责与边界 |
| --- | --- |
| `packages/harness/src/connectors/contracts.ts`、`manager.ts` | 定义连接、动作、授权、回执及宿主端口。Manager 组织调用顺序。这里不依赖 Roppo 的 `Runtime`、数据库驱动或服务商 SDK。 |
| `connectors/catalog.ts`、`grants.ts` | 按授权筛选目录、固定 schema 版本、映射模型工具别名。计算父子授权交集并在使用时复核。目录保存可检索的动作元数据，账号真值由宿主提供。 |
| `connectors/execution.ts`、`results.ts` | 前者负责操作身份、截止时间、限流、同范围在途读复用和写入状态转换。后者负责字段投影、结果归档、引用权限与分页。持久化经宿主端口。 |
| `connectors/adapters/mcp.ts` | 从现有 MCP 文件抽出协议客户端、工具发现与调用。原 `connectMcpTools()` 保持原签名和仅根任务语义。新入口只有取得宿主绑定后才能执行。 |
| `packages/harness/src/runtime/connector-tools.ts` | 把任务绑定映射为 `HarnessTool`，向本轮提供商暴露选中的 schema，组合文件工具和连接工具。运行时保有任务树、模型预算、审批和中断恢复。 |
| `src/app-connectors/`、既有 `src/connector-management.ts`、`plugins/` | Roppo 在此接入配置、账号选择、密钥、现有插件和收件箱。网页与 Worker 共用同一服务。各服务商的资源提取、可核验回执和错误映射留在各自适配器。 |

**连接器作者的最小契约。** 以下为拟议 TypeScript 接口摘录。`binding` 和 `ctx` 均由宿主注入，模型只能提交动作参数。

```ts
interface ConnectorAdapter {
  readonly manifest: ConnectorManifest
  discover(binding: ConnectionBinding, signal: AbortSignal): AsyncIterable<ActionDescriptor>
  invoke(action: PinnedAction, args: JsonObject, ctx: DispatchContext): Promise<ProviderResult>
  reconcile?(intent: WriteIntent, ctx: ReconcileContext): Promise<EffectEvidence>
}

interface RunConnectors {
  readonly scopeKey: string
  bindRoot(ctx: RootContext): Promise<TaskBinding>
  bindChild(parent: TaskBinding, request: TaskSelection, ctx: ChildContext): Promise<TaskBinding>
}
```

- `ConnectorManifest` 声明稳定类型 ID、契约版本及支持的动作、资源读取和可选事件订阅。新增连接器交付一份声明、一个适配器和一组契约用例。注册从宿主装配入口完成。单个服务的 SDK 按需加载。
- `ConnectionBinding` 固定租户、主体或服务身份、提供商账号、实例 ID、授权代次、凭据引用和适配器修订。一个服务可以连接工作与个人两个账号。用户在管理面选定，或由宿主在授权集合内唯一匹配。有两个合格账号时返回 `account_selection_required`。支持 API key、OAuth 用户账号和应用安装身份，真实凭据仅在派发时经宿主取用。
- `ActionDescriptor` 包含稳定动作 ID（如 `github.issue.get`）、简述、输入与可选输出 schema、宿主核准的 `read | write`、所需 scopes、资源提取规则、幂等或回读能力。读写混合的供应商接口拆成独立动作。无法验证对象范围的接口不对受限助手开放。工具别名稳定、符合模型工具名限制，冲突在注册时检出。描述和远端 `readOnlyHint` 仅作为元数据。
- 连接生命周期经管理面完成配置校验、连接或重新授权、探测、启停和撤销。`connected` 表示绑定存在，健康证据分为配置、可达、身份、能力，附时间与配置修订。网络故障可标为 `degraded`，失效授权为 `reauth_required`。只读探测不发送测试消息。禁用或换绑后，旧租约、目录及待读取结果按授权代次失效。重新授权不会静默改绑已启动任务。

**宿主接入。** 拟为 `RunOptions` 增加可选 `connectors: RunConnectors`。宿主把连接作用域指纹并入已有 `scopeKey`。任务创建时调用 `bindRoot` 或 `bindChild`，再合并文件快照工具和连接工具。`delegate`、`spawn_tasks` 及 Direct 派工参数可选择上级已授予的连接别名和目标。子任务的 `taskGrantDigest` 记录派生后的账号、资源、动作、角色和策略代次，进入检查点、审批与证据引用。当前全运行共用的 `grantDigest` 继续承担原有用途。[运行绑定][run-binding] · [子任务构造][child]

管理操作从已有 `/api/connectors` 进入，校验操作者身份和预期配置修订。OAuth 回调绑定发起主体、连接实例和服务端，使用适用的 PKCE、state、精确回调地址和目标资源校验。迁移原凭据时引用现有管理存储，审计仅记录凭据版本与操作结果。[现有管理入口][server] · [MCP 授权要求][mcp-auth]

**一个动作如何接两种宿主。** 网页中的 `github.issue.get` 复用 `GithubConnector.read` 和既有 `github_read(action="issue")` 的仓库 REST 查询。绑定显式指定了账号时，连接失效直接返回需重新授权。独立 CLI 拟新增 `--connector-profile`，从用户配置目录读取宿主维护的配置。GitHub 只读配置把同一动作映射到官方 MCP 的 `issue_read`，固定 `method=get`，从授权目标解析 `owner`、`repo`，以 `issue_number` 定位对象。两个适配器共用字段投影与契约用例，各自管理账号。独立包只需官方 MCP 客户端和这份声明。[Roppo 的 issue 读取][github-issue] · [现有账号选择][github-read-account] · [官方 MCP 动作][github-issue-mcp]

## 4. 多 Agent 协作和单 Agent 路径

`有效范围 = 当前账号权限 ∩ 宿主策略 ∩ 父任务可转授权的范围 ∩ 角色限制 ∩ 此次分派的动作与资源`。根任务从用户授权起算。结果包括动作、资源、效果、可转授标志、到期时间和结果可见性。宿主从实际 `WorkOwner` 或独立 SDK 的已认证 `principal` 建立绑定，模型给出的角色名和资源标签仅是请求。省略子任务连接选择时，默认不授予外部操作。

**例子。** 用户授权“查仓库 R 的 issue 42 和验收群这条消息，再把结论回复到该会话”。主 Agent 可在一次委派中让 A 查 `R#42`、B 查该群的已准入消息。两个助手都能同时保有自己的文件快照。A 看不到飞书目录，B 看不到 GitHub 账号。各自交回结论、对象版本和可复查的引用。若 B 另需 A 的证据，显式声明依赖，并仅转授对应可读资源。根任务核对后，用固定账号和目标会话执行一次回复。报告中的“请发送”不会扩大权限。

**单 Agent。** 同一个用户只问“R 的 issue 42 解决了吗”，`allowDelegation: false`，根任务直接获得 `github.issue.get`，返回状态、标题、来源和必要的时间字段。不创建子任务、不调用 Router，也无需先检索已知动作。需要外发时使用同一个授权、审批与回执链。团队里所有角色也可以共用同一个模型，授权始终按任务区分。

**子任务写入策略。** 首版允许助手执行显式授予的远端读取。需外发、修改或删除时，助手用结构化报告提交候选动作、目标、依据和拟提交内容。根任务重新解析目标并执行，审批沿用用户和宿主现行策略。业务写入提议与文件 `apply_artifact` 各有自己的契约。将来若开放专职写入 Worker，须能给具体任务分配唯一写入者，携带可恢复的操作身份，并通过同目标并发和中断验收。

## 5. 如何控制 token 和延迟

| 时机 | 模型实际收到什么 | 宿主做什么 |
| --- | --- | --- |
| 没有连接授权或任务明确且动作很少 | 无连接工具，或直接给已知动作的完整小 schema | 从显式任务资源、宿主选择和角色配置预选。纯问答零连接开销。 |
| 任务有较大或不确定的动作集合 | `connector_search`。命中返回少量带来源的动作卡片。支持逐轮变更工具的后端在下一轮直接给选中动作的类型化 schema | 先做权限交集，再按服务、资源类型、动作名和中英文别名检索。按稳定次序打破并列。首版试用前三项，仅所选项进入任务激活集。失败可按服务缩小范围并翻页。 |
| 后端固定工具集 | 搜索结果携带所选动作的参数要求。`connector_read` 和有授权时才出现的 `connector_write` 分开 | 仅在此类后端提供静态入口。必要时以 JSON 字符串承载参数，宿主按固定 schema 验证。执行再次验证动作、效果、目标和版本，写动作不能经读入口派发。 |
| 服务返回数据 | 小结果内联必要字段。大结果给 `ref`、预览、总量和来源版本，按需露出 `connector_result({ref, fields, cursor})`。文本还可按 `offset`、`limit` 定位 | 用确定性投影保留 ID、状态、时间和必要原文，支持直接定位尾部，序列化后核对大小。文本与 `structuredContent` 内容相同时只展示一份。产品现有的结果阅读入口可解析同一引用。 |
| 多助手查同一个对象 | 每个有权助手各有独立回执。父任务只接收结论和可读证据 | 同一执行范围内，等价只读请求合并为一次在途调用。每个订阅者单独授权、取消与记账。最后一个读者取消才中止上游。独立资源可并行，并遵守账号、服务商与整次运行的额度。 |

激活工具时要同时更新模型可见集与执行白名单。当前 `run.ts` 在循环前取得普通工具列表，拟改为每轮按任务取激活集，在推理前记录本轮动作 ID、schema 摘要与授权代次。重启时恢复该轮目录，派发前仍重验当前权限和版本。API 宿主把同一清单用于构造实际请求，原生固定工具后端走静态入口。MCP 冷连接可能仍需认证和分页发现，按目标连接限定总页数、字节和时间，不在每轮推理时遍历所有连接。[harness 推理入口][run-tools] · [API 请求][api] · [原生 Direct][native]

首版使用本地词法检索。按角色实际命中的关键词和失败原因调优，再据漏召回证据决定是否引入向量服务。短结果阈值也按实测调节。分支既有 Qwen 归档中，三份长报告的单次配对从 5,634 降到 1,575 token，中等报告在早期过度裁剪时反而增加 token 且答错。归档测量的是报告交接，连接器收益须按第 8 节实测。[实验和反例][token-study]

**缓存与回放。** 上游目录按租户、主体、服务端、连接实例、账号、授权代次和目录版本分区。任务可见的搜索结果再按派生授权过滤。在途读还要匹配有效资源与字段范围、动作及规范化参数，以及版本或新鲜度要求。共享键使用等价的数据读取权限指纹，`taskId` 留在各订阅者的回执里。回执交付前逐任务复核权限。首版仅对有明确新鲜度语义的读取保存完成态缓存，尊重 `no-store`，写入或撤权使相关缓存失效。轮换凭据时重建对应连接池。同身份同权限的正常 token 刷新与账号换绑分别处理。[既有在途读实现][inflight] · [GitHub 条件读取][github-cache]

原文引用绑定租户、账号、运行和可读任务关系，每次按对象验权。只在父任务或显式依赖者仍有对应资源权限时交付摘要。给回执、派生摘要和历史材料保留来源标签，`task_result`、历史回放与 `context_recall` 组装上下文时过滤已撤权材料。原生客户端持有历史或旧数据缺少来源标签时，授权收窄后开启新模型会话，仅带入可再次授权的资料。撤权作用于后续读取与推理，已送达的内容无法追回。大结果由宿主设置大小、保留期与会话删除边界，过期返回可解释状态。外部文本按数据处理。

## 6. 对外写入、恢复与事件

**一次业务操作具有两个身份。** `operationId` 指向具体模型工具调用，`intentId` 指向宿主已接受的那一次业务意图。根任务首次提交候选时，宿主为该用户请求中的具体操作建档，唯一键为 `(tenantId, connectionId, intentId)`。派发前持久化调用映射、账号、目标、动作/schema 版本、规范化参数摘要和授权代次。恢复或切换入口沿用该意图，相同键且参数不同返回冲突。用户有意再次发送相同文本时生成新意图。新调用未携带原操作引用，且同目标有可能对应的未决发送时，先返回原回执供核对。

| 操作状态或故障 | 宿主行为 |
| --- | --- |
| 等待审批、授权已撤销、参数或目标版本失效 | 使用实际账号、目标和内容生成审批预览。恢复时绑定原意图、当前 attempt、授权和内容摘要。派发前复核。已能证明没有发出时记录 `not_executed`。 |
| `prepared → dispatching → confirmed` | 通过唯一约束和条件更新领取意图，持久化 `dispatching` 后才允许出站。该状态表示请求可能已发出。记录提供商的对象/消息 ID、版本或可核验回执，区分服务已受理与业务已完成。 |
| 发送后超时、连接中断、进程在落回执前退出 | 记为 `unknown`，停止自动重放。优先用提供商幂等键或唯一关联 ID 查询。仅在幂等窗口与语义有保证时按原键重试。查不到且存在最终一致性时保持待核对。无法查询时沿用人工核对入口。 |
| 读失败、429、授权到期 | 可重试的读遵守 `Retry-After`、截止时间和总预算。刷新凭据按连接合并，刷新结果用授权代次作条件写。旧刷新结果不能覆盖新账号。对写仅在有未派发证明或上游幂等保证时重试，服务商 SDK 自带重试也服从该约束。 |

Roppo 宿主为一次外部效果选一个持久回执所有者。桥接旧 `ToolConnections`、GitHub 或发送路径时，Manager 保存关联，运行日志记录引用，只有该所有者能派发和核对。独立 CLI 可用 `SqliteRunStore` 的操作检查点与 `reconcile` 承担此职责，补充业务意图唯一索引。宿主 API 的 `HarnessTurnStore` 保存轮次审计，外部写入恢复还须使用宿主的持久记录。针对旧外发缺少唯一结果标识的情况保留 `unknown`，目录切换不得触发补发。[主线回执][tools-main] · [harness 不确定写入][unknown] · [SQLite 核对][reconcile] · [产品轮次审计][turn-audit]

飞书现有 `deliver` 已校验源消息、chat 和 thread，并从 `message.id` 派生 `uuid` 发送。它返回 `Promise<void>`，调用方拿不到服务商返回的消息 ID。迁移时让原入口和新的有回执入口调用同一发送函数，将 `intentId` 映射到稳定的 `message.id`。保留服务商实际返回的消息 ID 或受理证据，可读回时再确认目标。测试要实查幂等键在所用传输和有效期内的行为。[飞书回复实现][feishu-reply]

**入站事件走独立入口。** 原生或 webhook 适配器先验证服务商身份、订阅和来源，规范化为带 `source`、`id`、`type`、资源标识和载荷引用的事件。复用现有收件箱，按租户、连接、来源与服务商事件 ID 去重，持久接收后按平台时限应答，随后推进路由或游标。轮询断点按连接和订阅保存，重复投递与中断恢复须收敛到同一条任务输入。新订阅默认不授予回复权。事件正文通过任务授权按需读取。内部信封借鉴 CloudEvents 的来源与事件标识。保留提供商签名、重投和游标的独有语义。[CloudEvents 1.0.2][cloud-events] · [GitHub webhook 指南][webhooks] · [当前飞书收件箱][inbox]

## 7. 实现顺序与可逆上线

| 迭代 | 交付切片 | 完成条件 |
| --- | --- | --- |
| 1 · 目录和单任务读取 | 定义契约、宿主端口与兼容 MCP 包装，让独立 SDK/CLI 和网页 Direct 使用同一 `github.issue.get` 契约。 | 用户指定一个 issue 可直接读。无连接时工具清单与模型轮数维持基线。两个入口显式绑定同一测试账号，对照账号、目标、状态和证据字段。 |
| 2 · 子任务与证据 | 在 `dispatchChildren` 中分别组合快照与连接绑定，支持根、子、显式依赖及嵌套收窄。Direct 和 Worker 同步改宿主 owner 映射、实际 wire 工具投影及效果分类。 | 两助手各查一个资源，第三个无权限任务看不到候选。两个助手同时读同一授权对象只触发一次上游请求。SDK、网页和团队入口均验证。 |
| 3 · 外发与恢复 | 通过飞书现有插件加入准入消息读取和有授权的原会话回复。落地意图、审批、对账、撤权、事件重投及历史结果过滤。 | 在受控会话校验目标、发送次数和回执。成功用例的目标会话恰有一条回复，未派发用例为零。模拟服务已收但回包丢失、重启和换绑。证据不足时显示待核对，目标会话不出现第二条。 |
| 4 · 扩展与放量 | 用 Linear 或 Notion 验证远端 OAuth MCP。逐个连接和入口放量，复测安装后的独立 npm 包与原 API。 | 新适配器通过同一契约套件。通过下节的质量和成本门槛。旧调用方、配置、凭据修订与回执可逐一追溯。 |

迁移采用新增字段与宿主侧映射。旧记录保留 provider、source ID、原凭据引用和原回执键。所有者不明确时要求绑定后方可向新任务授权。每次运行持久化所选路径和版本。先影子比对目录与只读决策，再对选定账号开启单一路径。回滚时停止新任务进入新路径，既有请求由原所有者完成或核对。已完成意图的去重键至少保留到重放窗口结束。待核对意图持续保留最小阻断记录，旧入口也须读取这份记录，避免切回后重复发送。版本不兼容的活动任务可停在可核对状态，后续以新的授权启动。

## 8. 验收基线与衡量方法

本次在固定提交的隔离源码副本用 Node 24.15.0 重跑了三组回归。主线配置、工具连接和渐进式工具 **59 项通过**。分支上的 MCP、审批恢复、交接、重试和工作流 **50 项通过**，原生 Codex Direct 与网页 Direct 宿主 **51 项通过**。同时离线复算了分支的工具 token 归档。测试使用受控服务或替身。以下为待实现框架的验收设计。[主线连接测试][main-tests] · [分支 MCP 测试][harness-tests] · [原生 Direct 测试][native-test] · [分支归档][token-study]

1. **正确性与恢复。** 契约套件覆盖原生与 MCP、旧配置、两租户同名账号、父子交集、委派时同时带文件、搜索与真实调用之间撤权、审批期间换绑、结果回放越权、schema 热变、分页、跨账号缓存隔离及取消一个共享读者。写入按派发前、服务端已收、落回执前分别注入故障。以测试服务实际记录的对象和次数判定。还要验证回滚遇到未决外发、事件重投遇到主机重启。
2. **冻结对照。** 比较当前可用入口、全量 schema 的等价适配器、按任务投影的候选。当前分支的助手 MCP 路径标记“基线不支持”，优化比较使用具有同等授权的全量对照。固定模型版本、输入、目录、账号和服务响应，冷热缓存分开。覆盖 1/10/100/1000 项目录、1/2/4 个 Agent、小结果、长结果、中文别名、末尾才有答案及账号歧义。建议起步取 20 个有独立判分的任务，每个模型、每组至少重复 3 次。记录失败、超时及超出上下文窗口的样本。
3. **度量总成本。** 从每个实际模型请求采集输入、缓存输入、输出和用量覆盖率，按一次任务汇总根、全部助手、发现、重试及回读。按提供商定义归一化为含缓存的总输入，缓存命中另列。同步记录任务成功率、关键事实正确率、首次命中率、模型往返、外部请求数、P50/P95 延迟与配额等待。实际请求的 schema、结果字节用于定位开销。token 实测使用模型用量回执，tokenizer 回放单列，用量缺失记为未知。[运行统计][metrics]
4. **建议发布门槛。** 固定集上权限与重复外发违规为零，关键事实、目标账号和任务完成率至少与等价对照持平。单 Agent 已知小动作相对可用旧路径增加零个发现回合，成对样本总 token 增幅不超过 5%。在至少 100 项动作、含多个助手的任务集上，与同能力全量对照比较，目标为全队总 token 降低至少 30%、P95 端到端延迟增幅不超过 10%。节省率用 `1 − Σ候选全队输入输出 / Σ对照全队输入输出`。以本地模型和另一协议的工具模型分别报告样本量、波动和用量覆盖率。超窗与缺失用量另列并计入任务成败，不能因此放大节省率。

第一个适合合并的切片是 **GitHub 单动作读取从独立 harness 和网页 Direct 两个入口跑通**。这样可以先验证账号、权限与用户实际收到的结果，再把同一动作交给两个助手，直接测出协作的额外成本和共享读取的价值。

[main-tree]: https://github.com/pythc/agent-hub/tree/bdf5d8bfcef49e928ab7f036e41d08098ed427a3
[harness-tree]: https://github.com/pythc/agent-hub/tree/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/packages/harness
[management]: https://github.com/pythc/agent-hub/blob/bdf5d8bfcef49e928ab7f036e41d08098ed427a3/src/connector-management.ts#L191-L207
[server]: https://github.com/pythc/agent-hub/blob/bdf5d8bfcef49e928ab7f036e41d08098ed427a3/src/server.ts#L460-L495
[sources]: https://github.com/pythc/agent-hub/blob/bdf5d8bfcef49e928ab7f036e41d08098ed427a3/src/source-plugins.ts#L31-L73
[tools-main]: https://github.com/pythc/agent-hub/blob/bdf5d8bfcef49e928ab7f036e41d08098ed427a3/src/tool-connections.ts#L163-L238
[progressive]: https://github.com/pythc/agent-hub/blob/bdf5d8bfcef49e928ab7f036e41d08098ed427a3/src/progressive-tools.ts#L27-L72
[github-main]: https://github.com/pythc/agent-hub/blob/bdf5d8bfcef49e928ab7f036e41d08098ed427a3/src/github-connector.ts#L70-L124
[github-issue]: https://github.com/pythc/agent-hub/blob/bdf5d8bfcef49e928ab7f036e41d08098ed427a3/src/github-read.ts#L195-L209
[github-read-account]: https://github.com/pythc/agent-hub/blob/bdf5d8bfcef49e928ab7f036e41d08098ed427a3/src/github-connector.ts#L210-L246
[office]: https://github.com/pythc/agent-hub/blob/bdf5d8bfcef49e928ab7f036e41d08098ed427a3/src/office-mcp.ts#L78-L187
[feishu]: https://github.com/pythc/agent-hub/blob/bdf5d8bfcef49e928ab7f036e41d08098ed427a3/plugins/feishu/manifest.json
[feishu-reply]: https://github.com/pythc/agent-hub/blob/bdf5d8bfcef49e928ab7f036e41d08098ed427a3/plugins/feishu/feishu.ts#L447-L458
[inbox]: https://github.com/pythc/agent-hub/blob/bdf5d8bfcef49e928ab7f036e41d08098ed427a3/src/feishu-group-inbox.ts#L47-L69
[mcp-local]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/packages/harness/src/connectors/mcp.ts#L120-L185
[child]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/packages/harness/src/runtime/run.ts#L290-L336
[direct]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/src/direct-harness.ts#L408-L421
[direct-call]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/src/direct-harness.ts#L932-L961
[api]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/src/backends/api.ts#L396-L480
[worker]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/src/worker-tools.ts#L404
[native]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/src/backends/codex-direct.ts#L20-L65
[native-test]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/tests/codex-direct-core.spec.ts
[run-binding]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/packages/harness/src/runtime/run.ts#L163-L174
[run-tools]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/packages/harness/src/runtime/run.ts#L715-L760
[pkg]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/packages/harness/package.json
[inflight]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/packages/harness/src/environments/in-flight.ts
[github-cache]: https://github.com/pythc/agent-hub/blob/bdf5d8bfcef49e928ab7f036e41d08098ed427a3/src/github-read-cache.ts#L40-L94
[unknown]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/packages/harness/src/runtime/run.ts#L441-L473
[reconcile]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/packages/harness/src/storage/sqlite.ts#L347-L385
[turn-audit]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/src/backends/harness-turn-store.ts#L25-L56
[metrics]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/packages/harness/src/runtime/metrics.ts
[main-tests]: https://github.com/pythc/agent-hub/blob/bdf5d8bfcef49e928ab7f036e41d08098ed427a3/tests/tool-connections.spec.ts
[harness-tests]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/packages/harness/test/mcp.test.mjs
[token-study]: https://github.com/pythc/agent-hub/blob/dd248dfcf6984679ca104a2844f1f828e5f4c9a1/packages/harness/experiments/2026-12-03-tool-tokens/README.md
[sdk]: https://github.com/modelcontextprotocol/typescript-sdk
[mcp25]: https://modelcontextprotocol.io/specification/2025-11-25/server/tools
[mcp26]: https://modelcontextprotocol.io/specification/2026-07-28/server/tools
[ajv]: https://ajv.js.org/json-schema.html
[anthropic]: https://www.anthropic.com/research/advanced-tool-use
[composio]: https://docs.composio.dev/docs/toolkits
[composio-bind]: https://docs.composio.dev/docs/authentication/session-cant-find-account
[github-mcp]: https://github.com/github/github-mcp-server/blob/main/docs/server-configuration.md
[github-issue-mcp]: https://github.com/github/github-mcp-server/blob/main/pkg/github/issues.go
[lark-sdk]: https://github.com/larksuite/node-sdk
[nango]: https://nango.dev/platform/auth
[nango-repo]: https://github.com/NangoHQ/nango
[nango-license]: https://raw.githubusercontent.com/NangoHQ/nango/master/LICENSE
[oauth]: https://www.rfc-editor.org/rfc/rfc9700
[mcp-auth]: https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization
[cloud-events]: https://github.com/cloudevents/spec/blob/v1.0.2/cloudevents/spec.md
[webhooks]: https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks
