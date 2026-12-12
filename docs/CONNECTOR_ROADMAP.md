# Roppo 普通模式连接器实施方案

2026-12-03 核对。Roppo 对照版本为 `main@bdf5d8b` 和 `codex/harness-tools-dev@1c61901`。本文的“已接入”以普通 Chat 能用当前用户的授权完成一次操作为准。外部目录数量按当天官方页面的口径记录。

## 先做什么

第一项做 **GitHub PR 核查**。已有账号、仓库授权和 Issue 读取可以复用。一个任务就能覆盖单 Agent 快速查状态，以及多助手分别审变更和查 CI。第二项把 **Linear 工单和 Notion 页面**已有的官方登录接到普通 Chat。第三项做 **飞书云文档、Wiki 和多维表格读取**。这三项覆盖研发和中文办公，也能分别检验代码差异、长文档和结构化表格这三种高成本结果。

### 开源生态覆盖

目录口径不同。工作流组件可能包含触发器和格式转换，搜索源着重读取与索引，Agent 工具包可包含对同一个应用的多个动作。各行末尾有官方完整目录或工具清单，可直接查具体应用。

| 项目 | 当前可接入的代表服务 | 对 Roppo 有用的实现 |
| --- | --- | --- |
| Activepieces | 官方目录列出 778 个 pieces。研发有 GitHub、GitLab、Linear 和 Jira，办公有 Gmail、Drive、Docs、Sheets、Notion、Slack 和 Teams。还有 HubSpot、Salesforce、Shopify、Stripe、Postgres、S3，以及 HTTP、Webhook | 一个应用声明自己的认证方式、动作和事件。用这套分包思路组织适配器。产品继续用现有 Harness 调度。[完整目录](https://www.activepieces.com/pieces) · [认证接口](https://www.activepieces.com/docs/build-pieces/piece-reference/authentication) · [社区版与组件](https://github.com/activepieces/activepieces) |
| Onyx | 官方列出 40 多个搜索源，涉及 Google Drive、Gmail、Slack、GitHub、Jira、Confluence、SharePoint 等 | 借鉴按来源限定范围、增量更新和带出处的片段。Onyx 对源权限同步有套餐和服务范围限制。Roppo 第一版从用户当前可访问的原始资源按需读取。[完整目录](https://onyx.app/connectors) · [权限同步的适用范围](https://github.com/onyx-dot-app/onyx-foss/blob/main/documentation/admins/connectors/overview.mdx) |
| Composio | 官方平台目录显示 2,140 个 toolkits，例如 GitHub、Gmail、Slack、Notion、Sheets、Shopify、Drive、Supabase、HubSpot。开源 SDK 和托管工具目录是两个交付物 | 会话指定可发现哪些应用，已知动作可直接加载，其他动作按需搜索。长尾服务可以考虑托管集成，普通 Chat 的首批连接直接使用厂商服务。[完整目录](https://docs.composio.dev/toolkits) · [会话级工具发现](https://docs.composio.dev/docs/toolkits) · [SDK 源码](https://github.com/ComposioHQ/composio) |
| GitHub 官方 MCP、飞书官方 OpenAPI MCP | GitHub 覆盖仓库、Issue、PR、Actions 等工具组。飞书有消息、云文档、Wiki、多维表格等预设 | 直接采用官方维护的 API 契约、参数和权限说明。每个任务只开放自己的动作与资源。飞书区分应用身份和用户身份。[GitHub 工具配置与清单](https://github.com/github/github-mcp-server) · [飞书预设表](https://github.com/larksuite/lark-openapi-mcp/blob/main/docs/reference/tool-presets/presets.md) · [飞书认证模式](https://github.com/larksuite/lark-openapi-mcp) |

### 这个分支的实际起点

- **GitHub** 设置页可以使用本机已登录的 `gh` 账号，也可以填访问令牌。普通 Chat 的专用动作是读取指定仓库的 Issue。现有设置页可验证仓库权限，普通 Chat 的仓库选择器属于本方案的新增工作。宿主当前用 `owner`、`account`、`repository` 绑定它，并检查任务联网权限。产品的其他路径已有较多 GitHub 动作，普通 Chat 可复用其 API 经验。[账号设置](../web/chat/connectors.tsx) · [普通模式绑定](../src/direct-connectors.ts) · [宿主读取实现](../src/github-connector.ts)
- **Linear 和 Notion** 设置页已经能打开官方授权页，宿主已经管理回调、凭据续期和断开连接。现有回调使用宿主浏览器的本地地址，授权记录按应用保存。已登录账号经现有路径提供给个人模式的根 Worker。接到普通 Chat 时，要补上授权归属、会话资源选择和允许公开的只读动作。[OAuth 实现](../src/office-mcp.ts) · [现有工具入口](../src/tool-connections.ts) · [普通模式的连接选择](../src/direct-harness.ts)
- **飞书、钉钉、企业微信** 已有扫码机器人接入和选群流程。飞书已把准入消息和原会话回复接到 Connector Manager。云文档、知识库、表格和个人账号资源需要各自授权。Slack、Linear 的事件来源插件也已经存在。[扫码和选群](OFFICE.md) · [现有连接器迁移](CONNECTOR_RUNTIME.md) · [来源插件目录](../plugins/catalog.json)

## 用户要填什么

“零手填”指最终用户无需复制密钥，仍要选账号、资源并确认授权。下表写的是目标体验，已有入口已注明。托管版本由部署方提供已登记的应用。自建版本按所选服务配置一次客户端和回调。凭据只交给宿主。连接卡片分别显示登录账号、普通会话可用范围，以及最近一次成功读取的资源和时间。旧版 Linear / Notion 授权按应用只保存一份，升级后先由宿主用户确认归属，再按用户、工作区和授权版本保存。

| 顺序与连接器 | 首版动作 | 普通用户实际操作 | 部署方及备选方式 |
| --- | --- | --- | --- |
| 1 · GitHub | 按号读 Issue、PR 概况和 head SHA，按页看变更文件，按该 SHA 看 CI 的失败项。评论先生成草稿 | 已登录 `gh` 的本机用户可留空账号并点击验证，再选择仓库。现有手动方式只需一个有相应仓库读权限的 PAT。计划新增 GitHub App 浏览器安装，用户选择账号或组织、仓库并确认 | 本机方案复用现有宿主账号。托管方案由运营方登记 GitHub App 并保管私钥，多用户场景还要绑定登录用户和安装实例，按两者实际可见仓库收窄。组织可要求管理员批准。[GitHub 安装与授权](https://docs.github.com/en/apps/using-github-apps/installing-a-github-app-from-a-third-party) · [限制安装令牌范围](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation) |
| 2 · Linear | 用工单编号读取状态、负责人和更新时间，按范围列评论，按团队筛待办 | 点击现有“连接 Linear”，在官方页面授权。选择工作区，Roppo 中可选默认团队或项目。只查一张单时可直接给工单链接，无需 API key | 复用已有 OAuth 和官方远程 MCP。为普通模式提供只读授权，Linear 支持只读同意选项、只读端点或 `read` scope。旧授权由用户确认归属后启用。[Linear 官方 MCP](https://linear.app/docs/mcp) |
| 2 · Notion | 搜索已选知识范围，按页读取并返回标题、出处与所需段落 | 点击现有“连接 Notion”并在官方页面选择工作区、确认。任务里贴页面链接或从可访问页面里选，可设常用页面。无需 integration token | 沿用官方托管 MCP，与用户在 Notion 的权限及 Roppo 的页面范围取交集。对固定页面授权，先限制为读取该页。搜索仅在能约束返回范围时开放。[官方连接方式](https://developers.notion.com/guides/mcp/get-started-with-mcp) · [官方工具](https://developers.notion.com/guides/mcp/mcp-supported-tools) |
| 3 · 飞书文档、Wiki、多维表格 | 按链接和章节取文档，解析 Wiki 节点，按字段、筛选条件和游标读取记录 | 消息入口沿用飞书扫码、加机器人、选群。访问个人文档新增“授权飞书账号”，在官方页面确认，回到对话贴链接或选择资源。已获授权的用户无需输入 App Secret 或表 ID | 部署方提供已注册并开通所需权限的飞书应用、App ID、App Secret 和适用的回调配置。应用身份只读明确共享给应用的资料，个人资料使用用户身份。租户可能需要审批。[飞书官方认证](https://github.com/larksuite/lark-openapi-mcp) · [官方设备授权实现](https://github.com/larksuite/cli/blob/main/cmd/auth/login.go) |
| 后续 · 钉钉、企业微信、Slack | 读获准会话中已收到的消息及附件。主 Agent 可生成回复草稿，审批后回到指定会话 | 前两者使用已有扫码入口。加入目标群，按提示发送确认码并勾选群。Slack 计划用“添加到 Slack”网页登录、选工作区和频道，必要时邀请机器人加入频道 | 自建回退项为钉钉 Client ID/Secret、企微 Bot ID/Secret，Slack 的应用客户端和回调由部署方配置。机器人能收到的消息、历史读取和全群存档分别按平台权限开通。[钉钉 Stream](https://opensource.dingtalk.com/developerpedia/docs/learn/stream/protocol/) · [企微 SDK](https://github.com/WecomTeam/aibot-node-sdk) · [Slack 安装](https://docs.slack.dev/authentication/installing-with-oauth/) |
| 后续 · Google Drive、Docs、Sheets | 读取用户选中的文件或表格区域，按字段取元数据，多区域合并返回 | Google 登录，授权并在文件选择器里选文件。需要核对某张表时可以再选工作表和区域。日常用户零密钥 | 自建时部署方登记 OAuth 客户端、启用所需 API 并配置 Picker。优先使用 `drive.file` 约束文件范围，Roppo 仅开放只读动作。[Google Picker 与授权范围](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) · [字段投影](https://developers.google.com/workspace/drive/api/guides/fields-parameter) |
| 按团队需求加入 · Jira / Confluence、Microsoft 365 | Jira 工单和 Confluence 页面，或 OneDrive / SharePoint 文件和 Outlook 日历空闲时段 | 在厂商网页授权，选择站点、项目、文件或日历。一般无需手填密码或密钥 | Atlassian Cloud 用官方 MCP。Microsoft 365 用 Graph 委托权限，按租户策略完成管理员同意。邮件发送与日历写入单独申请。[Atlassian MCP](https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server/) · [Graph 权限](https://learn.microsoft.com/en-us/graph/permissions-overview) |
| 长尾 · 自定义 MCP 服务 | 为团队内部工具提供同样的发现、审批与分页 | 管理员选已登记的模板，普通用户按提示登录或选资源。无模板的 HTTP 服务由管理员填服务 URL 和允许的动作，有认证时再选凭据。stdio 由部署方指定可执行文件和参数 | 复用现有 stdio / Streamable HTTP。对支持标准 OAuth 的服务再提供浏览器授权入口。按本地可信清单标注可下放的只读操作。[当前接入说明](CONNECTOR_RUNTIME.md) · [MCP 授权规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) |

## 多 Agent 怎样少花 token、少调接口

以“核查 PR 改了什么，CI 为什么失败”为例。如果用户只问 PR 是否合并，主 Agent 一次读取即可。需要代码和测试两个独立结论时，再给两个助手分工。

1. **主 Agent 解析一次链接。** 宿主固定仓库、PR 编号和目标提交。已知 PR 直接提供对应动作。助手 A 收到变更文件读取权限，助手 B 收到该提交的检查读取权限。仓库令牌保留在宿主。其他连接器的完整工具说明留在目录里。[现有任务授权](../src/connector-read-grants.ts) · [MCP 工具发现](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
2. **先过滤，再给模型。** PR 首屏返回状态、提交、文件名和增删行数。根据路径按需读 diff。CI 返回失败检查与日志片段。文档按标题或块读取，表格先选列和范围。多页扫描可以在已有 Code Mode 里完成，只交回命中的几行、计数和出处。[产品的工具与结果入口](../src/direct-tool-surface.ts) · [程序化工具调用参考](https://www.anthropic.com/research/advanced-tool-use)
3. **相同授权的重复读只出网一次。** 复用已有进行中请求合并，校验同一主任务、主体、连接版本、授权参数和实际请求。不同账号、不同视图分别读取。每个助手仍有自己的回执。不同的读取可以并行，只有厂商提供批量 API 时才能合成一次上游请求。[现有合并条件](../packages/harness/src/connectors/manager.ts)
4. **转交证据引用。** 助手回传结论、来源链接、版本或读取时间、需要时可打开的原件引用。下游读取时重新核验授权。GitHub diff 同时固定基线和目标提交，评论和 CI 状态是可变数据，只在明确有效的时间和范围内复用。目前回放可以复核 Roppo 的连接版本。新适配器还要处理厂商侧单个资源的撤权，例如私有文档取消分享后，即使 OAuth 仍有效也要阻止读取旧原件。优先采用资源权限查询或可靠的权限变更事件，无法确认时要求重新读取。写入由主任务审批，保留操作回执，失去确认后先对账。[当前结果与授权机制](CONNECTOR_RUNTIME.md)
5. **把平台特性留在一个适配器内。** 工具清单、读写分类、资源定位、分页、限流和结果投影按应用组织。公共 OAuth、MCP、Schema 校验、QuickJS、调度、回执沿用现有实现。宿主提供账号选择、凭据、组织策略和审批交互。普通 Chat 调用只走 Harness。旧的按应用单例保存的授权在认领前不分给其他用户。[宿主账号管理](../src/office-mcp.ts) · [Harness 接口](../packages/harness/src/connectors/index.ts)

## 怎么验收

| 用例 | 判断依据 |
| --- | --- |
| 单 Agent 已知编号 | 与完整工具目录基线核对答案及来源。简单问题应能直接调用，记录工具说明输入 token、模型轮数和时延 |
| 主 Agent 加两名助手 | 对同一授权的同一条记录并发读取，应有两份任务回执、一次上游读取。不同授权或不同数据源按各自的实际调用数验收 |
| 一个 PR 有大量文件、一张表有上千行 | 对比全量返回和按字段、分页、Code Mode 筛选。数值和证据必须正确，分别记录全组输入与输出 token、传输字节、上游请求数、模型轮数和 P95 时延 |
| 多账号、撤权和中断 | 同一人切换工作区、组织收回权限、等待审批时撤权、供应商限流、断线重启均有覆盖。共享读取不能跨越授权，原件再次打开时仍检查权限，写入不能重复执行 |
| 厂商真实接入 | 每个应用至少走通一次普通用户授权、读取已知私有资源、断开后再次读取被拒。真实租户、受控协议服务、固定轨迹的结果分别记录 |

现有 Harness 有一个可复现的对照。Qwen3-8B 和合成工单任务中，主 Agent 加两名助手的全组输入为 15,525 → 3,107 token，输出为 196 → 240，上游读取为 2 → 1。另一个固定轨迹用例的模型轮数为 6 → 8，说明按需发现也会增加往返。生产连接器需要在相同模型、任务、权限、数据和答案质量下重新测量。[对照报告与原始记录](../packages/harness/experiments/2026-12-03-connector-manager/README.md)
