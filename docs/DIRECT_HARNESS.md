# Roppo 普通模式

打开网页 Chat，直接写下任务，或从左侧的 **新线程** 开始一段普通会话。主 Agent 可以自己读代码、改文件、运行命令、核对结果并交付文件。需要分工时，主 Agent 可在普通聊天中直接派出临时助手。侧栏的 **个人助理** 打开持续运行的团队会话，**定时任务** 可查看和管理当前会话的计划。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/direct-harness-dark.png">
  <img src="images/direct-harness-light.png" alt="普通模式的工作区和消息气泡">
</picture>

[查看手机端示例](images/direct-harness-mobile.png)

## 按任务决定是否派助手

在配置中设置 `execution.direct.assistantScheduling` 为 `adaptive`，即可为已勾选「本条消息允许调用子 Agent」的普通会话启用这项策略。省略该配置时使用原有的 `manual` 策略。未授权子 Agent 的消息继续由主 Agent 独立完成。计划模式也沿用原有的只读工具范围。

主 Agent 在回答用户的同一轮判断是否派工。已有证据足够或只需核对单一来源时，它可以直接完成任务。需要独立取证时，它可以一次派出多个助手，逐项决定探索项目还是只读指定文件快照。授权、核对顺序和任务依赖由主 Agent 根据用户要求决定。宿主按每次 `direct_delegate` 提交的一组任务收集回执。

一组普通报告到齐后一起返回。助手在提交最终报告时可以标记阻塞、冲突或依赖变化，执行失败也会触发提前返回。主 Agent 等待助手时，即便这个信号来自先前派出的后台批次，宿主也会把已完成的报告和待办 ID 交给它。当前批次的回执按派工顺序排列，其他批次提前送达的报告附上 `fromBackground: true`。主 Agent 正在生成回答时，会在下一次等待工作结果时收到报告。宿主收齐仍待交付的结果后发布最后回复。

助手可以给关键事实附上已授权文件的路径和短引文。宿主在派工时捕获的原始文件中逐字核对，并给匹配项补上版本摘要。建议或授权、出席或转述、相对日期的含义仍需主 Agent 根据原文判断。普通文字报告也能交付。对于已授权的短文件，宿主可在助手首次输入中附上原文，较长的文件通过 `direct_read` 或 `direct_search` 按需读取。

## 在终端使用

先运行 `roppo login` 连接实例。在已配置的本地项目下可以运行以下命令。

```sh
roppo --mode direct --cwd .
roppo --mode direct --cwd . -p '修复当前测试，运行它，给我修改的文件'
roppo --mode direct --cwd . --subagents -p '让一个助手审阅当前未提交的修改，你自己跑测试'
```

`roppo --mode direct` 打开个人普通会话。省略 `--cwd` 并使用 `--mode direct -p`，可以从终端追问网页个人普通会话里的工作。`-c` 按当前项目续接，`-r` 可指定已有会话。交互终端中可用 `/subagent 任务` 给这一条消息授权。

- `/tasks` 查看本轮助手的任务、状态和报告。`/stop 助手ID` 停止单个助手，`/stop` 停止本轮主任务和仍在运行的助手。
- `/approvals` 查看待批准操作和范围。`/approve 操作ID` 或 `/decline 操作ID` 处理普通模式的批准请求。
- `/diff` 查看本轮已保存的改动和完整差异链接。`--json` 的输出包括运行状态、文件下载地址，以及本轮助手和待批准操作。

## 工作区、模型和工具

普通模式需要启用一个允许当前身份访问的本地来源，并配置可用的原生 Codex 或支持工具调用的模型 API。支持的 API 格式包括 OpenAI Chat Completions、OpenAI Responses 和 Anthropic Messages。普通模式可在团队 Router 关闭、Worker 列表为空时运行。

