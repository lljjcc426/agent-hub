# 相对上游 main 的文件变更

对照上游提交 `3986202`。下表列出代码、测试与依赖变动。

| 操作 | 文件 | 用途 |
|---|---|---|
| 修改 | [examples/studio-preview.ts](../examples/studio-preview.ts) | 使 Studio 预览可调用工作流接口。 |
| 修改 | [package-lock.json](../package-lock.json) | 登记并锁定画布和自动布局依赖。 |
| 修改 | [package.json](../package.json) | 登记并锁定画布和自动布局依赖。 |
| 修改 | [src/backends/api.ts](../src/backends/api.ts) | 接收通用结构化输出选项并记录 API 用量。 |
| 修改 | [src/backends/plugin-process.ts](../src/backends/plugin-process.ts) | 向插件后端传递结构化输出配置。 |
| 修改 | [src/cli.ts](../src/cli.ts) | 接入工作流 CLI。 |
| 修改 | [src/code-mode.ts](../src/code-mode.ts) | 提供受限的代码节点执行入口。 |
| 修改 | [src/execution-trace.ts](../src/execution-trace.ts) | 保留可用于蒸馏的执行证据。 |
| 新增 | [src/flow-assertions.ts](../src/flow-assertions.ts) | 工作流 assertions 模块。 |
| 新增 | [src/flow-benchmark-runtime.ts](../src/flow-benchmark-runtime.ts) | 工作流 benchmark-runtime 模块。 |
| 新增 | [src/flow-benchmark.ts](../src/flow-benchmark.ts) | 工作流 benchmark 模块。 |
| 新增 | [src/flow-cli.ts](../src/flow-cli.ts) | 工作流 cli 模块。 |
| 新增 | [src/flow-compiler.ts](../src/flow-compiler.ts) | 工作流 compiler 模块。 |
| 新增 | [src/flow-contract.ts](../src/flow-contract.ts) | 工作流 contract 模块。 |
| 新增 | [src/flow-distiller.ts](../src/flow-distiller.ts) | 工作流 distiller 模块。 |
| 新增 | [src/flow-engine.ts](../src/flow-engine.ts) | 工作流 engine 模块。 |
| 新增 | [src/flow-graph-shared.ts](../src/flow-graph-shared.ts) | 工作流 graph-shared 模块。 |
| 新增 | [src/flow-llm-adapter.ts](../src/flow-llm-adapter.ts) | 工作流 llm-adapter 模块。 |
| 新增 | [src/flow-portability.ts](../src/flow-portability.ts) | 工作流 portability 模块。 |
| 新增 | [src/flow-replay.ts](../src/flow-replay.ts) | 工作流 replay 模块。 |
| 新增 | [src/flow-tools.ts](../src/flow-tools.ts) | 工作流 tools 模块。 |
| 新增 | [src/flow-trace-extractor.ts](../src/flow-trace-extractor.ts) | 工作流 trace-extractor 模块。 |
| 新增 | [src/flow-triggers.ts](../src/flow-triggers.ts) | 工作流 triggers 模块。 |
| 修改 | [src/model.ts](../src/model.ts) | 扩展共享模型请求契约。 |
| 修改 | [src/router-proactive.ts](../src/router-proactive.ts) | 将独立工作流工具接入 Router。 |
| 修改 | [src/runtime-revisions.ts](../src/runtime-revisions.ts) | 工作流变更触发界面状态刷新。 |
| 修改 | [src/runtime.ts](../src/runtime.ts) | 装配 Runtime.flows 及绑定。 |
| 修改 | [src/scope-migration.ts](../src/scope-migration.ts) | 迁移工作流记录的作用域。 |
| 修改 | [src/server.ts](../src/server.ts) | 接入工作流 HTTP 接口。 |
| 修改 | [src/store.ts](../src/store.ts) | 登记工作流存储版本。 |
| 修改 | [src/tool-connections.ts](../src/tool-connections.ts) | 为绑定后的工作流提供工具调用路径。 |
| 修改 | [src/usage-contract.ts](../src/usage-contract.ts) | 保留模型用量字段。 |
| 修改 | [src/webhooks.ts](../src/webhooks.ts) | 接入工作流触发目标。 |
| 新增 | [tests/benchmarks/suite-v1.json](../tests/benchmarks/suite-v1.json) | 双基准或留出评测的输入与期望数据。 |
| 新增 | [tests/fixtures/flow-bench-a/held.csv](../tests/fixtures/flow-bench-a/held.csv) | 双基准或留出评测的输入与期望数据。 |
| 新增 | [tests/fixtures/flow-bench-a/seed.csv](../tests/fixtures/flow-bench-a/seed.csv) | 双基准或留出评测的输入与期望数据。 |
| 新增 | [tests/fixtures/flow-bench-b/repositories.json](../tests/fixtures/flow-bench-b/repositories.json) | 双基准或留出评测的输入与期望数据。 |
| 新增 | [tests/flow-benchmark-harness.spec.ts](../tests/flow-benchmark-harness.spec.ts) | 验证 flow-benchmark-harness 的行为与回归边界。 |
| 新增 | [tests/flow-benchmarks-deterministic.spec.ts](../tests/flow-benchmarks-deterministic.spec.ts) | 验证 flow-benchmarks-deterministic 的行为与回归边界。 |
| 新增 | [tests/flow-code-tools.spec.ts](../tests/flow-code-tools.spec.ts) | 验证 flow-code-tools 的行为与回归边界。 |
| 新增 | [tests/flow-compiler.spec.ts](../tests/flow-compiler.spec.ts) | 验证 flow-compiler 的行为与回归边界。 |
| 新增 | [tests/flow-contract.spec.ts](../tests/flow-contract.spec.ts) | 验证 flow-contract 的行为与回归边界。 |
| 新增 | [tests/flow-distiller.spec.ts](../tests/flow-distiller.spec.ts) | 验证 flow-distiller 的行为与回归边界。 |
| 新增 | [tests/flow-engine.spec.ts](../tests/flow-engine.spec.ts) | 验证 flow-engine 的行为与回归边界。 |
| 新增 | [tests/flow-llm-adapter.spec.ts](../tests/flow-llm-adapter.spec.ts) | 验证 flow-llm-adapter 的行为与回归边界。 |
| 新增 | [tests/flow-portability.spec.ts](../tests/flow-portability.spec.ts) | 验证 flow-portability 的行为与回归边界。 |
| 新增 | [tests/flow-replay.spec.ts](../tests/flow-replay.spec.ts) | 验证 flow-replay 的行为与回归边界。 |
| 新增 | [tests/flow-trace-extractor.spec.ts](../tests/flow-trace-extractor.spec.ts) | 验证 flow-trace-extractor 的行为与回归边界。 |
| 新增 | [tests/flow-triggers.spec.ts](../tests/flow-triggers.spec.ts) | 验证 flow-triggers 的行为与回归边界。 |
| 新增 | [tests/flow-ui.spec.ts](../tests/flow-ui.spec.ts) | 验证 flow-ui 的行为与回归边界。 |
| 修改 | [tests/router-proactive.spec.ts](../tests/router-proactive.spec.ts) | 验证 router-proactive 的行为与回归边界。 |
| 修改 | [tests/tool-connections.spec.ts](../tests/tool-connections.spec.ts) | 验证 tool-connections 的行为与回归边界。 |
| 修改 | [tests/webhooks.spec.ts](../tests/webhooks.spec.ts) | 验证 webhooks 的行为与回归边界。 |
| 修改 | [web/chat/configuration.tsx](../web/chat/configuration.tsx) | 工作流画布、编辑及 Studio 导航的前端实现。 |
| 修改 | [web/chat/main.tsx](../web/chat/main.tsx) | 工作流画布、编辑及 Studio 导航的前端实现。 |
| 修改 | [web/chat/studio-navigation.tsx](../web/chat/studio-navigation.tsx) | 工作流画布、编辑及 Studio 导航的前端实现。 |
| 新增 | [web/chat/workflows/FlowCanvas.tsx](../web/chat/workflows/FlowCanvas.tsx) | 工作流画布、编辑及 Studio 导航的前端实现。 |
| 新增 | [web/chat/workflows/FlowImportWizard.tsx](../web/chat/workflows/FlowImportWizard.tsx) | 工作流画布、编辑及 Studio 导航的前端实现。 |
| 新增 | [web/chat/workflows/FlowInspector.tsx](../web/chat/workflows/FlowInspector.tsx) | 工作流画布、编辑及 Studio 导航的前端实现。 |
| 新增 | [web/chat/workflows/FlowsWorkspace.tsx](../web/chat/workflows/FlowsWorkspace.tsx) | 工作流画布、编辑及 Studio 导航的前端实现。 |
| 新增 | [web/chat/workflows/editor.ts](../web/chat/workflows/editor.ts) | 工作流画布、编辑及 Studio 导航的前端实现。 |
| 新增 | [web/chat/workflows/workflows.css](../web/chat/workflows/workflows.css) | 工作流画布、编辑及 Studio 导航的前端实现。 |
