# Roppo 普通模式

打开网页 Chat，直接写下任务，或从左侧的 **新线程** 开始一段普通会话。主 Agent 可以自己读代码、改文件、运行命令、核对结果并交付文件。需要分工时，主 Agent 可在普通聊天中直接派出临时助手。侧栏的 **个人助理** 打开持续运行的团队会话，**定时任务** 可查看和管理当前会话的计划。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/direct-harness-dark.png">
  <img src="images/direct-harness-light.png" alt="普通模式的工作区和消息气泡">
</picture>

[查看手机端示例](images/direct-harness-mobile.png)

## 按任务决定是否派助手

普通 Chat 默认允许主 Agent 自行判断是否委派。将 `execution.direct.assistantScheduling` 设为 `adaptive` 可增加按任务调整分工的提示。主 Agent 也可以独立完成整个请求。工具授权、执行资源和计划模式的只读限制仍然生效。

主 Agent 在回答用户的同一轮判断是否派工。已有证据足够或只需核对单一来源时，它可以直接完成任务。需要独立取证时，它可以一次派出多个助手，逐项决定探索项目还是只读指定文件快照。授权、核对顺序和任务依赖由主 Agent 根据用户要求决定。宿主按每次 `direct_delegate` 提交的一组任务收集回执。

一组普通报告到齐后一起返回。助手在提交最终报告时可以标记阻塞、冲突或依赖变化，执行失败也会触发提前返回。主 Agent 等待助手时，即便这个信号来自先前派出的后台批次，宿主也会把已完成的报告和待办 ID 交给它。当前批次的回执按派工顺序排列，其他批次提前送达的报告附上 `fromBackground: true`。主 Agent 正在生成回答时，会在下一次等待工作结果时收到报告。宿主收齐仍待交付的结果后发布最后回复。

助手可以给关键事实附上已授权文件的路径和短引文。宿主在派工时捕获的原始文件中逐字核对，并给匹配项补上版本摘要。建议或授权、出席或转述、相对日期的含义仍需主 Agent 根据原文判断。普通文字报告也能交付。对于已授权的短文件，宿主可在助手首次输入中附上原文，较长的文件通过 `direct_read` 或 `direct_search` 按需读取。

## 任务清单

普通 Chat 执行多步骤请求时，主 Agent 可用 `todo_write` 创建或更新一张清单。可以直接说「请用任务清单整理这篇论文，标明可并行的步骤，每完成一步更新进度」。默认清单随本条请求保存，刷新后可查看。未加载团队模板时，新请求从空清单开始。计划模式只调查和提出方案。

- 用 `items` 添加步骤，省略 `after` 的新步骤默认独立。多个步骤可以显式依赖同一个前置步骤，汇合时列出全部需要完成的步骤。用 `updates` 更新状态时省略 `after` 保留原有依赖，传 `[]` 清除依赖。旧清单的既有依赖保持不变。
- 用 `updates` 更新状态、标题或依赖，用 `remove` 删除。可附 `revision` 检查并发修改。`todo_read` 支持按 ID、就绪或阻塞状态以及上次读取的版本号查看。
- 「可并行」表示任务之间可以独立推进。清单不会派工或改变委派资格。主 Agent 可自己做、分出一部分或批量委派。实际调用 `direct_delegate` 时可为任务填写 `todoId`，也可不填。多个助手可关联同一项。点击清单上的助手可定位协作时间线。
- 子 Agent 可维护自己的局部清单。助手返回后，主 Agent 核查成果并自行更新总清单。中断保留进度，全部完成时卡片自动收起。

例如，先确定提纲，随后分别处理文献和图表，最后整合。

```json
{"items":[
  {"id":"outline","title":"确定提纲"},
  {"id":"refs","title":"核对文献","after":["outline"]},
  {"id":"figures","title":"整理图表","after":["outline"]},
  {"id":"merge","title":"整合与校对","after":["refs","figures"]}
]}
```

## 递归团队模板