两类连接都由 `@roppo/harness` 执行本轮获准的宿主工具。原生 Codex 连接沿用 Codex 登录、流式输出和原会话，模型发出的宿主工具请求须经内核校验和执行，回执再交回 Codex。原生连接的调用配置回执包含 `sent.harness`、`sent.harnessRunId` 和内核事件 `harnessAudit`。API 连接把内核事件保存在对应模型轮次的 `harnessAudit`。

一段聊天的 `sessionId` 就是会话 ID。每次发送产生一个独立的 `runId`，重投同一个 `clientMessageId` 会读回原运行。主 Agent 的工具往返、助手和主 Agent 的后续汇总共用这个 `runId`。每个助手有自己的 `taskId`。聊天运行记录的 `harnessTurns` 给出各次模型调用所属的任务和执行模式，`model-api` 使用内核模型循环，`native-codex` 沿用原生登录和线程。使用模型 API 无需安装 Codex CLI。

每段会话固定使用一个工作区。原地工作、独立 Git worktree、准备目录和只读来源沿用所选来源的配置。Git worktree 从配置的项目建立，后续消息继续使用同一份 checkout。网页输入框的模型按钮可为普通会话选择连接和模型。已开始的会话选择新模型会创建一段新会话，原对话可从历史打开。

`execution.direct` 是可选的实例配置。省略时使用 `execution.backend`，并遵循该连接的模型和调用限额。下例使用已配置的 `coding-api` 连接和 `docs` MCP 连接。

```json
{
  "execution": {
    "direct": {
      "backend": "coding-api",
      "toolConnections": ["docs"]
    }
  }
}
```

主 Agent 可以用 glob（如 `src/**/*.ts`）筛选项目文件，按行或字节读取 UTF-8 文本，并在大文件中按字面量搜索、分页取回命中行。一个文件的多处替换可以合并为一次编辑，每处都要唯一匹配同一原始版本，审批后再次检查。以上文件工具也供获得本地工作区授权的 personal agent Worker 使用。命令和写入沿用宿主的沙箱和 Chat 审批设置。长命令可以通过 `yieldMs` 提早返回作业 ID，再用 `job_control` 读取、等待或停止。工作台从该会话的真实作业读取命令、退出状态和输出。附件按会话授权读取，可下载的交付物保留交付当时的文件版本。已开启的 stdio 和 HTTP MCP 连接可通过显式配置提供给主 Agent。启用浏览器和网络后，主 Agent 可操作本次任务拥有的浏览器标签页。网页的规划模式提供只读项目工具。

需要拿到测试结果时，主 Agent 可以用 `job_control` 等待退出并读回退出码。用户只想先拿作业号时，`workspace_shell({command, background:true})` 显式让命令在本条消息回复后继续运行。同一聊天的后续消息可通过作业号读取或停止它。命令仍受原工作区、权限、宿主退出和已配置的后台超时约束。

### 普通会话使用连接器

在 `toolConnections` 中配置服务，在 `execution.direct.toolConnections` 中列出允许普通模式使用的连接 ID。主 Agent 可按名称查找动作，按需读取完整参数说明。需要多次调用时，可以在 `code_mode` 中筛选或统计结果，只把需要的值送回模型。长结果附原件引用，可用工具提示中的读取入口分页查看。

要让助手核对外部资料，先把动作列入连接的 `readOnlyTools`，再在本次派工的 `connectorReads` 中给出连接名、工具名和固定参数。助手用下标读取对应请求。多个助手同时读取相同的已授权资料时可以共享一次上游调用，各自的回执独立记录。写入按 Chat 当前审批模式执行。服务端已收到写入但客户端未拿到确认时，回执会标为待核对。架构与迁移细节见[连接器运行说明](CONNECTOR_RUNTIME.md)。

## 临时助手

