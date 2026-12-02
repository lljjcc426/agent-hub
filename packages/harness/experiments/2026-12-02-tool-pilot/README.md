# 并发快照、Pi 搜索与私有写入

2026-12-02。多个 Agent 同时读取相同文件、发出兼容查询或提出写入时，哪些底层工作能安全复用？这轮先导实验固定各角色的动作，分别检验耗时、结果等价和发生写冲突时的磁盘内容。模型请求数为零。

## 记录与结论

| 实验 | 对照和验收 | 观测结果 |
| --- | --- | --- |
| 相同文件快照 | 同一批、同一工作区、同一主体且授权清单完全相同。比较逐子任务捕获与复用进行中的同一捕获。每种并发和重叠条件做 40 对，顺序平衡。逐页核对正文、版本及授权。 | 8 个子任务读取相同的 4 个文件，整批中位耗时 5.39 → 3.92 ms，底层捕获 8 → 1，逻辑捕获字节 786,432 → 98,304。各 Agent 收到的页大小相同。单读取者 1.56 → 1.66 ms。8 份完全不同的清单仍捕获 8 次，成对加速比的 95% bootstrap 区间为 0.93–1.17。[固定构建的逐对记录](runs/snapshot-pinned-results.json) · [较早构建的逐对记录](runs/snapshot-results.json) |
| 同批 Pi 搜索 | 两臂均调用 Pi 1.7.0 的官方 grep 工具。分别做多次字面搜索，或把已就绪的查询转义为一次搜索再按命中正文分发。96 个文件，1,168,303 字节，每个并发度 32 对。独立注解核对文件、行号和正文。 | 8 个兼容查询，整批中位耗时 47.01 → 11.27 ms，底层调用 8 → 1。单查询均调用一次，10.47 → 11.61 ms。两臂都使用热页缓存，未计入等待其他查询到达的时间。[全部样本、工具摘要和版本](runs/search-results.json) |
| 两名作者与父 Agent 应用提案 | 确定性 provider 经过真实委派、文件工具、提案和父级应用。检查实际磁盘及每次应用的回执。三个构造场景各运行一次。 | 写同一文件时先应用的版本保留，第二份提案被拒绝。写不同文件时两份均生效。外部写入先完成时，旧提案被拒绝，磁盘保留外部版本。[三段工具轨迹](runs/proposal-results.json) |

快照复用的依据是同批完全相同的授权清单。搜索测量给出了查询已经同时就绪时的收益，部署历史中的适用频率仍取决于真实到达时间与授权。后续只读聚合中，6 次可辨认的搜索均来自根任务，能证实的兼容子任务重叠为 0。这个观察值没有足够覆盖率来估计线上命中率。[到达时间核对](../2026-12-03-tool-tokens/runs/search-arrival-audit.json)

## 从归档复核

`runs/` 保留四份历史 JSON，包含原始观测、顺序和环境。快照和 Pi 搜索历史运行在 Apple M5 Pro、macOS arm64、Node 24.15.0。历史提案实验使用 Node 26.0.0。固定的 harness 构建以 `e467b9d` 为开发基线，其确切源码、依赖锁和编译产物摘要见[构建清单](sources/build.json)。

在本目录执行以下命令可校验记录并在新的临时目录重跑固定构建。干净编译会生成 80 个与历史记录逐字节一致的文件。历史 `dist` 还包含两个残留的 `runtime/tool-errors` 文件，归档保留了它们及其单独摘要。提案驱动在执行前校验完整的历史 `dist` 摘要。较早的 `snapshot-results.json` 保存了模块指纹和逐对观察值，可用来复核统计。下方快照重跑命令对应 `snapshot-pinned-results.json`。

```sh
shasum -a 256 -c SHA256SUMS
python3 verify.py
study="$PWD"
scratch=$(mktemp -d)
tar -xzf sources/harness.tar.gz -C "$scratch"
(cd "$scratch" && npm ci --no-audit --no-fund && npm run build)
HARNESS_DIST="$scratch/dist" node "$study/drivers/proposals.mjs" > "$scratch/proposals.json"
HARNESS_DIST="$scratch/dist" node "$study/drivers/snapshot.mjs" > "$scratch/snapshots.json"
```

Pi 搜索可独立重跑。指定已安装的 `@earendil-works/pi-coding-agent` 1.7.0 包目录，并在 `PATH` 提供 ripgrep。历史版本为 15.2.0。驱动固定种子、顺序与样本数，生成新的本机计时。

```sh
PI_PACKAGE=/path/to/pi-coding-agent node drivers/search.mjs > "$scratch/search.json"
```

2026-12-03 的[归档重跑记录](../2026-12-03-tool-pilot-recheck/README.md)保留了首次构建校验失败的诊断、修正后的三份驱动输出及两轮计时的差异。