在普通 Chat 的空白新会话中，点输入框「+」→「加载团队模板」，选择 [自动科研团队示例](../examples/teams/auto-research.yaml) 或自己的 YAML、JSON 文件。发送第一条消息前可更换或移除文件。发送成功后，该会话使用当时的模板快照。要换团队，请另开会话。首次请求的 `teamTemplate` 字段传文件原文，后续消息省略。计划模式保持原有只读范围。

- 单个文件最多 128,000 字节。顶层为 `id`、`name`、`root`。每个角色包含 `id`、`description`、`instructions`、非空 `todo` 和可选的 `children`。兄弟角色 ID 唯一。初始步骤只写 `id`、`title` 和可选的 `after`。依赖只引用本角色的步骤。模板仅支持数据，不能用 YAML 锚点、别名或自定义标签。
- 每层都可指定 `backendId`、`model`、`effort`、`skills`。模板的 `tools` 只提示可选工具。宿主的实际授权、文件范围、审批以及资源预算继续生效。只加载可信来源的模板，角色指令和模型选择会影响请求的处理方式。
- 主 Agent 只看到自己的初始清单和直属成员简介。待命角色收到任务后才会启动，初始化时由 Agent 自己用 `todo_write` 建立或调整清单。临时助手也会收到建单指引。续接已建清单时只提示进度，清空过的清单不会重新填入初始步骤。
- `assistant_message({id:"researcher",message:"核查来源",parentTodoId:"sources"})` 首次唤醒该父实例下的固定调研员，之后按角色名继续找同一个实例。用返回的实例 ID 可以指定具体助手。已有同级消息通道仍用 `scope:"peer"`。
- `direct_delegate({tasks:[{template:"researcher",task:"核查另一组来源",files:[],parentTodoId:"sources"}]})` 可以另建实例。默认情况下，省略 `template` 可临时委派。清单关联是可选的，委派也兼容原有 `todoId`。未建清单、步骤受阻或关联找不到均不阻止交接。父层自行核查和更新状态。
- 会话和稳定实例共同标识一份清单。每次激活在本轮留存快照，历史消息保留当时进度。主聊天只展示主清单，协作时间线里的成员详情展示对应的局部清单。有关联的步骤可点击查看下级。

需要将阶段交接与验收作为交付条件时，在相应的父角色下声明 `stages`。参见[阶段验收与报告交接](TEAM_STAGES.md)和[研究构思与计划团队](../examples/teams/research-ideation-planning-team.yaml)。未启用的团队沿用原有调度方式。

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

只需要一个示例文件时，`direct_list` 可以用 `{"glob":"*.docx","firstMatch":true}` 取到首个匹配。普通分页达到 `limit` 就返回。在大目录中，即使只找到部分匹配，工具也会返回当前页、已扫描目录数和最近扫描的位置。带有 `nextCursor` 时可将它作为 `cursor` 配合同一目录和筛选条件续查。部分页中的空列表仅表示这一段扫描没有找到匹配。

普通模式需要启用一个允许当前身份访问的本地来源，并配置可用的原生 Codex 或支持工具调用的模型 API。支持的 API 格式包括 OpenAI Chat Completions、OpenAI Responses 和 Anthropic Messages。普通模式可在团队 Router 关闭、Worker 列表为空时运行。

两类连接都由 `@roppo/harness` 执行本轮获准的宿主工具。原生 Codex 连接沿用 Codex 登录、流式输出和原会话，模型发出的宿主工具请求须经内核校验和执行，回执再交回 Codex。原生连接的调用配置回执包含 `sent.harness`、`sent.harnessRunId` 和内核事件 `harnessAudit`。API 连接把内核事件保存在对应模型轮次的 `harnessAudit`。

一段聊天的 `sessionId` 就是会话 ID。每次发送产生一个独立的 `runId`，重投同一个 `clientMessageId` 会读回原运行。主 Agent 的工具往返、助手和主 Agent 的后续汇总共用这个 `runId`。每个助手有自己的 `taskId`。聊天运行记录的 `harnessTurns` 给出各次模型调用所属的任务和执行模式，`model-api` 使用内核模型循环，`native-codex` 沿用原生登录和线程。使用模型 API 无需安装 Codex CLI。

