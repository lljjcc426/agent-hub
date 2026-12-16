# Connector Manager 接入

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

## 本地复现

从仓库根目录运行。第一项测试覆盖连接、授权和子任务隔离，第二项使用确定性数据比较读取策略。

```sh
npm run build:harness
node --test packages/harness/test/connector-manager.test.mjs
node packages/harness/bench/connectors.mjs --offline
```

从[最小可执行用例](../../packages/harness/test/connector-manager.test.mjs)复制一个只读动作，在宿主绑定真实主体、连接版本、操作与资源范围。为动作定义参数 schema 和读写效果，验证未授权、凭据撤销、结果分页与重复调用，再增加写操作。

写入要绑定审批与操作 ID。已确认的写入复用回执，结果不明时先向服务端对账。Webhook 需在接入层校验来源、签名与重复投递，再交给工作流。测试可从 [GitHub](../../tests/github-connector.spec.ts) 和 [Linear 工作流](../../tests/personal-workflows.spec.ts) 开始。

普通会话中的 MCP 读取和转授权配置见[应用接入](../guides/connectors.md)。
