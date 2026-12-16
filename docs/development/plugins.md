# 插件开发

| 类型 | 起点 |
| --- | --- |
| 来源和消息投递 | [来源 SDK](../../plugins/sdk.ts)、[Slack](../../plugins/slack/index.ts) |
| 模型与 CLI 适配 | [执行后端 SDK](../../plugins/backend-sdk.ts)、[Codex 适配器](../../plugins/backend-codex/index.ts) |
| 工作区视图 | [视图契约](../../src/workspace-view-contract.ts) 和 [数据接口](../../src/workspace-view-data.ts) |

## 本地打包

在仓库根目录指定一个新的输出目录。检查 manifest 的 ID、版本、入口、权限和摘要。

```sh
node --import tsx src/cli.ts plugins pack plugins/slack/index.ts plugins/slack/manifest.json .local/slack-package
node --import tsx src/cli.ts plugins inspect .local/slack-package
npm test -- tests/plugin-packages.spec.ts tests/plugin-market.spec.ts tests/workspace-view.spec.ts
```

执行插件通过 `backend-plugins` 命令管理。用 [CLI 实现](../../src/backends/plugin-cli.ts) 核对当前参数。为原生命令适配器验证命令缺失、凭据过期、进程中断和恢复路径。接入浏览器视图时同时验证授权和查询范围。

## 发布和回退

[发布工具](../../tools/release/release-plugin.ts)的 `prepare` 在本地生成归档与元数据，拒绝已发布版本。`index` 检查上传结果的大小和摘要。只有显式运行[发布工作流](../../.github/workflows/plugin-release.yml)才会发布。升级前保留配置、原包和数据副本。恢复时先核对版本和格式，再确认待处理的外部投递。
