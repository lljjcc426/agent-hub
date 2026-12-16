# 普通会话的应用连接器

在 Roppo 中打开 **配置 → 连接器 → 普通会话应用**。首次使用时启用宿主的任务联网。每个账号单独选择普通会话可用的连接和资源，可以同时启用多个页面或群组。移除会话权限后，新任务及进行中的后续读取都会重新检查授权。

## 接入与能力

| 应用 | 用户怎么接入 | 普通会话已实现的操作 |
| --- | --- | --- |
| GitHub | 点击「前往 GitHub 授权」，确认后账号对自己的普通会话生效 | 分页列出可访问仓库，读 Issue、评论、PR 列表与详情、文件差异、指定 ref 的仓库文件、CI 检查和外部状态。可对 Issue 或 PR 发评论 |
| Linear | 点击官方 MCP 授权。可按名称或 key 选团队，也可手填团队 UUID；留空表示该账号授权的工作区 | 找团队、搜索和读取 Issue、读取讨论、创建与更新 Issue、添加评论。固定团队的读写都检查归属 |
| Slack | 点击 Slack 登录。可选择搜索公开频道或同时搜索私有频道和私信，文件、成员及发消息分别授权 | 读频道历史和讨论串、发帖或回复。普通会话可生成工作区查询入口，点开后实时搜索消息、频道及已授权的文件和成员 |
| Gmail | 点击 Google 登录。只读默认开启，可另选写入权限 | 列标签、搜索、读邮件和邮件串、列附件与分段读取 UTF-8 附件、创建和复核草稿、向明确收件人发信。搜索预览按页批量读取 |
| Outlook | 邮件和日历可分别选择关闭、只读或读写，再点击 Microsoft 登录。只用日历可以关闭邮件 | 查询邮件、会话、文件夹、附件，建草稿、发信。列日历、按时间查日程、读详情、查忙闲、创建或改删日程、回应邀请 |
| Notion | 点击官方 MCP 授权。可粘贴某一页的链接或 ID，留空表示账号已共享的工作区 | 工作区搜索、分页读取页面及讨论、评论、在指定父页下建子页、追加内容。由上游实际公布的动作和参数决定可用操作 |
| 飞书 | 扫码接入机器人，选群或点「仅连接文档」。文档模式中选机器人并粘贴已分享给应用的云文档、Wiki 文档或 Base 数据表链接 | 查找和读取已接收群消息、读文本附件、回复；读取文档信息和分块内容、解析 Wiki、读取表字段、筛选和分页取记录 |
| 钉钉 | 扫码连接机器人，按提示在目标群确认并选群 | 搜索已接收的授权群消息、分页读消息、审批后回复原消息 |
| 企业微信 | 扫码连接智能机器人，确认并选择群 | 搜索已接收的授权群消息、分页读消息、读取文本附件、回复原群消息 |

