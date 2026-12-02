# Direct 助手报告末尾读取

普通 Direct 会话中，父 Agent 如何取回助手报告末尾的核验码？基线是已有 400 字符预览和完整 JSON 分页的 `2db4b23`，候选是复用独立 harness 正文分页的 `7c89f3a`。两版都保留原有提案读取方式。候选可用 `superagent_job(action=report, offset=-64, limit=64)` 一次取回末尾正文。

## 一道题，两种读取方式

两臂经过实际的 `Runtime.chat.send`、`direct_delegate`、子任务文件读取和作业归属校验。驱动注入模型适配器，固定初次委派及子 Agent 原样返回文件这两个动作，Qwen 父 Agent 看到工具回执和当版的 `superagent_job` 工具定义。夹具为 3,440 个 ASCII 字符。验收要求子 Agent 读到完整文件、父 Agent 确实读到末行证据，最终聊天回复与核验码完全相同。

| 父 Agent 的读取方式 | 基线 | 候选 |
| --- | --- | --- |
| 让 Qwen 自己决定是否调用工具，每臂一次 | 严格验收失败。0 次读取，661 输入 + 78 输出。[逐次记录](runs/baseline-01.json) | 严格验收失败。0 次读取，717 输入 + 30 输出。[逐次记录](runs/candidate-01.json) |
| 固定最短读取步骤，Qwen 根据回执回答，每臂一次 | 通过。2 次读取，1,060 输入 + 7 输出。[逐次记录](runs/baseline-fixed-01.json) | 通过。1 次读取，889 输入 + 7 输出。[逐次记录](runs/candidate-fixed-01.json) |

基线先读 1 个 JSON 字符获得总长度，再取最后 64 个字符。候选直接读取末尾 64 个正文字符。两臂均由一次真实 Qwen 调用返回正确核验码，总 token 从 1,067 降到 896，少 171（16.0%）。这个比例限于固定取证步骤的这一对。自由选择时，两版均未调用读取工具，也都未取得核验码。现有样本无法估计日常自主任务的节省率。所有实际模型输入加输出计入总量，缓存输入已包含在输入里。

## 复核与重跑

在本目录执行 `shasum -a 256 -c SHA256SUMS` 和 `python3 verify.py` 可以离线核对记录、判分和 token 加总。

GGUF 的 SHA-256 为 `d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785`，llama-server 可执行文件的 SHA-256 为 `4cb97b60a12a14310035bc2f5066347b9f059872346ecc1145003f19492762e5`。

实测使用 Node 24.15.0、独立 llama.cpp 单槽 CPU 服务和 Qwen3-8B-Q4_K_M，模型别名为 `qwen3-8b`。上下文 8,192，4 个线程、4 个批处理线程、0 个 GPU 层，温度 0，种子 42，关闭 reasoning。每步最多生成 160 token。测试机的槽缓存可复用。重新推理需要在两份检出目录各安装根项目的锁定依赖。以下从包含本实验的仓库根目录执行，`QWEN_URL` 为上述服务的根地址。两份代码分别检出后可重用，运行输出选用新目录。

```sh
study="$PWD/packages/harness/experiments/2026-12-03-direct-report"
trial=$(mktemp -d)
git worktree add --detach "$trial/old" 2db4b23
git worktree add --detach "$trial/new" 7c89f3a
(cd "$trial/old" && npm ci)
(cd "$trial/new" && npm ci)
(cd "$trial/old" && node --import tsx/esm "$study/run.mjs" "$PWD" "$QWEN_URL" "$trial/old-auto.json")
(cd "$trial/new" && node --import tsx/esm "$study/run.mjs" "$PWD" "$QWEN_URL" "$trial/new-auto.json")
(cd "$trial/old" && node --import tsx/esm "$study/run.mjs" "$PWD" "$QWEN_URL" "$trial/old-fixed.json" fixed)
(cd "$trial/new" && node --import tsx/esm "$study/run.mjs" "$PWD" "$QWEN_URL" "$trial/new-fixed.json" fixed)
```

驱动先写入观察值，再为严格判分失败的运行返回非零状态。首次自动选择组的 JSON 未写入 `mode` 字段，其配置对应驱动默认值 `auto`。
