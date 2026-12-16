# 浏览器与桌面

普通会话操作已登录网页时使用 Ego Lite。需要登录时由用户完成验证，在同一任务继续。子任务通过各自的 Space 管理窗口与页签。Space 区分任务视图，账号与站点权限仍要单独核对。

macOS 桌面操作使用 Cua Driver。打开「设置 → 安全与边界」检查辅助功能、屏幕录制和宿主文件权限。授权后用无敏感信息的窗口验证。详见[设备与 SSH](../operations/devices.md)。

服务端托管的浏览器有单独的生命周期、资料目录和登录状态。Docker 中的 Chromium 与本机 Ego Lite 分开。保留数据目录时同时保留所需的加密密钥。备份、截图和录屏可能包含账号信息，发布问题前先检查。

## Browser and desktop access

For signed-in sites, ordinary chats use Ego Lite and separate task Spaces. Complete sign-in yourself and resume the same task. Check the account and site before confirming an external action. Desktop interaction on macOS uses Cua Driver and requires OS permissions. The managed Chromium runtime uses separate profiles. See [backup scope](../operations/maintenance.md) and [browser attribution](../THIRD_PARTY_BROWSER.md).
