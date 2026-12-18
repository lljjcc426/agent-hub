# Roppo

[English](README.md) · [简体中文](README.zh-CN.md) · [使用文档](docs/README.md)

Roppo 是一个本地优先的多智能体工作区。你可以让一个助理修改项目，也可以加载团队模板，让多个助理分头查资料、实现功能和审查结果。在同一段对话里查看进度、检查文件差异、决定是否合入改动。

![Roppo 的助理列表、对话和工作台](docs/images/workspace.png)

## 快速开始

在仓库根目录使用 Node.js 22.19 或更高版本、npm、Git、curl 7.71+ 和 tar。首次运行 `npm ci` 需要联网安装宿主与工作区界面依赖。安装完成后，启动本地界面无需再次联网下载依赖。如果只有 LaTeX 排版资源下载中断，聊天仍可启动，恢复网络后执行 `npm run setup:latex` 续装并验证。[离线安装与缓存](docs/operations/deploy.md#latex-排版资源)

```sh
npm ci
./start.sh
```

1. 打开终端给出的本机链接，创建本地账号。默认个人安装保存在 `~/.roppo`。
2. 点击左栏齿轮，在「模型与推理」添加并测试[模型连接](docs/guides/models.md)。推理服务可能收费，密钥留在本机。
3. 新建助理，直接发消息或打开已有项目。试试「帮我列出这个项目的测试入口，先不要改文件」。
4. 需要并行分工时，在空白会话加载[团队模板](docs/guides/teams.md)。[工作树和报告交接](docs/guides/agents.md)说明了助手能看到什么。

## 选择入口

- [终端](docs/guides/cli.md) · [Docker 和 Linux](docs/operations/deploy.md) · [备份与恢复](docs/operations/maintenance.md)
- [连接器](docs/guides/connectors.md) · [浏览器与桌面](docs/guides/browser.md) · [记忆](docs/guides/memory.md)
- [独立 Harness](packages/harness/README.md) · [开发与测试](CONTRIBUTING.zh-CN.md) · [支持](SUPPORT.md)

在 **设置 → 连接器 → [Kaggle](docs/guides/connectors.md#kaggle)** 中，可免登录搜索公开数据集。需要访问账号资源时，选择浏览器登录或使用 Kaggle API 令牌。

默认宿主供单人本机使用。工作树隔离文件版本，命令权限由执行环境决定。需要先确认外部操作时保留「请求批准」。

代码采用 [Apache-2.0](LICENSE)。另见 [NOTICE](NOTICE)、[第三方声明](THIRD_PARTY.md) 和 [安全报告](SECURITY.md)。
