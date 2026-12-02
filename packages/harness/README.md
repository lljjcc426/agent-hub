# @roppo/harness

可独立安装的 TypeScript Agent 运行时。同一次运行可以只请求一个模型，也可以让主 Agent 把独立的调查交给多个只读助手，最后汇总结果。CLI 与嵌入式 API 使用相同的模型循环、文件工具和 SQLite 账本。

## 运行第一个任务

需要 Node.js 22.19 或更新版本。在本目录执行以下命令。

```sh
npm ci
npm test
node dist/cli/bin.js --help
```

设置 `HARNESS_BASE_URL` 和 `HARNESS_MODEL`，使用需要认证的服务时再设置 `HARNESS_API_KEY`。基础 URL 要包含服务的版本前缀，例如本地服务的 `http://127.0.0.1:11434/v1`。运行 `--delegate` 时，可用 `HARNESS_CHILD_MODEL` 为助手选择同一端点上的其他模型。模型须支持 Chat Completions 和任务所需的 function calling。普通问答直接用 `run "问题"` 即可。

```sh
mkdir -p example-project
printf '草稿\n' > example-project/note.txt
node dist/cli/bin.js run --workspace example-project --write --request-id edit-01 \
  '读取 note.txt，把第一行改为已审核，再读取文件确认结果。'
```

```sh
printf '接口支持取消。\n' > example-project/api.txt
printf '文件写入需要版本号。\n' > example-project/files.txt
node dist/cli/bin.js run --workspace example-project --delegate \
  '请使用 delegate，把 api.txt 和 files.txt 分给两个助手各自阅读，最后汇总两项约束。'
```

CLI 在 stderr 输出刚领取的 run ID，stdout 输出最终的 JSON。用同一个数据库可以在另一进程查询运行状态和有序事件。默认库位于 `$XDG_STATE_HOME/roppo-harness/runs.sqlite`，未设置时使用 `~/.local/state/roppo-harness/runs.sqlite`。可在每条命令中用 `--db PATH` 指定其他位置，数据库须位于此次模型可见工作区之外。

```sh
node dist/cli/bin.js status RUN_ID
node dist/cli/bin.js events RUN_ID --after 0 --limit 50
```

在 Roppo 仓库根目录也可以运行 `node bin/roppo.mjs harness ...`。独立包安装后提供 `roppo-harness` 命令。运行 `npm run test:packed` 会把 tarball 安装到临时空项目，通过已安装的命令复跑文件编辑与多助手任务。

## 嵌入宿主

所有助手默认使用主 Agent 的模型，宿主也可以通过 `childProvider?: ModelProvider` 为所有子任务指定一个模型，运行事件会记录每次推理实际使用的提供方。

```ts
import { createChatCompletionsProvider, createWorkspace, runHarness, SqliteRunStore } from '@roppo/harness'

const workspace = await createWorkspace('./example-project', { writable: false })
const store = new SqliteRunStore('./state/runs.sqlite')
try {
  const run = await runHarness({
    principal: 'example-user',
    requestId: 'review-01',
    prompt: '请将 api.txt 和 files.txt 分给两个助手，汇总两份发现。',
    scopeKey: workspace.scopeKey,
    provider: createChatCompletionsProvider({
      baseUrl: process.env.HARNESS_BASE_URL!,
      model: process.env.HARNESS_MODEL!,
      apiKey: process.env.HARNESS_API_KEY,
    }),
    ...(process.env.HARNESS_CHILD_MODEL && {
      childProvider: createChatCompletionsProvider({
        baseUrl: process.env.HARNESS_BASE_URL!,
        model: process.env.HARNESS_CHILD_MODEL,
        apiKey: process.env.HARNESS_API_KEY,
      }),
    }),
    tools: workspace.tools,
    childTools: workspace.childTools,
    allowDelegation: true,
    limits: { maxSteps: 12, maxChildren: 2, concurrency: 2, maxToolCalls: 10 },
    store,
  })
  console.log(run.status, run.output)
} finally {
  store.close()
}
```

`principal` 由宿主认证。`scopeKey` 应绑定工作区、凭据所属账户、授权和适配器配置版本，使用非机密的标识。仅使用示例中的本地工作区时，`workspace.scopeKey` 已包含路径、目录身份和读写模式。接入其他工具时由宿主合并这些标识，权限调整后更新版本。相同主体、请求键和执行配置返回已有记录。请求键对应的输入或授权发生变化时，调用被拒绝。

## 多 Agent 怎样执行