普通模式的每个会话都有可读写的独立工作区。网页侧栏的「新线程」创建空白会话，首次使用文件工具、工作台文件或终端时才创建目录。「打开已有项目」和 CLI 的 `--cwd` 可以选择已注册的本地项目。Git 项目使用独立工作树，非 Git 项目使用独立目录。即使旧来源配置为 `read-only`，普通会话也可以在自己的副本中修改初始文件。旧会话保留原工作区绑定，无需重新注册项目。使用相对路径在会话内工作，原项目目录不会随副本自动更新。

后续消息、网页和 CLI 续用同一会话目录。聊天分叉固定分叉时的当前文件，子会话的后续写入只影响自己的工作区。网页输入框的模型按钮可为普通会话选择连接和模型。已开始的会话选择新模型会创建一段新会话，原对话可从历史打开。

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

主 Agent 可以用 glob（如 `src/**/*.ts`）筛选项目文件，按行或字节读取 UTF-8 文本，并在大文件中按字面量搜索、分页取回命中行。一个文件的多处替换可以合并为一次编辑，每处都要唯一匹配同一原始版本，审批后再次检查。以上文件工具也供获得本地工作区授权的 personal agent Worker 使用。文件写入和 Agent 发起的命令沿用 Chat 审批设置。启用命令工具和 `work.network` 后，普通模式可提供 Shell 和终端，请求提交时确定审批策略。长命令可以通过 `yieldMs` 提早返回作业 ID，再用 `job_control` 读取、等待或停止。工作台从该会话的真实作业读取命令、退出状态和输出。附件按会话授权读取，可下载的交付物保留交付当时的文件版本。已开启的 stdio 和 HTTP MCP 连接可通过显式配置提供给主 Agent。启用浏览器和网络后，主 Agent 可操作本次任务拥有的浏览器标签页。关闭命令执行后仍可编辑文件。网页的规划模式只提供调查工具。macOS 上「请求批准」的沙箱会限制创建 `.git`，在「无需审批」下可执行 `git init`。

本地文件型 Skill 随本轮选择或角色配置生效。用户级 Skill 可用于空白会话和项目，项目级 Skill 保留目录范围。宿主提供 `SKILL.md` 所在的资源目录。用 `direct_list` 和 `direct_read` 读取该目录内的参考资料。获得命令权限后，使用 `workspace_shell` 从工作区按绝对路径调用脚本，产物保存在工作区。Shell 使用临时主目录。优先使用项目环境，必要时为单条命令指定已有依赖目录或解释器。沙箱助手只额外取得自己所选 Skill 的读取权限。纯文本 Skill 不会授予文件访问权限。

用 `view_image` 查看工作区或所选 Skill 中的 PNG、JPEG、WebP、GIF，可传工作区相对路径或授权范围内的绝对路径。单个文件上限为 16 MiB，解码上限为 4800 万像素。超过本轮工具预算时会尝试缩小预览，GIF 使用静态预览。工具把图片交给支持视觉输入的模型，记录保存在工具过程里。需要在聊天中分享图片时使用 `chat_send_images`。用户上传的附件仍通过 `direct_attachment` 读取。

普通聊天的文件工具接受本机绝对路径。列表、搜索和读取使用当前宿主账户的文件权限。文本编辑、移动、删除仍校验文件版本并使用本轮审批策略。审批模式下，主 Agent 的 Shell 和终端也能读取本机文件，命令写入范围沿用原有工作区限制。受管工具继续保护 Roppo 的私有运行状态和已有凭据。主 Agent 可以派工时设置 `localFileAccess: true`，让助手读取项目之外的本机路径。助手将修改保存在自己的可写工作区。

Word、Excel 和 PowerPoint 工具可用 `filePath` 打开绝对路径或工作区相对路径，也可用 `attachmentId` 或 `deliveryId` 打开同一会话的文件。批量编辑保留源文件并交付已编辑副本。助手的副本留在其私有工作区。

需要拿到测试结果时，主 Agent 可以用 `job_control` 等待退出并读回退出码。用户只想先拿作业号时，`workspace_shell({command, background:true})` 显式让命令在本条消息回复后继续运行。同一聊天的后续消息可通过作业号读取或停止它。命令仍受原工作区、权限、宿主退出和已配置的后台超时约束。

