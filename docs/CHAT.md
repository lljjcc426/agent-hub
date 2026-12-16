# Roppo 站内对话

打开 `/` 或 `/chat` 进入工作区。首次创建本地账号，之后可使用记住登录。账号、模型和对话都保存在自己的宿主中。

模型、连接器、设备、用量和账号设置在当前工作区内打开。旧管理页面与经典聊天页已下线，访问旧网址直接返回 404。导航回归脚本位于 `tests/browser/chat-navigation.py`。

## 旧版 Router 工作流参考

以下说明保留旧版行为用于维护宿主。旧的团队和管理界面已停用。

1. 在「模型连接」配置可用后端。沿用现有 API、支持的订阅授权或 Codex CLI 能力，浏览器不接触模型密钥。
2. 在「Agent 团队」将 Router 设置为托管模式（`execution.router.mode: "host"`），选择模型及参数。Worker 继续分别配置。
3. 保留一个启用的本地来源和获准操作员。订阅后端使用与订阅所有者一致的来源和身份。
4. 进入「对话」直接向 Router 提交任务。默认一个 Worker 完整负责，Router 自主判断是否需要协作。

无法发送时，页面提供相应配置入口。配置可用只代表能提交请求；后端拒绝、余额或 CLI 登录失效会显示真实失败状态，不会伪造答案。assessment 和客户端 Router 模式不能同时充当此入口的托管执行器。

## 会话行为

- 每个本地账号只有一个固定的内置 Chat 空间；刷新、重新登录和宿主重启都回到它。升级时接续最近使用的未归档会话，其他旧会话保留在存储中，不合并上下文。历史按 100 条分页加载，完整回复不截断。
- Router 输入草稿跨视图和设置导航保留。请求重试使用同一客户端消息标识，避免重发任务。
- 会话固定创建时的 Router 后端、模型和调用选项。修改 Router 选择在下一次上下文重置后生效；修改原后端定义会提示在设置中清空内置 Chat 上下文，避免原线程悄悄换服务。后端显示名称可修改。
- 用户只向当前 Router 发消息。「设置 → 聊天」可切换群聊或Agents 列表。群聊按时间展示 Router 派工、Worker 回复及 Router 的答复；Agents 列表可选择 Router，或只读查看各 Worker 与 Router 的协作记录。列表名字下显示最近一条对话消息；翻页不影响预览，无消息时显示“暂无消息”。Worker 输入框显示“请与 Router 对话”。切换视图不创建线程，不改变执行分工。
- 点击 Agents 列表中的一行可切换对话，在「Agent 团队」中可管理对应的 Agent。桌面端可拖动功能栏、Agents 列表和并排会话面板的分界线调整宽度，刷新后沿用当前浏览器保存的设置。Router 始终保留一个，可修改名称、模型连接、指令和参数；已有会话的模型绑定规则仍按上文执行。
- 当前 Agent 列表以已配置的 Worker 为准。删除后刷新或重启不会从历史任务、发言者记录中重新加入联系人；协作消息和任务历史保留。Worker 可以全部删除，空团队仍可与 Router 对话，委派前需添加 Worker。
- 个人 Chat 所有者可管理和删除与其他入口共享的 Worker，修改作用于该 Worker 的所有使用范围。外部入口的范围管理员仍需复制共享 Worker 后再修改。删除有未完成任务的 Worker 必须先完成或明确取消这些任务；已删除身份不可复用。
- 发言身份与接收对象由真实的 Worker 指派/补充消息和已交付结果生成，记录任务与触发来源；不把工具状态或模型私有推理伪装成发言。升级前未记录聊天归属的旧 Worker 投递不反推为当前会话消息；新增协作记录会持久化并在重启后恢复。
- Router 回复按模型实际返回的文本增量更新同一条消息。停止或断流后保留已收到的内容，并标记未完成；最终校验通过后才标记完成。不会展示模型私有推理，也没有模拟打字。
- 每轮请求下展示真实工具调用：执行者、操作、耗时和成功/失败/中断状态；展开可查看工具名称。保留失败和重试记录，不复制原始参数、工具结果或密钥。调用记录随会话持久化，当前页面最多读取最近 200 条执行记录。
- 停止运行会中止该轮 Router、停止该轮拥有的 Worker，并阻止迟到结果再次启动它。已经提交的合并需先在任务页核对，不能假装撤回。
- Worker 阻塞后的明确用户追问沿用既有 follow-up 流程；不会扩大原任务授权范围。自动回调不能冒充新的用户授权。
- 用户界面不再提供会话列表、新建、搜索、重命名及归档操作；原有 API 保留供兼容和归属验证。