- 主 Agent 只有在启用 `allowDelegation` 时才能调用 `delegate`。每个助手拥有独立任务 ID、消息历史和工具集。主 Agent 通过子任务的 prompt 传达约束。当前支持一层委派。
- 一次委派提交一组 `{ prompt, files }`。本地适配器为每个助手捕获指定文件的内容和版本。助手只能读取自己的快照。大结果在汇总时保留每个助手的状态、标识与摘要。SQLite 事件保存对应助手的最终输出。
- 所有任务共用模型轮数、工具调用数与助手总数预算。默认分别为 32、128、4，默认并发数为 4。助手预算用尽时会产出失败报告，调度器为父任务保留最后一轮模型调用。并发上限分别作用于正在运行的助手和可重叠的只读工具。
- 连续只读调用可以并行，模型按原调用顺序收到结果。写操作独占执行。宿主已确认没有发生变更时可抛出 `ToolNotExecutedError`，例如文件版本冲突，模型可重新读取后修正。其他写入异常记为 `tool.unknown` 并终止该次运行。应核对外部状态后再决定如何处理。
- `AbortSignal` 传递到模型、工具和助手。宿主适配器应响应取消。调度器等已启动的助手和工具结束再收尾。进程被强制终止后，原运行和已提交事件可查，当前版本保留其运行中状态，尚无跨进程断点续跑或待核对写入的恢复命令。

模型事件记录单次调用的耗时。提供方返回用量时，事件同时保存输入、输出以及可用的缓存或总 token 数。未上报的字段省略。可按 run ID 汇总主任务和各助手的调用成本。

## 模块与扩展

| 目录 | 职责 | 接入点 |
| --- | --- | --- |
| `src/contracts` | 公共类型、运行选项、工具效果和错误语义 | `ModelProvider`、`HarnessTool`、`RunStore`、`ToolContext` |
| `src/runtime` | 模型循环、委派、预算、取消、回执和最终结果 | `runHarness(options)` |
| `src/tools` | 只读并发、独占写入及 FIFO 准入 | 内核和 Roppo 共用的调度器 |
| `src/providers` | 翻译消息与工具定义，校验模型响应 | 自定义 `ModelProvider.step` 可接入其他协议 |
| `src/environments` | 本地文件、快照、可插拔沙箱作业 | `createWorkspace`、`createSandboxTools(driver)` |
| `src/connectors` | MCP 发现与调用，限制工具目录和主体 | `connectMcpTools`，支持 stdio 与 Streamable HTTP |
| `src/storage` | SQLite WAL、请求去重、按主体查询、原子收尾 | `SqliteRunStore` 或实现 `RunStore` |
| `src/cli`、`test` | 命令入口、适配器与故障测试、打包验收 | `npm test`、`npm run test:packed` |

**文件系统。** 宿主实现 `WorkspaceBinding`，提供授权范围标识、根工具和 `childTools(files, context)` 快照工厂，即可接入容器卷、虚拟文件系统或对象存储。子任务只能得到父任务已授权的只读工具名。内置本地适配器面向受信任的项目目录，支持 UTF-8 文件分页读取、基于 SHA-256 版本的新建和替换。参与协作的写入方按文件加锁。需要隔离外部并发修改或运行不受信任程序时应由宿主提供独立工作区。

**沙箱。** 驱动实现 `probe / authorize / start / inspect / stop`，启动探针通过后开放 `job_start / job_status / job_stop`。每次操作重新向驱动核验权限。驱动须持久化作业 ID 并提供真实退出状态。独立 CLI 默认开放指定的项目文件工具，命令执行需要宿主注入已验证的驱动。

**MCP。** 宿主显式绑定主体、工具名、读写效果和连接方式。示例使用 Streamable HTTP。

```ts
import { connectMcpTools } from '@roppo/harness'

const mcp = await connectMcpTools({
  principal: 'example-user',
  namespace: 'docs',
  transport: { kind: 'http', url: process.env.MCP_URL! },
  allowTools: { search: 'read' },
})
try {
  // 把 mcp.tools 加入该主体的根工具集，并将连接和授权版本纳入 scopeKey。
  console.log(mcp.tools.map(tool => tool.name))
} finally {
  await mcp.close()
}
```

MCP 服务的认证材料留在宿主。模型看到授予的工具名、描述和输入 schema。连接绑定到根任务所属主体，工具目录变化后需重新建连。stdio 的命令、参数和环境由宿主提供。

**当前接入范围。** 本包可独立运行，也已提供 Roppo 终端子命令。Roppo Chat Direct 与 Team Worker 的授权、会话和产物适配，以及替换 OpenCode，属于后续产品接入阶段。首版的模型传输为非流式 Chat Completions。其他模型协议可实现同一个端口。
