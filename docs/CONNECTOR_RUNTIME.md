# Connector Manager 接入与迁移

Connector Manager 与 Harness 运行时边界独立，随同一个 npm 包交付。接应用时，宿主提供用户、账号、凭据、动作范围和审批决定；Manager 把已授权动作绑定到任务；Harness 校验参数、执行审批、调度调用并记录结果。Roppo 继续负责对话、工单、出站投递和用户交互。

| 代码入口 | 负责的事情 |
| --- | --- |
| `packages/harness/src/connectors` | 原生动作注册、MCP 生命周期、主体和资源绑定、子任务收窄、授权范围内的并发读合并 |
| `packages/harness/src/tools`、`runtime/tool-surface.ts` | 任务目录、按需发现与描述、脚本执行和结果分页 |
| `runtime/tool-program.ts`、`runtime/result-store.ts` | 脚本子调用的预算与回执、受授权约束的结果原件 |
| `src/direct-connectors.ts`、`src/direct-mcp.ts` | 为普通会话主任务和临时助手绑定账号、连接与具体读请求 |
| `src/direct-tool-surface.ts`、`src/connector-records.ts` | 将模型工具和结果存储接到宿主的身份、Chat 审批与 SQLite 回执 |
| `src/host-mcp-sessions.ts` | 管理界面检查连接、账号设置及宿主托管调用，共用 Harness 的 MCP 协议实现 |
| `plugins/feishu/feishu.ts` | 已准入消息、原会话目标检查、回复幂等键及服务商回执 |

## 主线迁移中的取舍

