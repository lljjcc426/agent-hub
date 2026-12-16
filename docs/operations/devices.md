# 设备与 SSH

## macOS 系统权限

在本机打开普通聊天，进入「设置 → 安全与边界 → 桌面控制」可检查 Cua Driver 的辅助功能和屏幕录制权限。需要初始化时，点击「启动授权向导」。向导可能会安装驱动并通过截图验证访问。仅打开设置页面只检查状态。

聊天中的系统权限卡按需出现，使用方式如下。

1. 发起桌面操作。若当前策略要求批准，先确认具体操作。即使选择「无需审批」，缺少的系统权限仍需由用户在 macOS 中授予。本机普通聊天中，允许执行命令并读取本机文件的项目助手可继承桌面控制权限。桌面由单个执行者独占，其他执行者会收到忙碌提示。可用工具白名单排除 `desktop_control`。
2. 点击「前往授权」，在系统设置中核对应用和权限。辅助功能和屏幕录制的授权对象为 Cua Driver。文件读取需要检查启动 Roppo 的宿主应用。普通目录的访问错误也可能来自文件本身的权限。完全磁盘访问权限影响范围很大，优先单独提供所需文件。
3. 打开授权入口后，宿主会自动复查，也可以点击「重新检查」。同一轮内多个助手等待相同权限时共用一张卡，每个助手仍需通过自己的工具和文件范围校验。拒绝会结束这张卡上的所有等待。等待上限为三分钟，拒绝或超时后本轮不再重复弹出同类申请。停止任务或重启宿主会使旧卡失效。

文件引导适用于本机绝对路径的列表、读取、搜索、交付和编辑前的只读检查，覆盖文稿、桌面、下载和部分受保护的资料库目录。只读步骤可重试一次。桌面操作在发送给驱动之前等待。已经发送的点击、文件写入或 Shell 命令不会因为授权而自动重放。系统授权不改变沙箱、管理员身份或助手的文件授权范围。

权限分层参考 [Codex Computer Use](https://learn.chatgpt.com/docs/computer-use) 和 [Apple 文件访问控制](https://support.apple.com/zh-cn/guide/security/secddd1d86a6/web)。
## SSH 远程命令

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
      "directory": "/home/example/project"
    }
  },
  "work": { "network": true }
}
```

连接在工具目录中显示为 `app:ssh:devbox`。也可以直接在普通 Chat 说「检查 devbox，然后在开发机运行项目测试」。`ssh_check` 验证连接和配置目录。`ssh_exec` 在远程 POSIX Shell 运行命令，返回退出码以及 stdout 和 stderr 的末尾。默认每个输出流保留 1 KiB，指定 `outputMode: "full"` 时各保留 8 KiB，较长的结果由 Harness 留存供 `resource_read` 分页。它沿用 Chat 审批模式。相同请求 ID 的写入由原有连接器回执去重。SSH 断开或超时后如未收到退出确认，先核对远端状态再决定是否重试。

启动配置提供的设备沿用系统用户的 OpenSSH 配置、密钥或 `ssh-agent`。可选的 `configFile` 接受宿主受信 OpenSSH 配置的绝对路径。`directory` 是命令起始目录，实际文件与进程权限由远端账户和隔离策略决定。模型使用目录中已授予的连接 ID，连接配置、密钥和 SSH 选项由宿主提供。

主 Agent 可以把固定的 `ssh_check` 放进 `connectorReads` 交给助手核对。`ssh_exec` 由主 Agent 执行。相关命令可合成一个脚本或走现有 Code Mode，避免分别拉起模型去读取每段输出。默认等待 60 秒，每次最多 120 秒。取消结束本地 SSH 客户端，远端状态在收到确认前视为待核对。

## 使用 SSH 工作区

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