主 Agent 可以一次派出最多四个助手，实际并发受 `work.maxAgents` 限制。每项任务单独选择角色模板和工作区范围。模板提供专业指令，助手使用独立模型上下文。仅需审阅指定材料时，主 Agent 可以发送文件快照，其中包含派工时尚未提交的修改；需要追踪实现或查找相关文件时，助手可在父会话的工作区自行列出、读取和搜索文件。

主 Agent 可以等待助手，也可以将其放在后台，继续手头的工作。助手返回报告或带原文件版本的修改建议。主 Agent 应核对建议再应用，期间发生修改会产生版本冲突。网页可展开助手任务，查看报告或停止正在执行的助手。

同一批任务可给前置助手设置 `key`，并在后续助手的 `after` 中引用它。SDK 调度依赖顺序。上下游均获准读取同一文件时，下游可以核对未落盘的上游文件提案。前置助手失败会阻止其依赖项运行。主 Agent 能读到各自的结果，普通聊天仍可如实答复本次已取得的证据。

长报告的预览会给出正文长度 `reportCharacters` 和续读位置 `nextReportOffset`。在本轮已完成的助手任务上，调用 `job_control` 并传入 `{"action":"report","id":"<助手任务 ID>","offset":-64,"limit":64}` 即可读取最后 64 个 Unicode 码点。正偏移从开头计数，每页最多 2,048 个码点。要查看连同修改建议在内的完整 JSON，可使用预览附带的 `readResult`。

## 中断与恢复

同一会话的用户消息依次执行。重复提交同一个请求时，宿主返回原来的运行记录。宿主重启时，如果上一次尝试只做过读取，且工作区、模型会话、授权和工具配置仍匹配，宿主会先核对已记录的模型轮次。若已有可核实的最终答复，就直接交付原文；可以确认尚未完成时，最多在同一会话补做一次推理。发起过命令、编辑、交付等可能改变状态的工具，或重试再次中断时，该轮保留为待核对。升级前缺少检查点的运行也保留为待核对。同一会话里，中断前就排好队的后续请求一起暂停，以免沿用尚未核实的结果。可以从工作台查看已保存的命令回执，再明确发一条新请求继续。创建第一段普通会话会将状态库格式升至 26。用宿主已有备份命令保留升级前状态，备份检查会拒绝覆盖已经推进的普通会话、授权和执行回执。

## 设计参考