Slack、Gmail、Outlook 的首次自托管部署需要管理员在平台登记 OAuth 应用，并在 Roppo 设置页填写 Client ID、平台要求的 Client secret，登记所显示的本机回调地址。也可为宿主配置 `ROPPO_{SLACK,GMAIL,OUTLOOK}_CLIENT_ID` 和对应 `_CLIENT_SECRET`。Slack 启用 PKCE 并使用 localhost 回调。配置完成后，普通用户只需点击授权。授权回调成功，任务联网已开启且期间授权设置未被修改时，Roppo 自动为该用户启用应用。收发消息、建草稿等操作还受会话的审批模式控制。[Slack PKCE](https://docs.slack.dev/authentication/using-pkce/) · [Gmail 授权范围](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Microsoft 授权代码流程](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)

Slack、Gmail、Outlook 的登录凭据按 Roppo 账号保存。GitHub、Linear、Notion 和企业机器人沿用当前宿主接入的身份，普通会话的资源授权按 Roppo 账号保存。多人共用同一宿主时，应由有权使用该平台身份的操作者配置资源。

企业机器人读取已接收并获准的群消息。飞书文档还要求管理员开通对应只读权限，并把资源分享给机器人。邮件附件正文支持 UTF-8 文本，二进制文件和图片提供元数据。[飞书官方 MCP 能力](https://github.com/larksuite/lark-openapi-mcp) · [Graph 邮件附件](https://learn.microsoft.com/en-us/graph/api/message-list-attachments?view=graph-rest-1.0)

### GitHub 官方授权

部署方在 GitHub 登记 OAuth App，将回调地址设为本机或部署域名下的 `/api/connected-apps/github/callback`。在设置页保存 Client ID 和 Client Secret，或在服务环境中配置 `ROPPO_GITHUB_CLIENT_ID` 与 `ROPPO_GITHUB_CLIENT_SECRET`。每位使用者在 GitHub 确认自己的账号和权限。旧版 CLI 和令牌连接需要重新授权。

成功回调后，当前账号的普通会话会在下一轮获得同一个 GitHub 工具目录。仓库随调用指定，仓库列表按页读取。私有仓库与组织资源的访问取决于用户实际同意的 OAuth 范围、组织审批和 SSO，写操作沿用会话审批。GitHub 设置中的「已授权的 OAuth 应用」可撤销服务端授权。[GitHub 授权流程](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps) · [GitHub 权限范围](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)

### 在会话里查 Slack

在 Slack 设置卡中选择工作区搜索范围，按需勾选文件、成员，再点「为普通会话连接 Slack」。已有账号也要完成这次授权。管理员须使用企业内部应用或已上架 Slack Marketplace 的应用，并登记所选的 `search:read.*` 用户权限。搜私有频道或私信还需要用户在 Slack 内同意。关键字可直接检索；语义检索取决于 Slack 套餐、工作区 AI 设置和查询内容。[Slack 接入与权限](https://docs.slack.dev/apis/web-api/real-time-search-api/)

在普通会话中说“在 Slack 找关于发布窗口的讨论”，点回复里的链接即可在当前对话打开结果，也可以从设置卡直接搜索。默认查消息、每页请求 8 条，可按需翻页查看来源。主 Agent、助手和 Code Mode 都可以准备查询。Slack 要求结果实时使用，持久会话只记录查询和入口；命中正文、来源链接、翻页游标和本机模型回答都只在临时视图中出现。关闭或切走页面会清除所显示的结果。打开历史入口会重新检查账号授权并向 Slack 查询。同一账号同时打开相同查询时只发一个在途请求。[Slack 搜索方法与限流](https://docs.slack.dev/reference/methods/assistant.search.context/)

如需“用本机模型根据本页回答”，管理员可将 `ROPPO_SLACK_LIVE_MODEL_BACKEND` 设为已有的 `openai-chat` 后端名称。地址使用数字环回地址 `127.0.0.1` 或 `[::1]`，对应服务须关闭请求内容日志和训练留存。点击后复查当前页，最多选取前 10 条命中、合计 6,400 个正文字符。模型不带工具，回答中的编号对应页面上的来源。基础搜索只需 Slack 授权。

### 在会话里用 Outlook 日历

打开 Outlook 设置卡，将「日历权限」设为「只读日历」或「读取和编辑日程」，再点「为普通会话连接 Outlook」。把「邮件权限」设为「不开启」即可仅授权日历。读取和写入分别使用 Microsoft 的 `Calendars.Read` 与 `Calendars.ReadWrite` 委托权限。已有邮件登录会在授权成功后才获得日历工具。把宿主回退到只认识邮件的旧版本时，启用了新权限的账号需重新登录。[Microsoft 委托权限](https://learn.microsoft.com/en-us/graph/permissions-reference#calendarsread)

可以问“下周一到周五我有哪些安排”，或“找我和同事各有半小时空闲的时间”。时间范围视图展开重复会议的实际场次和例外；默认只给摘要，议程正文和参会人按需分段读取。忙闲查询一次最多查 20 个邮箱或会议室，仅支持 Microsoft 工作或学校账号。同一授权下，多个助手并发查同一页时可合并请求；下一页的短游标绑定到账号、日历、范围及页大小，有效期一小时。[Graph 日程视图](https://learn.microsoft.com/en-us/graph/api/calendar-list-calendarview?view=graph-rest-1.0) · [Graph 忙闲查询](https://learn.microsoft.com/en-us/graph/api/calendar-getschedule?view=graph-rest-1.0) · [Graph 分页](https://learn.microsoft.com/en-us/graph/paging)

可以说“每周二上午九点安排项目例会，共四次”，也可以改期、取消或接受、暂定、拒绝邀请。创建支持定时、全天及按日、按周重复，跨夏令时的系列可指定当地时区。添加参会人会发送邀请，写操作遵循当前会话审批策略。改动已有事件时会在发送前复核事件版本；操作整组重复会议需显式指定。遇到发送结果未知的情况，宿主保留原回执供核对。[Graph 创建事件](https://learn.microsoft.com/en-us/graph/api/user-post-events?view=graph-rest-1.0) · [Graph 回应邀请](https://learn.microsoft.com/en-us/graph/api/event-accept?view=graph-rest-1.0)

## 实现与历史代码取舍

| 层 | 复用与新实现 |
| --- | --- |
| 独立 Harness | 复用 ConnectorManager 的任务授权、只读子授权、并发读取合并，沿用已有 Code Mode、持久执行回执和结果分页机制。MCP 与原生应用共用渐进目录，搜索时可一次获取最佳匹配的 schema |
| Roppo 宿主 | 新增当前用户的账户授权、资源选择、凭据版本、活跃连接撤销和源码证据复核。普通会话组装权限后交给 Harness 执行。权限检查覆盖子任务提示、报告、文件提案、保留结果和后端会话恢复 |
| 平台适配 | GitHub 复用宿主的账号读取和 REST 客户端。Linear、Notion 用官方托管 MCP 和 MCP SDK；飞书、企微复用现有 SDK，钉钉复用 Stream 会话。Slack、Gmail、Outlook 封装厂商 API、OAuth、分页和错误语义。此批无需另行部署集成平台 |

主仓库曾专门修过 GitHub 首次连接、请求复用、限流以及消息路由，相关提交包括 `aa999c8`、`8e5afab` 和 `9ccf973`。代码及回归记录能说明具体缺陷与修复，不能提供每个平台线上成功率的分母。保留经过测试的身份与传输，重新实现普通会话授权、动作适配与投影。只读 GitHub 登录可独立工作，飞书注册新增只读文档权限。旧版只接受带群 ID 的飞书配置，回退到该版本前应先移除「仅连接文档」来源。

## 多 Agent 怎么省调用

主 Agent 收到明确且唯一匹配授权对象的 PR 链接、工单编号或页面链接时，宿主直接提供一条已校验参数的候选读取。未知动作通过 `connector_tool_search` 搜索，`includeSchema:true` 可以当轮返回最佳匹配的参数契约。通用调用使用 `connector_tool_call`，多个独立操作可走现有 Code Mode。已知操作的单模型会话沿用同一入口。

两个助手需要独立核对同一对象时，主 Agent 可提交一项带固定 `connectorReads` 的任务并设置 `readers:2`。每个助手只接收自己的读取索引和固定参数，各自有执行回执。同一授权内同时读取相同版本和参数时，Harness 合并在途请求。交回结果或重开历史原件时，宿主仍会复查可见性和内容版本。存储的凭据不进入模型上下文。超时而无法确认的写入保留为结果未知，避免自动重发。

## 复测与对照

本轮使用 Node 24。合入同分支的助手委派修改后，产品类型检查通过，运行 `npm test -- --maxWorkers=4` 得到 3,288 项通过、4 项跳过。独立 Harness 的 200 项测试及打包后的 9 项测试全部通过。

Chrome 复测覆盖了普通会话 OAuth、Slack 成员搜索、翻页、关闭时清除正文，以及 Outlook 只授权日历的流程。本地 Qwen3.8-27B 从合成的 Slack 搜索结果答对了日期和时间。连接器回归覆盖授权撤销、降权刷新、审批、重复提交、日程冲突与跨账号游标拒绝。Slack 和 Microsoft 上游使用受控响应，真实租户的授权成功率与延迟仍待验证。[Slack 回归](../tests/slack-live-search.spec.ts) · [Outlook 日历回归](../tests/outlook-calendar.spec.ts) · [普通会话回归](../tests/direct-harness.spec.ts) · [日历 token 记录](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/tools/benchmarks/connected-apps/calendar-context.json)

- [九个平台公开目录横向对照](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/docs/CONNECTED_APPS_COMPARISON.md)以 Composio 与 Activepieces 对照动作、触发器和认证，区分国内飞书与国际 Lark。上表实现了选定工作流，竞品支持的完整动作和触发器目录仍然更广。
- [官方 GitHub MCP 目录](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/tools/benchmarks/connected-apps/github-catalog.json)记录了版本、二进制摘要、Qwen3-8B 分词器和三种配置。[公开 PR 对照](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/tools/benchmarks/connected-apps/github-public-pr.json)读取同一条真实 PR，两边返回的 PR 号、标题、base SHA 和 head SHA 完全一致。官方结果为 6,776 tokens，Roppo 默认投影为 219 tokens。官方同时返回更多字段；这项统计只计算该次结果文本。
- [累计输入成本](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/tools/benchmarks/connected-apps/direct-team.json)使用相同任务、结果及非连接器工具逐轮计数，包含主 Agent 与所有子 Agent。全量目录、完整发现、搜索并返回 schema、宿主直接识别资源、预先知道准确动作均有独立记录。主动预告和上游核验都有成本，详细表格应以该文件为准。
- [实际模型冒烟](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/tools/benchmarks/connected-apps/model-smoke.json)通过正常 Direct 入口让本机 Qwen3-8B 获取 PR 标题和完整 head SHA，单模型与双助手均检查答案，双助手还必须各自有成功读取回执。该试验使用固定 GitHub 响应。
- [第一轮 20 对延迟与首试结果](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/tools/benchmarks/connected-apps/github-latency.json)与[条件请求复测](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/tools/benchmarks/connected-apps/github-latency-conditional.json)记录同一公开 PR 的逐次结果和 P50/P95。同一台机器和代理下，前两轮官方调用分别成功 20/20、20/20，Roppo 分别成功 19/20、17/20。
- [65 对分阶段诊断](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/tools/benchmarks/connected-apps/github-read-diagnostics.json)中，6 次 Roppo 失败均在响应头之前收到连接重置。针对该错误，已授权 GET 可在原 9 秒预算内复核权限并重试一次。[修复后 20 对实测](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/tools/benchmarks/connected-apps/github-latency-read-retry.json)中，Roppo 首次网络请求成功 16/20，4 次重试恢复 3 次，19 次调用返回完整一致的字段。官方调用成功 20/20。按所有调用计算，Roppo P50/P95 为 1.42/8.08 秒，官方为 0.72/1.51 秒。该样本仍有明显尾延迟差距。
- 浏览器验收覆盖九张设置卡、宿主网络开关、管理员注册 Gmail OAuth 应用、浏览器授权回调、自动启用、移除权限、窄屏 Slack 设置，以及 Linear 按团队名称提示并提交 UUID。OAuth 提供方和团队列表使用受控响应。GitHub 已有真实公共只读调用，其他八家的厂商协议及读写使用受控响应，尚需真实租户做最终验收。

九个连接器首次交付时使用 Node 24。类型检查通过，独立 Harness 测试 200/200，打包后的 Harness 测试 9/9。主仓完整测试在默认并行度下有 8 项超过原有 5 秒时限。保持同一代码和测试时限，以 `npm test -- --maxWorkers=4` 重跑完整套件，3,274 项通过、4 项跳过。

### 同任务的累计输入

任务是读取明确指定的 GitHub PR，报告标题、base SHA 和 head SHA。下表每个数都是 Qwen3-8B 按聊天模板计算的整项任务输入 token，包含工具描述、返回结果、所有模型轮和所有参与者。四应用为 GitHub、Slack、Gmail 和 Outlook。

| 应用与参与者 | 全量注册当前授权动作 | 搜索并当轮返回 schema | 直接识别用户指定资源 | 事先知道正确动作的基线 |
| --- | ---: | ---: | ---: | ---: |
| 仅 GitHub，单 Agent | 9,329 | 10,392 | 6,672 | 6,299 |
| 仅 GitHub，主 Agent 和两个助手 | 15,398 | 16,986 | 12,454 | 12,368 |
| 四应用，单 Agent | 14,973 | 10,401 | 6,698 | 6,325 |
| 四应用，主 Agent 和两个助手 | 21,042 | 16,995 | 12,480 | 12,394 |

四应用下，直接识别资源相对全量注册分别减少 55.27% 和 40.69%。双助手比事先知道正确动作的基线多用 86 tokens。拆成先搜再查 schema 的两轮，在相同的四应用双助手任务中要用 21,376 tokens。本机实际模型另外运行单 Agent 和双助手各三次，六次都返回了正确标题和完整 head SHA；三个双助手任务都获得两个不同助手的读取回执。[逐轮分词记录](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/tools/benchmarks/connected-apps/direct-team.json) · [实际模型记录](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/tools/benchmarks/connected-apps/model-smoke.json)

模型首次可见的是平台和授权标识。宿主依照连接器的保留规则交付结果。可保留的长结果按回执分页读取，Slack 工作区搜索依照上文的实时视图流程打开。部分提供方动作默认只取元数据或摘要，需要正文、补丁或附件时另行读取。只能按提供方当前版本重新抓取的字段，在版本变化后会要求重新读取。
