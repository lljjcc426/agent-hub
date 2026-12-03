# 九个应用的公开连接器对照

核查日期为 2026-12-03。下表的 Composio 数字取自每个产品独立页面的 Tools 和 Triggers，Activepieces 数字取自每个 piece 独立页面的 Actions 和 Triggers。斜线前是动作数，后是触发器数。Composio 的公开产品页和开发者目录有时显示不同数字，复查时请使用表格所链接的产品页。两家都可能更新目录。[Composio 开发者目录](https://docs.composio.dev/toolkits) · [Activepieces 公开目录](https://www.activepieces.com/pieces)

| 应用 | Composio 动作 / 触发器、认证和代表能力 | Activepieces 动作 / 触发器、认证和代表能力 |
| --- | --- | --- |
| GitHub | **883 / 46**。OAuth 2.0。可为 Issue 指派负责人、打标签、邀请仓库协作者。[产品页](https://composio.dev/toolkits/github) | **19 / 14**。OAuth 2.0、自定义认证或 API Key。可由新 PR、Issue、Push 或审查请求触发流程。[Piece](https://www.activepieces.com/pieces/github) |
| Linear | **47 / 12**。OAuth 2.0 或 API Key。可创建评论、添加评论表情、归档 Issue。[产品页](https://composio.dev/toolkits/linear) · [工具文档](https://docs.composio.dev/toolkits/linear) | **13 / 8**。API Key。可创建或更新 Issue、项目，监听 Issue 变更。[Piece](https://www.activepieces.com/pieces/linear) |
| Slack | **165 / 9**。OAuth 2.0。覆盖频道、消息和文件。[产品页](https://composio.dev/toolkits/slack) | **29 / 15**。OAuth 2.0 或自定义认证。可读频道历史、用用户令牌搜索消息、发频道消息、上传文件、等待审批按钮。[Piece](https://www.activepieces.com/pieces/slack) |
| Gmail | **61 / 2**。OAuth 2.0。覆盖邮件、草稿、标签。[产品页](https://composio.dev/toolkits/gmail) | **11 / 4**。OAuth 2.0 或自定义认证。可搜索和读取邮件、创建回复草稿、收发邮件及操作标签。[Piece](https://www.activepieces.com/pieces/gmail) |
| Outlook | **317 / 5**。页面列出 OAuth 2.0 和服务到服务 OAuth 2.0，实际可用操作取决于委托或应用权限；同一工具包包含邮件和日历。[产品页](https://composio.dev/toolkits/outlook) | 邮件 **12 / 3**，日历 **4 / 0**。两者均使用 OAuth 2.0。邮件支持草稿、移动邮件和下载附件；日历列出新建、删除、列事件和自定义 API。[邮件 Piece](https://www.activepieces.com/pieces/microsoft-outlook) · [日历 Piece](https://www.activepieces.com/pieces/microsoft-outlook-calendar) |
| Notion | **59 / 8**。OAuth 2.0 或 API Key，使用集成 capabilities 及共享页面限制数据访问。[产品页](https://composio.dev/toolkits/notion) · [认证说明](https://docs.composio.dev/toolkits/notion) | **15 / 4**。OAuth 2.0 或自定义认证。可创建或追加页面、读取块、搜索或更新数据库条目。[Piece](https://www.activepieces.com/pieces/notion) |
| 飞书 / Lark | **Lark 451 / 0**。Lark 页面列出 OAuth 2.0、聊天、日历、文档与审批。开发者目录中触发器数为 0。国内飞书租户的应用注册、回调域和授权兼容性仍需分别实测。[Lark 产品页](https://composio.dev/toolkits/lark) · [开发者目录](https://docs.composio.dev/toolkits) | 在公开目录按 Lark、Feishu 检索，未查到独立条目。[公开目录](https://www.activepieces.com/pieces) |
| 钉钉 | 在目录按 DingTalk、Ding Talk 检索，未查到独立条目。[开发者目录](https://docs.composio.dev/toolkits) | 同名检索未查到独立条目。[公开目录](https://www.activepieces.com/pieces) |
| 企业微信 / WeCom | 在目录按 WeCom、WeChat、Weixin 检索，未查到企业微信独立条目。[开发者目录](https://docs.composio.dev/toolkits) | 同名检索未查到企业微信独立条目。[公开目录](https://www.activepieces.com/pieces) |

“未查到独立条目”只表示上述官方目录的检索结果。社区 piece、私有部署、通用 HTTP 动作、机器人 Webhook 可以有不同覆盖。工具计数也会受拆分粒度、服务账号权限、事件触发器及捆绑产品影响。Activepieces 在产品页公开 piece 的 MIT 许可和源码入口；Composio 的目录描述其平台托管能力，SDK 的开源许可应与托管连接器实现分别核实。[Activepieces 源码](https://github.com/activepieces/activepieces) · [Composio SDK](https://github.com/ComposioHQ/composio)

## 同一任务与 GitHub 官方 MCP 对照

使用 GitHub 官方 MCP Server v2.3.0 和同一账号读取公开 PR 的编号、标题及 base/head SHA。双方成功时这四个字段完全一致。官方默认只读工具目录有 27 项，若只启用 PR 读取，工具契约为 561 tokens。Roppo 同一目标动作的契约为 161 tokens。官方完整 PR 结果为 6,776 tokens，Roppo 默认返回指定字段及紧凑摘要，为 219 tokens。均由 Qwen3-8B 分词器测量。[官方实现](https://github.com/github/github-mcp-server) · [工具目录](../tools/benchmarks/connected-apps/github-catalog.json) · [真实 PR 结果](../tools/benchmarks/connected-apps/github-public-pr.json)

在最后 20 对交错真实调用中，官方成功 20 次，P95 为 1.51 秒。Roppo 成功 19 次，P95 为 8.08 秒，其中 3 次依靠只读请求重试恢复。覆盖、结果大小、成功率和延迟各有独立口径。Composio 与 Activepieces 的动作表来自公开目录，两者的托管服务未运行同任务计时。[每次读取和分阶段计时](../tools/benchmarks/connected-apps/github-latency-read-retry.json)

## Slack 搜索和 Outlook 日历

Slack 的 Activepieces 目录提供消息搜索。Roppo 采用 Slack 实时搜索 API，单个按需发现的工具可查消息、频道、文件和成员。普通会话保留查询入口，用户打开时才请求 Slack；来源和可选的本机模型答复显示在同一临时视图。多助手准备查询不会增加 Slack 请求数。受控并发测试验证两个同时打开的相同查询共发一次上游请求。[Activepieces Slack](https://www.activepieces.com/pieces/slack) · [Slack 实时搜索 API](https://docs.slack.dev/apis/web-api/real-time-search-api/) · [并发与存储测试](../tests/slack-live-search.spec.ts)

Activepieces 的 Outlook 日历列出 4 个动作，其中一个为自定义 API 调用。Roppo 有 8 个原生日历动作，分别覆盖日历列表、范围视图、单个日程、忙闲、创建、更新、删除及回应邀请。按用户选择的授权暴露读写动作。对重复会议与多人空档，Agent 可以直接选择范围视图或忙闲查询，无需自行拼装 Graph 请求。本次在受控环境验证了相同账号并发读、版本冲突、回执复用和审批；Slack、Outlook 与托管竞品的同租户成功率、端到端延迟和总 token 仍待实测。[Activepieces Outlook 日历](https://www.activepieces.com/pieces/microsoft-outlook-calendar) · [Graph 日历视图](https://learn.microsoft.com/en-us/graph/api/calendar-list-calendarview?view=graph-rest-1.0) · [日历契约测试](../tests/outlook-calendar.spec.ts)

日历样本含两场合成会议，每场均有议程及两名参会人。两个助手并发读取同一窗口，实际调用适配器一次，会议 ID、主题、起止时间、取消状态全部一致。用本机 Qwen3.8-27B 分词器分别计数，完整样本页为 468 tokens，范围视图的返回值为 264；8 项日历工具的 JSON 描述为 5,065 tokens，单独加载范围查询为 619。这些数字只计序列化的结果或工具描述。整轮提示、发现调用、用户操作及模型推理均需另计。[固定样本与复跑脚本](../tools/benchmarks/connected-apps/calendar-context.ts) · [分词记录](../tools/benchmarks/connected-apps/calendar-context.json)

## 对 Roppo 的意义

- 将“按 ID 读取私有资源”“搜索到足够的信息”“生成草稿”“审批并发送”分别作为验收任务。跨产品比较应使用相同数据、用户权限和成功条件。向模型注册多少动作、列出了多少触发器，均不能替代任务成功率。
- 评估多 Agent 开销时，分别记录模型收到的工具定义、结果 token、实际发往上游的 HTTP 请求、上游计费操作和等待时间。Gmail 返回 ID 的搜索只用一次 HTTP 请求，带信头预览的搜索另发一个只读批请求；批内每条子请求仍占用 Gmail API 配额。[Gmail 请求批处理](https://developers.google.com/workspace/gmail/api/guides/batch)
- 把管理员首次注册应用和普通用户日常授权分别计时。Slack 的 PKCE 模式需要启用配套开关并登记回调；Gmail 的敏感或受限 scope 可能需要 Google 审核；Outlook 的租户策略会影响用户是否可以自行同意。应分别测试已有注册、首次注册和权限升级三条路径。[Slack PKCE](https://docs.slack.dev/authentication/using-pkce/) · [Gmail 授权范围](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Microsoft 用户同意策略](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/configure-user-consent)
