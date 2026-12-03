# Connector Manager 接入与迁移

Connector Manager 与 Harness 运行时边界独立，随同一个 npm 包交付。接应用时，宿主提供用户、账号、凭据、动作范围和审批决定；Manager 把已授权动作绑定到任务；Harness 校验参数、执行审批、调度调用并记录结果。Roppo 继续负责对话、工单、出站投递和用户交互。

| 代码入口 | 负责的事情 |
| --- | --- |
| `packages/harness/src/connectors` | 原生动作注册、MCP 生命周期、主体和资源绑定、子任务收窄、授权范围内的并发读合并 |
| `packages/harness/src/tools`、`runtime/tool-surface.ts` | 任务目录、按需发现与描述、脚本执行和结果分页 |
| `runtime/tool-program.ts`、`runtime/result-store.ts` | 脚本子调用的预算与回执、受授权约束的结果原件 |
| `src/direct-connectors.ts`、`src/tool-connections.ts` | Direct 与 Worker 的真实任务身份、外部账号及可转授读操作 |
| `plugins/feishu/feishu.ts` | 已准入消息、原会话目标检查、回复幂等键及服务商回执 |

## 主线迁移中的取舍

- **工具暴露。** 独立运行时按任务选择目录。小目录保留直接调用，大目录先提供搜索；明确匹配的动作和宿主指定的常用动作可以直接调用。大型参数定义分页读取，执行端始终校验完整 schema。保留固定工具列表的宿主后端通过兼容入口提供搜索、取描述与按读写类别调用。工具发现的反馈和 Code Mode 批处理设计参考了 Anthropic 公开实现。[Advanced tool use](https://www.anthropic.com/research/advanced-tool-use)
- **执行与授权。** QuickJS 运行有时限、内存上限和显式工具白名单的 JavaScript。脚本中的读写走普通调度器。独立运行时给每次子调用单独的操作 ID、预算、审批及回执。已发出且结果不明的写操作需要对账；已确认的写操作沿用原回执。Roppo 宿主复用同一脚本执行器并保留现有 Worker 回执、互动审批和多模态结果格式。[QuickJS WASM 实现](https://github.com/justjake/quickjs-emscripten)
- **协议和身份。** stdio、Streamable HTTP、MCP 消息与结构化结果使用官方 TypeScript SDK，JSON Schema 校验使用 Ajv。远端工具提示用于描述；Roppo 的普通 MCP 连接用本地 `readOnlyTools` 判定可转授的只读动作。工具集合和用户连接分别建模，账号选择和凭据保留在宿主。[MCP 工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) · [Composio Toolkits](https://docs.composio.dev/docs/toolkits)
- **结果。** 超过内联预算的 JSON 记录在运行账本。模型拿到摘要和可核验引用，读取时检查来源任务、父子或显式依赖关系以及当前资源授权。较大原件按 Unicode 字符分块持久化。普通 SDK 鉴权依赖宿主提供的主体和授权版本；宿主必须随账号、租户或会话授权边界变化轮换绑定。

## Roppo 的入口

**GitHub。** 网页 Direct 可配置 `execution.direct.githubIssues`，字段为 `owner`、`account` 和 `repository`。仅匹配会话所有者、已连接账号和网络策略的任务可获得 `github__issue_get({number})`。账号失效或替换会终止该绑定。独立 CLI 可用宿主 profile 连接官方 MCP 的 `get_me` 和 `issue_read(method="get")`。两个入口返回相同的账号、仓库、编号、状态、标题、URL 及可用正文。[GitHub issue 工具](https://github.com/github/github-mcp-server/blob/main/pkg/github/issues.go) · [GitHub 身份工具](https://github.com/github/github-mcp-server/blob/main/pkg/github/context_tools.go)

**多助手。** 网页 `direct_delegate` 的任务和 Worker `superagent_spawn` 均可带 `connectorReads`，每项给出 `connection`、`tool` 和固定 `arguments`。Direct 助手按下标读取。Worker 助手仅能发现和调用记录在任务中的请求，每次读取都复核父级连接及版本。独立 SDK 还支持按角色分配读取动作和固定部分字段。最近调用、父级凭据和写权限都不构成新的转授权。

**飞书。** 已准入触发器可通过 `FeishuSource.threadConnection` 生成特定消息绑定，宿主传入授权回调并显式开启原会话回复。发送目标由宿主收到的消息决定，回复参数只有正文。原有投递队列和连接器写操作共用发送实现及稳定 UUID。受控服务测试覆盖收到了消息但应答丢失、重新打开 SQLite 和人工核对后继续。同账号线上投递尚待生产环境验收。[飞书回复消息接口](https://open.feishu.cn/document/server-docs/im-v1/message/reply)

已有产品的入站事件、租户 OAuth、凭据存储和投递队列继续由宿主管理。原生后端的固定工具清单、Worker 的既有业务回执及审批交互保留兼容入口。SDK 和 CLI 配置示例见[独立包说明](../packages/harness/README.md)，实测口径和原始记录见[对照实验](../packages/harness/experiments/2026-12-03-connector-manager/README.md)。
