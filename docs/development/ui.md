# 工作区界面

- `npm run dev:ui` 启动前端开发服务器。验收使用 `npm run build:workspace` 后由宿主提供的 `/chat`，从左栏打开设置。独立的 `/configure` 已停用。
- 保持页面状态来自宿主。连接失效或数据未到时，分别展示空状态、加载状态和可恢复的错误。避免用演示会话、假命令结果或虚构的文件内容填充。
- 复用[工作区控件](../../web/workspace-ui/src/components/ui/RoppoPrimitives.tsx)。抽屉、设置、弹窗和标签页要支持键盘操作、焦点恢复、窄屏和减少动效。检查明暗主题和长中文名称。

## 本地浏览器回归

安装 Python Playwright 和 Chromium，或通过 `PLAYWRIGHT_CHANNEL=chrome` 选择已安装的 Chrome。用新的私有目录运行下面的宿主，在另一个终端执行浏览器测试。每组结束后停止对应的宿主。测试凭据和截图仅保存在本地。

```sh
npm run build:workspace
node --import tsx tests/acceptance/chat-acceptance.ts workspace .local/ui-chat
```

```sh
python3 tests/browser/chat-navigation.py .local/ui-chat .local/navigation
python3 tests/browser/chat-send-shortcuts.py .local/ui-chat
python3 tests/browser/workspace-sidebar.py .local/ui-chat .local/sidebar
```

要检查空白浏览器面板和团队模板加载，另起一个空白的 `workspace` 实例，使用 `python3 tests/browser/workspace-team.py .local/ui-team`。该用例只验证模板、首轮消息和刷新，不评估团队的研究质量。

连接删除使用独立服务，并会更改测试账户的模型连接。用新目录单独运行。

```sh
node --import tsx tests/acceptance/connection-library-acceptance.ts .local/ui-model
```

```sh
python3 tests/browser/model-connections.py .local/ui-model
```

这些测试使用真实界面和本地模型替身。首页截图来自同一工作区测试模式。旧版独立设置页脚本保留在[迁移前的提交](https://github.com/pythc/agent-hub/tree/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/tests/browser)。