### 读取上下文用量

悬停或点击输入框旁的用量圆环，可查看最近一次请求的输入量、窗口上限和本轮压缩状态。窗口上限优先取当前请求的用量回报，也可取该模型的连接配置或已启用的模型目录返回值。没有可靠上限时显示虚线圆环和已知用量，不计算百分比。历史记录只使用当次请求和当时配置中可核实的数值。切换模型时不沿用其他模型的读数。

异步压缩期间，圆环显示进行中的状态，展开后可查看进度和结果。按字节预算同步归档历史时只显示结果。过往对话块仍可通过 `backend_recall` 查阅。宿主字节预算、模型的上下文窗口和压缩触发条件各自独立。

### 普通会话使用连接器

在 `toolConnections` 中配置服务，在 `execution.direct.toolConnections` 中列出允许普通模式使用的连接 ID。主 Agent 可按名称查找动作，按需读取完整参数说明。需要多次调用时，可以在 `code_mode` 中筛选或统计结果，只把需要的值送回模型。长结果附原件引用，可用工具提示中的读取入口分页查看。

Direct 助手默认继承上级已获准转交的网页只读工具。仅限 `web-search` 连接中同时列入 `allowedTools`、`readOnlyTools` 和 `assistantReadTools` 的 `web_search` 与 `web_read`。助手自行决定是否调用。这个默认值不改变文件范围、命令联网权限、浏览器权限或其他连接器权限。计划模式和角色的工具限制仍然生效。

在 `direct_delegate` 的每个任务中，可以单独控制读取范围。

| 任务字段 | 效果 |
| --- | --- |
| 省略 `requires` 和 `connectorReads` | 继承可用网页工具。连接器不可用时仍可做本地工作。 |
| `"requires": ["web_read"]` | 只要求并转交网页读取。不可用时在创建任务前报错。 |
| `"connectorReads": []` | 不转交连接器读取权限。下级继续派工也无法恢复这些权限。 |
| `"connectorReads": [{ "connection": "web-search", "tool": "web_read", "arguments": { "sources": ["https://example.org/"] } }]` | 仅转交这个固定请求。助手按下标读取，不能更改参数。 |

纯网页核对可以只写 `{"tasks":[{"task":"核对原文并附上来源","files":[]}]}`。`files: []` 仅表示不提供工作区文件。显式 `connectorReads` 取代默认列表。如果同时填写 `requires`，列表必须满足所有必需项。其他连接器仍需明确指定读取动作。用 `arguments: "assistant"` 可允许助手自行构造参数，前提是连接器已将该动作授权给助手。

多个助手同时读取相同的已授权资料时可以共享一次上游调用，各自的回执独立记录。写入按 Chat 当前审批模式执行。服务端已收到写入但客户端未拿到确认时，回执会标为待核对。架构与迁移细节见[连接器运行说明](CONNECTOR_RUNTIME.md)。

### SSH 远程命令

在运行 Roppo 的机器上登录，打开 **设置 → 设备连接**。普通对话和研究团队使用同一套设备授权。

1. 先用运行 Roppo 的系统账号在 OpenSSH 中核对并信任目标主机的指纹。测试和正式连接都会严格检查主机密钥。
2. 选择「添加设备」，填写名称、用途、标签、SSH 主机地址或别名，以及远端 POSIX 绝对目录。用户名和端口留空时沿用 SSH 配置。标签可用中英文逗号分隔。
3. 选择认证方式，点击「测试连接」。测试仅登录并在配置目录执行 `pwd`，不会保存草稿。新设备默认关闭 AI 使用权限。打开「允许 AI 使用」后，可选「仅允许 AI 检查连接」来限制该设备的连接器。执行远程命令沿用当前对话的审批模式。目录只决定命令的起始位置。
4. 保存后发起下一轮对话，例如「在带有 GPU 标签的实验机上检查可用显存」。主助手可以用 `connector_tool_search` 按名称、用途或标签查找授权设备。标签供选择设备时参考，权限由服务端按账号和设备配置检查。多台设备匹配时，请指定名称。

个人设备支持以下认证方式。