- **工具暴露。** 独立运行时按任务选择目录。小目录保留直接调用，大目录先提供搜索；明确匹配的动作和宿主指定的常用动作可以直接调用。大型参数定义分页读取，执行端始终校验完整 schema。普通会话的 API 和原生 Codex 共用 Harness 的固定工具目录。已知的小工具可以直接调用，超过 20 项时只内联常用工具，通过 `tool_search`、`tool_describe` 和读写入口使用其余工具。工具发现的反馈和 Code Mode 批处理设计参考了 Anthropic 公开实现。[Advanced tool use](https://www.anthropic.com/research/advanced-tool-use)
- **执行与授权。** QuickJS 运行有时限、内存上限和显式工具白名单的 JavaScript。脚本中的读写走普通调度器。独立运行时给每次子调用单独的操作 ID、预算、审批及回执。已发出且结果不明的写操作需要对账；已确认的写操作沿用原回执。普通会话中，每次脚本子调用消耗同轮调用预算，并经过与单独调用相同的权限和回执处理。模型只接收程序显式返回的结果。[QuickJS WASM 实现](https://github.com/justjake/quickjs-emscripten)
- **协议和身份。** stdio、Streamable HTTP、MCP 消息与结构化结果使用官方 TypeScript SDK，JSON Schema 校验使用 Ajv。远端工具提示用于描述；Roppo 的普通 MCP 连接用本地 `readOnlyTools` 判定可转授的只读动作。工具集合和用户连接分别建模，账号选择和凭据保留在宿主。[MCP 工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) · [Composio Toolkits](https://docs.composio.dev/docs/toolkits)
- **结果。** 超过内联预算的 JSON 记录在运行账本。模型拿到摘要和可核验引用，读取时检查来源任务、父子或显式依赖关系以及当前资源授权。较大原件按 Unicode 字符分块持久化。普通 SDK 鉴权依赖宿主提供的主体和授权版本；宿主必须随账号、租户或会话授权边界变化轮换绑定。

## Roppo 的入口

**普通模式。** 网页普通会话和 `roppo --mode direct` 使用同一产品入口。宿主从 `execution.direct.toolConnections` 和本轮已授范围中选择启用的 stdio 或 Streamable HTTP 连接。`connector_tool_search({query})` 可以本地搜索已授名称，查看某项精确定义时才打开相应服务。远端列表变更会使已打开的目录失效。脚本与普通调用都使用官方 SDK 的会话、分页发现与完整参数校验。[MCP 工具](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) · [MCP 传输](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

**审批与恢复。** 宿主保管凭据、记录用户决定。Harness 等待批准、复核绑定、执行调用并记录回执。审批期间换账号、改配置或改变已审工具的定义会使旧决定失效。服务收到写入却丢失确认时，普通会话记录结果待核对，重新打开 SQLite 后保留这一状态。普通会话继续使用既有设置、回执 ID 和表。升级前的回执继续保存在原表中。遇到缺少来源绑定的旧回执时，重复写入会返回该回执的状态，普通会话读取原件时会复核来源。

**GitHub。** 网页 Direct 可配置 `execution.direct.githubIssues`，字段为 `owner`、`account` 和 `repository`。仅匹配会话所有者、已连接账号和网络策略的任务可获得 `github__issue_get({number})`。账号失效或替换会终止该绑定。独立 CLI 可用宿主 profile 连接官方 MCP 的 `get_me` 和 `issue_read(method="get")`。两个入口返回相同的账号、仓库、编号、状态、标题、URL 及可用正文。[GitHub issue 工具](https://github.com/github/github-mcp-server/blob/main/pkg/github/issues.go) · [GitHub 身份工具](https://github.com/github/github-mcp-server/blob/main/pkg/github/context_tools.go)

**多助手。** 网页 `direct_delegate` 的任务和 Worker `agent_spawn` 均可带 `connectorReads`，每项给出 `connection`、`tool` 和固定 `arguments`。Direct 也支持 `arguments: "assistant"`，条件是宿主把该 MCP 动作同时列入 `readOnlyTools` 和 `assistantReadTools`。Direct 默认继承可转交的网页只读工具 `web_search` 和 `web_read`。每项任务可以用 `requires` 指定必需的网页工具，或以 `connectorReads` 明确替代默认列表。空列表表示不转交。网页工具可以直接按名调用，固定请求和其他读取按下标调用。详见[委派读取规则](DIRECT_HARNESS.md)。固定请求沿用原参数。每个助手拥有自己的任务身份和回执。同一主任务下，授权范围与参数都相同的并发只读请求可合并为一次服务调用。写操作独立执行。获得多个读取请求的助手可通过 Code Mode 提取所需字段。较大的结果保存原件，返回引用。读取时按会话、助手身份及当前连接授权复核。Worker 助手仅能发现和调用记录在任务中的固定请求，每次读取都复核父级连接及版本。独立 SDK 还支持按角色分配读取动作和固定部分字段。最近调用、父级凭据和写权限都不构成新的转授权。

**飞书。** 飞书来源读取已准入的消息时，通过 Connector Manager 绑定原消息。产品出站队列通过同一框架提交固定收件目标和已批准的正文，在发送前再次校验账号与回复权限。队列 ID 派生稳定 UUID，服务商返回的消息 ID 随队列确认一并写入 SQLite。受控服务测试覆盖真实产品队列的成功回执、确认丢失及重启后的状态。普通会话的对话入口仍要求本地来源。[飞书回复消息接口](https://open.feishu.cn/document/server-docs/im-v1/message/reply)

已有产品的入站事件、租户 OAuth、凭据存储和投递队列继续由宿主管理。团队 Worker 保留已有业务工具和授权入口，普通会话使用独立的 Harness 调用路径。SDK 和 CLI 配置示例见[独立包说明](../packages/harness/README.md)，实测口径和原始记录见[对照实验](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/packages/harness/experiments/2026-12-03-connector-manager/README.md)。

## 普通模式产品验证

用本地 Qwen3-8B、普通 Chat 入口和真实 stdio MCP 进程读取合成记录。记录值在运行时随机生成，测试同时核对最终答复、助手报告、产品 SQLite 回执和服务端调用数。单 Agent 读到正确值，服务收到一次调用。明确列出两项独立核对任务时，两名助手均读到同一正确值，写入两份回执，上游收到一次调用。该次全组模型用量为 8,355 个输入 token 和 297 个输出 token。用自然语言要求两人核对、交给模型编写任务列表时，同一个模型只提交了一项。助手数量取决于主模型实际提交的任务列表。

另用可重复的模型协议测试核对发送内容。两次 MCP 读取各返回 6,000 个字符，Code Mode 计算长度后，下一轮请求中的工具结果为 `[6000,6000]`。该案例衡量模型收到的内容。跨任务的端到端节省率需要使用相同模型、任务和工具能力的成对对照。[产品与迁移回归](../tests/direct-harness.spec.ts) · [固定目录与调度回归](../packages/harness/test/hosted-tools.test.mjs)

### 本地 Word 附件

在宿主启动配置中将 `officeCliPath` 设为 OfficeCLI 可执行文件的绝对路径。普通聊天可以通过 `connector_tool_search` 在 `app:office-word` 找到 `word_read` 和 `word_batch_edit`。该连接在本机处理已发送的 `.docx` 附件。

`word_read` 返回附件版本，支持按正文元素分页或按路径读取段落、表格和文本段。主 Agent 可用 `connectorReads` 将具体读取请求派给子 Agent。`word_batch_edit` 使用当前附件版本和文本段的完整旧值，整批替换不同文本段；表格单元格中的文本也使用文本段路径。工具逐项核对并交付下载副本。包括混合格式的段落在内，每个文本段分别指定，保留相邻文本的格式。
