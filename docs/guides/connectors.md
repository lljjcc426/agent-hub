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
| Kaggle | 在「外部应用与会话渠道」中选择公开访问、账号登录或 API Token | 搜索数据集和模型，查询比赛、榜单与提交，读取或运行 Notebook。可用工具随登录方式和 Kaggle 账号权限而变化 |
| 飞书 | 扫码接入机器人，选群或点「仅连接文档」。文档模式中选机器人并粘贴已分享给应用的云文档、Wiki 文档或 Base 数据表链接 | 查找和读取已接收群消息、读文本附件、回复；读取文档信息和分块内容、解析 Wiki、读取表字段、筛选和分页取记录 |
| 钉钉 | 扫码连接机器人，按提示在目标群确认并选群 | 搜索已接收的授权群消息、分页读消息、审批后回复原消息 |
| 企业微信 | 扫码连接智能机器人，确认并选择群 | 搜索已接收的授权群消息、分页读消息、读取文本附件、回复原群消息 |

Slack、Gmail、Outlook 的首次自托管部署需要管理员在平台登记 OAuth 应用，并在 Roppo 设置页填写 Client ID、平台要求的 Client secret，登记所显示的本机回调地址。也可为宿主配置 `ROPPO_{SLACK,GMAIL,OUTLOOK}_CLIENT_ID` 和对应 `_CLIENT_SECRET`。Slack 启用 PKCE 并使用 localhost 回调。配置完成后，普通用户只需点击授权。授权回调成功，任务联网已开启且期间授权设置未被修改时，Roppo 自动为该用户启用应用。收发消息、建草稿等操作还受会话的审批模式控制。[Slack PKCE](https://docs.slack.dev/authentication/using-pkce/) · [Gmail 授权范围](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Microsoft 授权代码流程](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)

Slack、Gmail、Outlook 的登录凭据按 Roppo 账号保存。GitHub、Linear、Notion 和企业机器人沿用当前宿主接入的身份，普通会话的资源授权按 Roppo 账号保存。多人共用同一宿主时，应由有权使用该平台身份的操作者配置资源。

企业机器人读取已接收并获准的群消息。飞书文档还要求管理员开通对应只读权限，并把资源分享给机器人。邮件附件正文支持 UTF-8 文本，二进制文件和图片提供元数据。[飞书官方 MCP 能力](https://github.com/larksuite/lark-openapi-mcp) · [Graph 邮件附件](https://learn.microsoft.com/en-us/graph/api/message-list-attachments?view=graph-rest-1.0)

### Kaggle

打开 **设置 → 连接器 → 外部应用与会话渠道 → Kaggle**，按提示开启任务联网。连接后可以问「在 Kaggle 找到 Iris 数据集，列出字段和许可协议」。

- **公开访问** 仅开放已确认支持匿名访问的只读工具。部分文件、排行榜和个人资源需要登录。
- **账号登录** 在浏览器确认 Kaggle OAuth 授权。Kaggle 请求资源管理权限（`resources.admin:*`），回调地址需使用本机 HTTP 地址。
- **API Token** 使用 [Kaggle 设置](https://www.kaggle.com/settings/api) 生成的 `KGAT` 令牌。将令牌填入设置页，避免粘贴到聊天中。

后两种方式会读取算力配额来验证身份。连接后点「测试并刷新」更新工具目录，按名称或用途搜索工具。每个宿主保留一个 Kaggle 连接，只有建立连接的 Roppo 账号可在会话中调用 `@kaggle`。更换方式时，新连接验证成功后才会替换原连接。断开会移除本地凭据，若要撤销 API Token，请同时在 Kaggle 设置中删除。

写入、运行和比赛提交遵循当前审批设置。运行 Notebook 可能消耗 GPU 或 TPU 配额。部分赛事工具需要报名、接受规则或拥有赛事管理权限。若提交结果不明，先在 Kaggle 核对提交记录再决定是否重试。[Kaggle MCP 文档](https://www.kaggle.com/docs/mcp)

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

### 普通会话使用连接器

在 `toolConnections` 中配置服务，在 `execution.direct.toolConnections` 中列出允许普通模式使用的连接 ID。主 Agent 可按名称查找动作，按需读取完整参数说明。需要多次调用时，可以在 `code_mode` 中筛选或统计结果，只把需要的值送回模型。长结果附原件引用，可用工具提示中的读取入口分页查看。

Direct 助手默认继承上级已获准转交的 MCP 只读工具。对于同名网页工具，自动继承仅限 `web-search` 连接中同时列入 `allowedTools`、`readOnlyTools` 和 `assistantReadTools` 的 `web_search` 与 `web_read`。助手自行决定是否调用。这个默认值不改变文件范围、命令联网权限、浏览器权限或其他连接器权限。计划模式和角色的工具限制仍然生效。

在 `direct_delegate` 的每个任务中，可以单独控制读取范围。

| 任务字段 | 效果 |
| --- | --- |
| 省略 `requires` 和 `connectorReads` | 继承上级可转交的读取授权。连接器不可用时仍可做本地工作。 |
| `"requires": ["web_read"]` | 只要求并转交网页读取。不可用时在创建任务前报错。 |
| `"connectorReads": []` | 不转交连接器读取权限。下级继续派工也无法恢复这些权限。 |
| `"connectorReads": [{ "connection": "web-search", "tool": "web_read", "arguments": { "sources": ["https://example.org/"] } }]` | 仅转交这个固定请求。助手按下标读取，不能更改参数。 |

纯网页核对可以只写 `{"tasks":[{"task":"核对原文并附上来源","files":[]}]}`。`files: []` 仅表示不提供工作区文件。显式 `connectorReads` 取代默认列表。如果同时填写 `requires`，列表必须满足所有必需项。其他 MCP 连接器可继承宿主已授权助手自由调用的只读动作。同名的网页工具只从指定的 web-search 连接自动继承，其余动作仍需明确授权。用 `arguments: "assistant"` 可允许助手自行构造参数，前提是连接器已将该动作授权给助手。

同一位助手在一次运行中重复调用相同的网页工具，参数相同时可以复用已成功取得的结果。短内容直接返回，分页时可用 `snapshot` 和 `next_start` 继续读取，段落里的 `cite` 是引用链接。长内容附原件引用，可按提示用 `resource_read` 或 `tool_result` 回读。不同助手、不同轮次和不同分页参数各自读取。每次请求仍会校验参数和权限，并计入工具调用预算。

要重新核对网页，在工具参数最外层传 `webView: "full"`。使用 `connector_tool_call` 时请同时换一个新的 `requestId`，已有编号用于重放原操作。刷新会先撤销相同请求在普通和精简视图中的旧结果，失败后再次普通读取也会重试。网页服务自身仍可能返回快照或缓存，请结合来源和抓取时间判断时效。部分失败的搜索或页面不会复用，`code_mode` 中的网页调用继续返回原工具结果。

多个助手同时读取相同的已授权资料时可以共享一次上游调用，各自的回执独立记录。写入按 Chat 当前审批模式执行。服务端已收到写入但客户端未拿到确认时，回执会标为待核对。架构与迁移细节见[连接器运行说明](../development/connectors.md)。

### 团队恢复时区分独立的写入目标

当 `execution.direct.teamRecovery` 为 `reconcile` 时，已发出但没有可靠回执的操作会保持未决。默认情况下，同一 MCP 连接上的后续写入也会暂缓，独立的分析仍可继续。如果服务能保证某个工具按固定参数写入互不影响的资源，可以在对应的 `toolConnections` 配置中加入以下字段。

```yaml
writePartitions:
  - tool: submit
    argument: queue
    values: ["A", "B"]
```

这个示例要求 `submit` 已列在 `allowedTools` 中，且为写工具。只有同一版本的该工具、顶层参数 `queue` 的值都与配置精确匹配并且不同，才允许在 A 回执丢失时继续写 B。两次调用仍分别检查授权。不要把随机请求 ID、别名、可被其他参数覆盖的路径或共享同一资源的队列配成独立目标。配置本身不能让外部服务获得幂等性。

工具返回 `status: not_sent` 和 `executed: false` 时，本次调用没有发出。`priorOperation` 指向先前的操作，按其原始回执核实结果。旧请求仍有未决写入时，只能报告进展。调整配置会改变连接绑定，在途任务可能暂停。回退到不识别该字段的版本前，请先移除对应规则并核对在途任务。

## 接入排障

检查所选账号、资源范围、允许的工具、当前任务的网络策略和父级限制。读取失败时先看工具发现和授权结果。写入超时先按回执查服务端状态。配置可参考[集成示例](../../examples/config.integrations.json)和 [MCP 模板](../../examples/mcp.template.json)。