- **SSH 密钥或代理**是默认选项。沿用宿主的 OpenSSH 配置和 SSH 代理，包括已经配置的 [1Password SSH Agent](https://www.1password.dev/ssh/agent)。
- **密码 · 本机钥匙串**仅适用于运行 Roppo 的 Mac。保存后，密码由 [macOS 钥匙串](https://developer.apple.com/documentation/security/keychain-items) 加密保管，服务名为 `Roppo.SSH`。设备记录只保留查找凭据所需的标识。更换密码、换用其他认证方式或移除设备时，Roppo 会删除旧条目。若清理失败，设置页会提示手动核对。
- **1Password** 保存形如 `op://Private/Server/password` 的字段引用。先在宿主安装 [1Password CLI 并开启桌面应用集成](https://www.1password.dev/cli/app-integration)，可执行文件应位于 `/opt/homebrew/bin/op`、`/usr/local/bin/op` 或 `/usr/bin/op`。每次连接都用 [op read](https://www.1password.dev/cli/reference/commands/read) 获取字段值。保险库锁定时可能需要本人授权。移除设备会清除引用，保险库条目会保留。

编辑时留空可沿用原凭据，变更主机或别名、用户名或端口后须重新填写。别名本身的解析取决于宿主的 SSH 配置，更改该配置后请重新核对目标。密码模式支持 macOS 或 Linux 上的直接 OpenSSH 密码登录，密码限单行、最长 768 字节。它会关闭代理跳转和键盘交互式认证。需要跳板机时请使用密钥或代理。连接器仅在宿主上处理密码，设备列表和 AI 工具均不返回密码或 1Password 引用。

设备保存在当前账号下。编辑、关闭或移除设备后，原有连接授权失效，远端已经启动的进程可能继续运行。关闭任务联网会同时停用测试和设备工具。该开关仅控制 Roppo 的设备连接器，宿主 Shell 和远端账号各自仍需合理的系统权限。

部署方也可通过启动配置的 `sshTargets` 提供设备。设置页允许修改其显示名称、用途、标签和 AI 使用范围。此类设备的地址、SSH 配置文件及工作区能力由部署方管理。下面的片段使用未启用独立登录时的 `local-operator`。启用登录的宿主填对应的会话所有者 ID。`work.network` 需要已启用。

```json
{
  "sshTargets": {
    "devbox": {
      "owner": "local-operator",
      "label": "开发机",
      "purpose": "构建服务，运行集成测试",
      "tags": ["Linux", "构建"],
      "hostAlias": "devbox",
      "username": "alex",
      "port": 2222,
      "directory": "/home/alex/project"
    }
  },
  "work": { "network": true }
}
```

连接在工具目录中显示为 `app:ssh:devbox`。也可以直接在普通 Chat 说「检查 devbox，然后在开发机运行项目测试」。`ssh_check` 验证连接和配置目录。`ssh_exec` 在远程 POSIX Shell 运行命令，返回退出码以及 stdout 和 stderr 的末尾。默认每个输出流保留 1 KiB，指定 `outputMode: "full"` 时各保留 8 KiB，较长的结果由 Harness 留存供 `resource_read` 分页。它沿用 Chat 审批模式。相同请求 ID 的写入由原有连接器回执去重。SSH 断开或超时后如未收到退出确认，先核对远端状态再决定是否重试。

启动配置提供的设备沿用系统用户的 OpenSSH 配置、密钥或 `ssh-agent`。可选的 `configFile` 接受宿主受信 OpenSSH 配置的绝对路径。`directory` 是命令起始目录，实际文件与进程权限由远端账户和隔离策略决定。模型使用目录中已授予的连接 ID，连接配置、密钥和 SSH 选项由宿主提供。

主 Agent 可以把固定的 `ssh_check` 放进 `connectorReads` 交给助手核对。`ssh_exec` 由主 Agent 执行。相关命令可合成一个脚本或走现有 Code Mode，避免分别拉起模型去读取每段输出。默认等待 60 秒，每次最多 120 秒。取消结束本地 SSH 客户端，远端状态在收到确认前视为待核对。

### 使用 SSH 工作区

在上面的 SSH 目标中加入 `"workspace": {}`，即可启用只读工作区。首次使用工作区工具时，Roppo 经已验证的 SSH 连接上传独立执行器和固定版本的 Node.js 24.23.0 LTS。远端只需要可用的 POSIX Shell 和标准系统工具，无需预装 Node、npm，也不需要访问互联网或使用 sudo。

macOS 和使用 glibc 的 Linux 目标可选 x64 或 arm64。Roppo 按远端平台选择随发行版提供的归档，校验 SHA-256 和启动协议后发布到 `~/.local/share/roppo-harness/managed/.release-<归档摘要>`。复连时同一版本直接复用。可用 `workspace.installRoot` 指定由 SSH 用户持有的私有目录，目录权限为 700。

```json
{
  "workspace": {
    "write": true,
    "shell": true
  }
}
```

重启宿主后，普通 Chat 可以继续说「在 SSH 工作区 devbox 中搜索测试、编辑文件并跑测试」。`ssh:devbox` 连接通过 SSH 的 stdio 启动远端 Harness，列目录、搜索、读取和版本校验后的编辑均在选定项目执行。默认仅提供读取能力。`write` 启用文件编辑，`shell` 启用 `workspace_run`，同样沿用本地审批。远端命令使用 SSH 账户的权限，建议给项目分配专用账户或隔离环境。普通 Chat 的本地文件和终端仍属于本机工作区。

主 Agent 可为子 Agent 显式授予该项目的远程列表、搜索和读取能力。同一轮的主 Agent 和助手复用已打开的连接。远程文件改动和命令沿用主 Agent 的审批规则。远端执行器按需启动，通过 SSH 和 [MCP stdio](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#stdio) 交换请求和回执。

升级 Roppo 后，首次使用时按新摘要安装，已有运行继续使用各自的版本。在支持随包安装的版本之间回滚时，可以复用用户目录中的旧版本。以前用 `install-ssh --archive` 部署且显式填写了 `workspace.release` 的目标会继续使用该版本。移除该字段即可改用随包安装。如果回退到仍要求手动安装的宿主版本，恢复原有的 `workspace.release`，或移除 `workspace` 以保留 SSH 命令连接。

Docker 镜像和 macOS 桌面包在构建时加入归档。直接从源码运行 Roppo 时，在宿主构建一次 `npm run build:ssh-workspace`。本地预存了已校验的 Node.js 官方归档时可传 `-- --cache /path/to/cache` 离线构建。

## 子 Agent

主 Agent 和获准委派的子 Agent 每次最多派出四个助手。默认允许主 Agent 以下三层。每层沿用直接父级的文件、工具和连接器权限上限。计划模式可以逐层委派文件读取、检索和分析。需要执行命令的开发任务通过独立工作树继承直接父级的暂存和未暂存版本，产物经过验证后逐级集成。单 Agent 任务可以直接完成。

在设置的「Worker 模板」中打开一个配方，选择「自定义子 Agent 角色」，填写模型后端、模型、推理强度、工具范围和 Skills，预览后安装。模型和推理强度默认沿用直接父级。指定的 Skill 在对应角色启动时加载。委派工具使用安装版本的 `id@version`。宿主可以通过 `execution.direct.assistantMaxDepth`、`execution.direct.assistantMaxTasks` 设置深度和单轮总激活次数，默认值分别为 3 和 64，另受 `work.maxDepth` 和 `work.maxAgents` 限制。

新助手默认只收到任务与获准材料。需要父对话历史时，在该任务上显式传入 `fork: true`。fork 沿用父模型、角色和权限范围，分叉后的助手拥有独立模型线程。已经 fork 的助手可以派出普通子任务，继续 fork 会被拒绝。派工、fork 和恢复的语义参考 [Claude Code 子代理文档](https://code.claude.com/docs/zh-CN/sub-agents)。

助手结束后保留对话、结果与产物。主 Agent 可用 `assistant_message({id,message})` 继续原助手，用 `assistant_message({list:true,offset:0})` 分页查看自己的助手。运行中的助手可在支持实时输入的后端接收追问。网页中可展开助手卡片直接追问，只有该助手调用模型。用户手动停止后，由用户再次发出定向追问才能恢复。恢复会复核原角色、Skills 和授权。显式删除会话历史仍遵循宿主已有的清理流程。[查看 Luna 在两种追问入口的用量、耗时和失败样本](benchmarks/2026-12-05/README.md)。

主 Agent 可以等待助手，也可以将其放在后台，继续手头的工作。助手返回报告或带原文件版本的修改建议。主 Agent 应核对建议再应用，期间发生修改会产生版本冲突。网页可展开助手任务，查看报告或停止正在执行的助手。

同一批任务可给前置助手设置 `key`，并在后续助手的 `after` 中引用它。SDK 调度依赖顺序。上下游均获准读取同一文件时，下游可以核对未落盘的上游文件提案。前置助手失败会阻止其依赖项运行。主 Agent 能读到各自的结果，普通聊天仍可如实答复本次已取得的证据。

长报告的预览会给出正文长度 `reportCharacters` 和续读位置 `nextReportOffset`。在本轮已完成的助手任务上，调用 `job_control` 并传入 `{"action":"report","id":"<助手任务 ID>","offset":-64,"limit":64}` 即可读取最后 64 个 Unicode 码点。正偏移从开头计数，每页最多 2,048 个码点。要查看连同修改建议在内的完整 JSON，可使用预览附带的 `readResult`。

## 中断与恢复

发送请求后，聊天输入框右侧的按钮会变成「终止请求」。点击会中断当前请求，输入框保留正在写的下一条消息。若一条消息排在当前执行的请求后面，按钮优先停止正在执行的那一轮。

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

`workspace_shell` 启动时设置 `inputMode: "terminal"` 可获得真实 PTY，设置 `"pipe"` 可向标准输入写入内容。主会话收到交互式作业 ID 后，命令可以在回复结束后继续运行，同一会话可以处理新消息并用 `job_control` 读取输出、发送输入或停止作业。`action: "input"` 接受作业 ID、`text` 和可选 `eof`。

普通模式在「请求批准」下使用随 Roppo 安装的 Anthropic Sandbox Runtime。需要批准的命令在确认后从工作区运行，沙箱限制文件访问及联网。「无需审批」直接执行。切换只影响之后提交的请求。已经运行、排队或等待审批的请求沿用提交时的策略，现有终端保持打开。新请求要在不同策略下执行时，请新建 Agent 终端。

macOS 使用系统的沙箱能力。Roppo 的 Linux 容器镜像包含 Bubblewrap、socat 和交互终端所需的 script、ps，裸机 Linux 需要安装这些工具。Windows 的 SRT 后端处于 Alpha，首次在该宿主使用请求批准模式的命令前，运行 `roppo sandbox setup` 并完成系统管理员确认。沙箱启动失败会返回命令错误。

普通聊天和子 Agent 共用 Harness 的分页读取、搜索、命令启动和终端会话。右栏终端连接当前聊天的终端池。探索或仅获指定文件的助手用文件工具工作。项目构建或测试可以用 `workspaceTask: "execute"` 获得独立的可写副本。父工作区允许写入且启用命令联网时，执行助手可从该副本启动 Shell 和终端，继承本次请求的审批和沙箱策略。助手退出时关闭其终端和命令。

无项目会话的目录首次使用时才创建，默认不执行 `git init`。普通模式的 Shell 和终端将 Git 向上查找仓库的范围限制在当前工作区内。即使宿主状态目录本身位于其他仓库下，空白会话也不会默认使用上层仓库的分支或暂存区。在会话中显式初始化仓库后，工作区及其子目录能立即识别它。该设置只影响自动查找，显式访问其他路径仍由已有权限和沙箱策略决定。

独立工作树默认沿用用户的 Git 提交身份。编程助手可继承所选项目或会话内新仓库配置的姓名和邮箱。已授权写入的助手可在自己的工作树中暂存和提交，提交不会直接推进主会话的 HEAD。沙箱只为本工作树的 Git 管理目录、对象、私有本地分支和对应日志开放写入，不开放共享配置、钩子或检查点引用。

协作时间线优先显示仍在运行的协作或后台任务。后续单人回复完成后，默认保留最近一次协作。可在回合菜单切换已加载的历史记录，调用、子助手和 Token 统计按同一回合显示。发送新消息后恢复自动选择。

### 子 Agent 的工作区授权

网页和终端的普通聊天采用同一规则。主 Agent 在 `direct_delegate` 的每项任务中选择工作区，范围受父会话现有权限约束。

- 调查项目时省略 `files`，可用 `startingPaths: ["src/api.ts"]` 提供查找起点。即使起点不存在，助手仍可在父会话当前工作区自行查找。
- 只审指定材料时传 `files: ["src/api.ts"]`，助手只能读取这些文件的快照。`files: []` 表示不提供现有文件。`startingPaths` 和 `files` 互斥。
- 仅分派连接器读取时默认只提供指定的连接器调用。上个版本已排队的消息若保存了文件授权，会继续按已保存的范围执行。

对修改、构建、测试任务使用 `workspaceTask: "execute"`。同一批项目任务只捕获一次父树，检查点分别记录 HEAD、暂存区和可见工作文件。两个助手可同时继承同一个文件的暂存版和未暂存版。项目级只读文件调查共享固定快照，编程助手各自打开可写目录。显式文件授权仍只物化指定文件。每个可写工作区使用独立的浅 Git 管理目录。普通模式对文件工具和交付实施会话授权。允许使用宿主 Shell 时，系统命令具备宿主账号的文件访问权，默认工作目录和 Git 引用仍按工作区独立。Git 忽略的未跟踪文件、未跟踪的环境配置文件和本地依赖目录默认排除。宿主可在来源的 `workspace.runtimeDirectories` 显式列出项目相对的 `node_modules` 或 `.venv` 路径。会话、编程子树和验证候选各自复制已安装的依赖，支持写时复制的文件系统可复用磁盘块。这些运行文件始终留在检查点以外。稀疏检出、assume-unchanged、未合并 index 或子模块需要先处理，准备失败时保留原目录。

### 集成与恢复

项目级编程任务成功后返回 `workspace.changeSetId`。同批任务的 `after` 可以接收上游已提交的代码，包括 Shell 新建的文件。下游从合成后的检查点启动。按依赖顺序集成可让每个变更集只带回该任务自己的修改。

- 主 Agent 调用 `job_control({action:"integrate",id,testCommand})`。可用的项目策略指定了测试命令时，宿主采用配置值。审批绑定子任务提交、目标检查点和验证命令。Harness 在临时候选目录做三方合并，联合测试通过主 Agent 的同一命令执行入口运行，继承其当前授权、网络和执行环境。测试通过、候选输入和目标版本校验成功后，改动才进入会话工作文件，父树原有的暂存状态得到保留。
- 遇到文本冲突会返回路径摘要。验证失败或目标在测试期间变动时，父树保留当前内容。主 Agent 可以在自己的工作区解决冲突，再提交集成请求。运行中的会话命令和终端须先结束。
- `job_control({action:"recover",id})` 可在同一会话的后续消息中重新检查中断的编程任务、恢复最近的持久检查点、分页读取验证输出。若发布中途退出，宿主检查当前树是否等于发布前或发布后的版本。遇到第三种状态时，先保留现场。审阅后可用 `keepCurrent:true` 明确接受当前文件为重试起点。已完成的集成可重复查询。
- `job_control({action:"workspace",id,path})` 和 `direct_deliver({taskId,path})` 分别读取与交付保留的文件。小范围私有提案仍走 `read_artifact`、`apply_artifact`。授权检查覆盖读取、恢复和集成。删除会话工作历史时也清理相应的私有工作区数据。

主树、子树登记和检查点库存放在宿主 stateDir。主机重启可重用现存目录。目录丢失时从最近一次成功检查点重建。迁移主机需要连同工作区文件保存 stateDir。工作树创建与 Git 三方合并分别沿用 [Git worktree](https://git-scm.com/docs/git-worktree) 和 [Git merge-tree](https://git-scm.com/docs/git-merge-tree) 的语义。会话恢复与按子任务选择隔离参考 [Claude Code 工作树文档](https://code.claude.com/docs/zh-CN/worktrees)。
