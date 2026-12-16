# 基准复跑与结果解释

先安装根目录和独立 Harness 的依赖。以下命令使用本地确定性输入，分别检查文件提案、快照和连接器策略。输出放在 Git 忽略的目录中。

```sh
npm run build:harness
mkdir -p .local/bench
node packages/harness/bench/proposals.mjs > .local/bench/proposals.json
node packages/harness/bench/snapshot.mjs > .local/bench/snapshot.json
node packages/harness/bench/connectors.mjs --offline > .local/bench/connectors.json
```

真实模型实验另见 [Harness 基准](../../packages/harness/bench/README.md) 和 [保留助手对照脚本](../../tools/benchmarks/retained-assistants.mjs)。先确认账号、费用和对外操作范围。每次重复使用新的状态目录，避免前一轮缓存或已有文件污染下一轮。

记录提交、输入、模型与推理设置、可用工具、并发数、冷暖缓存和完成标准。先判定结果正确性，再比较耗时、主任务与全部子任务的累计输入、缓存和输出。中断后缺失的用量单列为未知，不能记作零。保留未交付、失败和超时样本。离线字节数不能直接作为真实模型账单。

## 历史记录

以下为固定提交中的实验条件和原始结果。旧成绩仅适用于相应环境。

- [多助手协作](https://github.com/pythc/agent-hub/tree/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/docs/benchmarks/2026-12-01)
- [保留助手与恢复](https://github.com/pythc/agent-hub/tree/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/docs/benchmarks/2026-12-05)
- [旧驱动、判分和失败样本](https://github.com/pythc/agent-hub/tree/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/packages/harness/experiments)
