# 普通会话的应用连接器

在 Roppo 中打开 **配置 → 连接器 → 普通会话应用**。首次使用时启用宿主的任务联网。每个账号单独选择普通会话可用的连接和资源，可以同时启用多个仓库、页面或群组。移除会话权限后，新任务及进行中的后续读取都会重新检查授权。

## 接入与能力

| 应用 | 用户怎么接入 | 普通会话已实现的操作 |
| --- | --- | --- |
| GitHub | 选择已登录的本机 `gh` 账号，或粘贴访问令牌。选择仓库，亦可填 `owner/repo` | 读 Issue、评论、PR 列表与详情、文件差异、指定 ref 的仓库文件、CI 检查和外部状态。可对 Issue 或 PR 发评论 |
| Linear | 点击官方 MCP 授权。可按名称或 key 选团队，也可手填团队 UUID；留空表示该账号授权的工作区 | 找团队、搜索和读取 Issue、读取讨论、创建与更新 Issue、添加评论。固定团队的读写都检查归属 |
| Slack | 点击 Slack 登录并选择工作区。需要发消息时勾选写入权限 | 列出已加入的公开和私有频道，按时间和文字筛选一页频道历史，读消息及讨论串，发帖或回复 |
| Gmail | 点击 Google 登录。只读默认开启，可另选写入权限 | 列标签、搜索、读邮件和邮件串、列附件与分段读取 UTF-8 附件、创建和复核草稿、向明确收件人发信。搜索预览按页批量读取 |
| Outlook | 点击 Microsoft 登录。可用性受所在租户的用户同意策略约束 | 文件夹、邮件搜索、按会话 ID 读取邮件串、邮件正文、附件清单和 UTF-8 正文、草稿及指定收件人发信 |
| Notion | 点击官方 MCP 授权。可粘贴某一页的链接或 ID，留空表示账号已共享的工作区 | 工作区搜索、分页读取页面及讨论、评论、在指定父页下建子页、追加内容。由上游实际公布的动作和参数决定可用操作 |
| 飞书 | 扫码接入机器人，选群或点「仅连接文档」。文档模式中选机器人并粘贴已分享给应用的云文档、Wiki 文档或 Base 数据表链接 | 查找和读取已接收群消息、读文本附件、回复；读取文档信息和分块内容、解析 Wiki、读取表字段、筛选和分页取记录 |
| 钉钉 | 扫码连接机器人，按提示在目标群确认并选群 | 搜索已接收的授权群消息、分页读消息、审批后回复原消息 |
| 企业微信 | 扫码连接智能机器人，确认并选择群 | 搜索已接收的授权群消息、分页读消息、读取文本附件、回复原群消息 |