普通模式为主 Agent 和临时助手分别提供指令。主 Agent 在工作区核对上下文，按本轮可用的工具完成修改和验证。临时助手收到子任务，在主 Agent 指定的工作区或文件快照内工作，向主 Agent 返回报告或修改建议。团队 Router 的身份、常驻任务汇报和工具指令只属于个人助理模式。设计时参考了 OpenCode 的编码提示词、项目规则和子任务权限。[OpenCode 编码提示词（v1.2.0）](https://github.com/anomalyco/opencode/blob/v1.2.0/packages/opencode/src/session/prompt/anthropic.txt) · [Agent 配置](https://opencode.ai/docs/agents/) · [项目规则](https://opencode.ai/docs/instructions/)

文件写入使用局部文本替换。主 Agent 返回目标文本、替换内容和读取时的 SHA-256，宿主在批准后重新核对版本。局部替换也可见于 Aider 的编辑协议。[Aider 编辑格式](https://aider.chat/docs/more/edit-formats.html)

## 2026-12-01 本机验证

使用同一原生 Codex 模型 `gpt-6.2-astra`，在同一个只读项目里分别新建团队会话和普通会话。两者收到相同的请求，读取 `benchmark.txt` 后只回复发布标记。两次都回传了文件里的实际值。耗时从发送到该轮结束，token 数取自 Roppo 用量记录，包含模型报告的缓存输入。

| 项目会话 | 完成时间 | 总 token | 观察到的工具调用 |
| --- | ---: | ---: | --- |
| 普通模式 | 15.3 秒 | 13,555 | `direct_read` |
| 团队模式 | 20.9 秒 | 46,485 | `worker_manage`、`router_read` |

另一次个人会话测试中，普通模式读回相同标记，团队回复要求用户粘贴该行。各组合仅运行一次。这些数字适用于本机和这两次具体请求，跨模型、复杂任务和 OpenCode 的性能比较还需要独立重复实验。

另用原生 Codex 修复了一个错误的倍增函数，实际执行 `node check.mjs` 得到 `twice verified`，再交付修正后的源码。网页和 CLI 续接同一段个人对话，临时助手的读取及回传出现在对应运行记录里。专项测试见 [direct-harness.spec.ts](../tests/direct-harness.spec.ts)。


### 文件定位、提案与交互命令

主 Agent 和临时助手都可以按行和内容版本读取，内容搜索支持 RE2 正则和最多三行上下文。助手可按一个路径、路径列表或整个授权快照搜索。委派固定快照时把现有文件填入 `files`，新文件名填入 `createFiles` 并启用 `proposeEdits`。编辑助手的输入可直接附带已授权短文件的原文（单项最多 256 字节，每位助手累计最多 512 字节，按正文 JSON 计量）。较大文件仍可按行读取。助手用 `file_patch` 在私有快照中编辑，主 Agent 用 `read_artifact` 按 ID 审阅、`apply_artifact` 落盘。审阅支持批量 ID 及 `view: "hunks"` 分页。主 Agent 用 `file_change` 在确定版本上移动、重命名、删除文件，当前审批和工作区权限仍生效。

`workspace_shell` 启动时设置 `inputMode: "terminal"` 可获得真实 PTY，设置 `"pipe"` 可向标准输入写入内容。`job_control` 的 `action: "input"` 接受当前作业 ID、`text` 和可选 `eof`。命令由已配置的 OS 沙箱执行，输入会经过 Direct 操作授权。

普通聊天和子 Agent 使用 Harness 的同一套分页读取、搜索、命令启动和终端会话实现。右栏终端连接当前聊天的终端池。助手的终端和 Shell 使用任务自己的执行目录。探索任务可用 `commands: true` 在对应范围的只读副本运行离线命令。修改、构建和测试任务用 `workspaceTask: "execute"` 获得独立可写副本。助手退出时关闭其终端和命令。支持这项授权的环境为 macOS Seatbelt（含 macOS Codex 配置）及 Linux Bubblewrap。

### 子 Agent 的工作区授权

网页和终端的普通聊天采用同一规则。主 Agent 在 `direct_delegate` 的每项任务中选择工作区，范围受父会话现有权限约束。

- 调查项目时省略 `files`，可用 `startingPaths: ["src/api.ts"]` 提供查找起点。即使起点不存在，助手仍可在父会话当前工作区自行查找。
- 只审指定材料时传 `files: ["src/api.ts"]`，助手只能读取这些文件的快照。`files: []` 表示不提供现有文件。`startingPaths` 和 `files` 互斥。
- 仅分派连接器读取时默认只提供指定的连接器调用。上个版本已排队的消息若保存了文件授权，会继续按已保存的范围执行。

对修改、构建、测试任务使用 `workspaceTask: "execute"`。执行助手使用独立的可写工作区和任务终端。项目副本从父会话当前目录生成，包含未提交的文件、可用的本地依赖和未跟踪文件。Git 项目复制当前提交和暂存区，使用独立的浅仓库。若仓库内包含宿主保护的凭据路径，复制时排除该路径并省略 Git 对象库。文件授权任务只用指定快照初始化。外部符号链接、父终端、宿主凭据不进入副本。命令和终端继续使用原审批和断网策略。

助手完成后关闭其终端和命令。文件补丁以提案交回，主 Agent 可审阅并应用。Shell 和终端生成的文件保存在该任务的私有目录。主 Agent 用 `job_control({action:"workspace",id})` 查看列表，指定 `path` 分页读取文本，用 `direct_deliver({taskId,path})` 交付文件。清理相应任务历史时一并回收该副本。