前端基于 assistant-ui 的 external-store runtime，与宿主 HTTP API 和 SSE 状态通知相连。Codex 原生文本事件以及 OpenAI Responses、Chat Completions、Anthropic Messages 的流式协议均已接入。宿主将公开回复文本以约 75ms 间隔合并到持久化快照，SSE 通知版本变化，前端读取最新状态；后端若只返回完整 JSON，则完成后一次显示。模型每次返回的增量不保证恰好一个 token。

右侧 Router 环形脉冲、Worker 节点和连接线流光由真实运行状态驱动。闲置、完成、取消或浏览器断线时停止相应动效；恢复连接后重新读取宿主状态，不重放任务。支持减少动效偏好。刷新或宿主重启不会把中断输出伪装为完成。

## 清空内置 Chat

「设置 → 聊天 → 清空所有记忆和上下文」需再次确认，仅处理当前账号内置 Chat 的当前及旧会话、关联记忆、Router/Worker 上下文和依赖它们的任务历史。飞书等外部入口的独立记忆与对话不删除，在对应插件内管理。连接、项目配置、学习策略保留。

清空先写入已有格式的内容无关撤销日志，再封存旧上下文；运行中的相关任务停止后，调用后端原生历史清理并核验本地文件/数据库。页面区分“已停止使用，正在清理”和“已清空”，后端不支持删除或失败时保留处理中状态及原因。已提交合并的相关任务需先核对结果。旧回复、旧浏览器窗口及恢复旧数据库快照不能重新使用已删除上下文。新 Chat 沿用原入口绑定，不创建新的权限范围。

## 开发和验证

```sh
npm ci
npm run build:workspace
npm run check
./start.sh
```

页面源码位于 `web/workspace-ui/`，构建产物位于忽略提交的 `dist/workspace-ui/`，由现有宿主提供。核心集成是 `src/chat.ts`、`src/server.ts`、`src/runtime.ts`；回归在 `tests/chat.spec.ts`。

隔离验收宿主：`npx tsx tests/acceptance/chat-acceptance.ts fixture` 使用明确的模型 fixture；`npx tsx tests/acceptance/chat-acceptance.ts native` 使用本机真实 Codex 登录，可能消耗订阅额度。两者使用 `.local/` 中独立状态和专用测试账号，不覆盖用户实例。测试登录信息只保存在各自 `browser.json` 中，不提交仓库。

当前单空间回归包括 `tests/chat.spec.ts`、`tests/model-stream.spec.ts` 与 `tests/browser/chat-space.py`。使用 `CHAT_BROWSER_DIR=/tmp/roppo-chat-review npx tsx tests/fixtures/chat-space-browser.ts` 启动隔离宿主，再用相同环境变量运行浏览器脚本。它使用真实 HTTP、SQLite 和执行工具流，以及明确的确定性模型 fixture，不代表真实模型修复验收。真实 Codex 流式验收脚本为 `tests/browser/chat-native-stream.py`，需另外配置并有意执行。开源依赖见 [许可记录](THIRD_PARTY_CHAT.md)。

Agent 管理浏览器回归：先启动独立 `tests/acceptance/chat-acceptance.ts fixture`，再运行 `python tests/browser/agent-management.py <fixture目录> <证据目录>`。脚本会修改和删除测试 Worker，仅用于专用测试实例。

兼容性：空 Worker 团队持久化为 `execution.workers: []` 和 `concurrency: 0`。早期版本要求至少一个 Worker；如需回退到这类版本，须先在当前版本添加一个新 Worker。不要通过恢复旧数据库撤销删除，否则会混淆任务历史与外部执行结果。