Slack、Gmail、Outlook 的首次自托管部署需要管理员在平台登记 OAuth 应用，并在 Roppo 设置页填写 Client ID、平台要求的 Client secret，登记所显示的本机回调地址。也可为宿主配置 `ROPPO_{SLACK,GMAIL,OUTLOOK}_CLIENT_ID` 和对应 `_CLIENT_SECRET`。Slack 启用 PKCE 并使用 localhost 回调。配置完成后，普通用户只需点击授权。授权回调成功，任务联网已开启且期间授权设置未被修改时，Roppo 自动为该用户启用应用。收发消息、建草稿等操作还受会话的审批模式控制。[Slack PKCE](https://docs.slack.dev/authentication/using-pkce/) · [Gmail 授权范围](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Microsoft 授权代码流程](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)

Slack、Gmail、Outlook 的登录凭据按 Roppo 账号保存。GitHub、Linear、Notion 和企业机器人沿用当前宿主接入的身份，普通会话的资源授权按 Roppo 账号保存。多人共用同一宿主时，应由有权使用该平台身份的操作者配置资源。

企业机器人只可读取已接收并获准的群消息。飞书文档还要求管理员开通对应只读权限，并把具体资源分享给机器人。Slack 实现的是频道内读取和筛选。Slack 全工作区实时搜索要求禁止存储或复制检索数据，与本版本的持久结果回执有冲突，当前没有开放这一动作。Outlook 本批实现邮件。附件正文支持 UTF-8 文本，二进制和图片仅列元数据。[Slack 实时搜索指南](https://docs.slack.dev/apis/web-api/real-time-search-api/) · [飞书官方 MCP 能力](https://github.com/larksuite/lark-openapi-mcp) · [Graph 邮件附件](https://learn.microsoft.com/en-us/graph/api/message-list-attachments?view=graph-rest-1.0)

## 实现与历史代码取舍

| 层 | 复用与新实现 |
| --- | --- |
| 独立 Harness | 复用 ConnectorManager 的任务授权、只读子授权、并发读取合并，沿用已有 Code Mode、持久执行回执和结果分页机制。MCP 与原生应用共用渐进目录，搜索时可一次获取最佳匹配的 schema |
| Roppo 宿主 | 新增当前用户的账户授权、资源选择、凭据版本、活跃连接撤销和源码证据复核。普通会话组装权限后交给 Harness 执行。权限检查覆盖子任务提示、报告、文件提案、保留结果和后端会话恢复 |
| 平台适配 | GitHub 复用宿主的账号读取和 REST 客户端。Linear、Notion 用官方托管 MCP 和 MCP SDK；飞书、企微复用现有 SDK，钉钉复用 Stream 会话。Slack、Gmail、Outlook 封装厂商 API、OAuth、分页和错误语义。此批无需另行部署集成平台 |

主仓库曾专门修过 GitHub 首次连接、请求复用、限流以及消息路由，相关提交包括 `aa999c8`、`8e5afab` 和 `9ccf973`。代码及回归记录能说明具体缺陷与修复，不能提供每个平台线上成功率的分母。保留经过测试的身份与传输，重新实现普通会话授权、动作适配与投影。只读 GitHub 登录可独立工作，飞书注册新增只读文档权限。旧版只接受带群 ID 的飞书配置，回退到该版本前应先移除「仅连接文档」来源。

## 多 Agent 怎么省调用

主 Agent 收到明确且唯一匹配授权对象的 PR 链接、工单编号或页面链接时，宿主直接提供一条已校验参数的候选读取。未知动作通过 `superagent_tools` 搜索，`includeSchema:true` 可以当轮返回最佳匹配的参数契约。通用调用使用 `superagent_tool`，多个独立操作可走现有 Code Mode。已知操作的单模型会话沿用同一入口。

两个助手需要独立核对同一对象时，主 Agent 可提交一项带固定 `connectorReads` 的任务并设置 `readers:2`。每个助手只接收自己的读取索引和固定参数，各自有执行回执。同一授权内同时读取相同版本和参数时，Harness 合并在途请求。交回结果或重开历史原件时，宿主仍会复查可见性和内容版本。存储的凭据不进入模型上下文。超时而无法确认的写入保留为结果未知，避免自动重发。

## 复测与对照

- [九个平台公开目录横向对照](./CONNECTED_APPS_COMPARISON.md)以 Composio 与 Activepieces 对照动作、触发器和认证，区分国内飞书与国际 Lark。上表实现了选定工作流，竞品支持的完整动作和触发器目录仍然更广。
- [官方 GitHub MCP 目录](../tools/benchmarks/connected-apps/github-catalog.json)记录了版本、二进制摘要、Qwen3-8B 分词器和三种配置。[公开 PR 对照](../tools/benchmarks/connected-apps/github-public-pr.json)读取同一条真实 PR，两边返回的 PR 号、标题、base SHA 和 head SHA 完全一致。官方结果为 6,776 tokens，Roppo 默认投影为 219 tokens。官方同时返回更多字段；这项统计只计算该次结果文本。
- [累计输入成本](../tools/benchmarks/connected-apps/direct-team.json)使用相同任务、结果及非连接器工具逐轮计数，包含主 Agent 与所有子 Agent。全量目录、完整发现、搜索并返回 schema、宿主直接识别资源、预先知道准确动作均有独立记录。主动预告和上游核验都有成本，详细表格应以该文件为准。
- [实际模型冒烟](../tools/benchmarks/connected-apps/model-smoke.json)通过正常 Direct 入口让本机 Qwen3-8B 获取 PR 标题和完整 head SHA，单模型与双助手均检查答案，双助手还必须各自有成功读取回执。该试验使用固定 GitHub 响应。
- [第一轮 20 对延迟与首试结果](../tools/benchmarks/connected-apps/github-latency.json)与[条件请求复测](../tools/benchmarks/connected-apps/github-latency-conditional.json)记录同一公开 PR 的逐次结果和 P50/P95。同一台机器和代理下，前两轮官方调用分别成功 20/20、20/20，Roppo 分别成功 19/20、17/20。
- [65 对分阶段诊断](../tools/benchmarks/connected-apps/github-read-diagnostics.json)中，6 次 Roppo 失败均在响应头之前收到连接重置。针对该错误，已授权 GET 可在原 9 秒预算内复核权限并重试一次。[修复后 20 对实测](../tools/benchmarks/connected-apps/github-latency-read-retry.json)中，Roppo 首次网络请求成功 16/20，4 次重试恢复 3 次，19 次调用返回完整一致的字段。官方调用成功 20/20。按所有调用计算，Roppo P50/P95 为 1.42/8.08 秒，官方为 0.72/1.51 秒。该样本仍有明显尾延迟差距。
- 浏览器验收覆盖九张设置卡、宿主网络开关、管理员注册 Gmail OAuth 应用、浏览器授权回调、自动启用、移除权限、窄屏 Slack 设置，以及 Linear 按团队名称提示并提交 UUID。OAuth 提供方和团队列表使用受控响应。GitHub 已有真实公共只读调用，其他八家的厂商协议及读写使用受控响应，尚需真实租户做最终验收。

仓库验收使用 Node 24。类型检查通过，独立 Harness 测试 200/200，打包后的 Harness 测试 9/9。主仓完整测试在默认并行度下有 8 项超过原有 5 秒时限。保持同一代码和测试时限，以 `npm test -- --maxWorkers=4` 重跑完整套件，3,274 项通过、4 项跳过。

### 同任务的累计输入

任务是读取明确指定的 GitHub PR，报告标题、base SHA 和 head SHA。下表每个数都是 Qwen3-8B 按聊天模板计算的整项任务输入 token，包含工具描述、返回结果、所有模型轮和所有参与者。四应用为 GitHub、Slack、Gmail 和 Outlook。

| 应用与参与者 | 全量注册当前授权动作 | 搜索并当轮返回 schema | 直接识别用户指定资源 | 事先知道正确动作的基线 |
| --- | ---: | ---: | ---: | ---: |
| 仅 GitHub，单 Agent | 9,329 | 10,392 | 6,672 | 6,299 |
| 仅 GitHub，主 Agent 和两个助手 | 15,398 | 16,986 | 12,454 | 12,368 |
| 四应用，单 Agent | 14,973 | 10,401 | 6,698 | 6,325 |
| 四应用，主 Agent 和两个助手 | 21,042 | 16,995 | 12,480 | 12,394 |

四应用下，直接识别资源相对全量注册分别减少 55.27% 和 40.69%。双助手比事先知道正确动作的基线多用 86 tokens。拆成先搜再查 schema 的两轮，在相同的四应用双助手任务中要用 21,376 tokens。本机实际模型另外运行单 Agent 和双助手各三次，六次都返回了正确标题和完整 head SHA；三个双助手任务都获得两个不同助手的读取回执。[逐轮分词记录](../tools/benchmarks/connected-apps/direct-team.json) · [实际模型记录](../tools/benchmarks/connected-apps/model-smoke.json)

模型首次可见的是平台和授权标识。宿主保存每个动作实际交付的结果，长结果可凭回执按页读取。部分提供方动作默认只取元数据或摘要，需要正文、补丁或附件时另行读取。只能按提供方当前版本重新抓取的字段，在版本变化后会要求重新读取。
