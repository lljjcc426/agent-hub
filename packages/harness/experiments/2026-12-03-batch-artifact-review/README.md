# Direct 批量审阅提案

同样委派两个助手各改一份文件，如果主 Agent 一次读回两份差异，能否减少审阅往返和实际模型 token，同时保持文件修改正确？

## 对照与判分

基线取自 `0511b15`，只接受单个提案 ID，本轮在独立检出目录重新运行。第一版 `72d3ddf` 增加 `ids` 参数，工具说明和 Direct 主 Agent 指令引导模型合并审阅。修订版 `1778f35` 接受批量正文分页，也提醒主 Agent 在报告写入前核对每次应用的回执。所有完整任务都通过正式的 `Runtime.chat.send` 和 OpenAI 兼容 API 后端调用本地 Qwen。模型自行选择工具和参数，测试驱动只通过普通审批接口接受这两份提案的应用。

各轮复用上轮原样的用户问题、夹具、文件判分和用量采集。每个助手必须针对自己获准的文件完成 `file_patch`，主 Agent 必须取得含正确改前、改后值的差异，或与预期文件逐字一致的完整候选正文，再在后续模型请求中决定是否应用。单项和批量使用相同的取证标准。审批前磁盘仍须为原文。最终逐字核验 `workers=3\n` 和 `retries=5\n`，并检查三个角色的计量回执。批量审阅另外检查两个已发布的 ID 是否在同一条成功的 `read_artifact` 调用里返回。两个单项调用如果来自同一次推理，只算一次模型往返。[原始夹具](../2026-12-03-direct-file-proposals/run.mjs) · [判分与指标计算](score.mjs)

输入加输出为总 token，缓存命中已含在输入中。每轮完整任务单独启动全新的 llama-server 进程，同一轮允许槽缓存复用。作业 ID 随机生成，模型也可能选择不同的调用分组。同机还有其他工作负载，原始记录保留耗时供排查。

## 实测记录

| 轮次 | 两份提案的审阅及落盘 | 主 Agent 审阅轮数 | 三个角色的请求数 | 输入（其中缓存命中） | 输出 | 总 token |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| [CPU 旧版单读](runs/baseline-01.json) | 两份都审阅并分别应用 | 2 | 12 | 36,856（28,579） | 916 | 37,772 |
| [CPU 第一版批量](runs/candidate-01.json) | 批量正文请求被拒，回退到两次单读，两个文件都未写入 | 3 | 11 | 31,935（23,794） | 1,043 | 32,978 |
| [CPU 修订版](runs/candidate-02.json) | 超时，委派后未进入主 Agent 审阅，磁盘仍为原文 | 0 | 8（6 次有完整计量） | 未知 | 未知 | 未知 |
| [Metal 旧版单读](runs/baseline-02-metal.json) | 两份都审阅并分别应用 | 2 | 12 | 36,884（28,605） | 919 | 37,803 |
| [Metal 修订版](runs/candidate-03-metal.json) | 一次读回两份正确差异，下轮逐 ID 应用，两份文件均正确 | 1 | 10 | 27,723（19,428） | 954 | 28,677 |

同一台机器上的 Metal 配对中，Qwen 主 Agent 自行选择了 `{ids:[…], view:"change"}`。它在下一次模型回复中发出两个独立的 `apply_artifact` 调用，两个文件也分别产生了写入审批。主 Agent 从 6 次推理降到 4 次，两个助手各用 3 次。总 token 减少 9,126（24.1%），全部来自主 Agent。少的两次推理分别来自合并读取和模型自行将两个应用调用放进同一次回复。[旧版逐角色账本](runs/baseline-02-metal.json) · [修订版逐角色账本](runs/candidate-03-metal.json)

缓存命中的输入减少 9,177 token。扣除缓存后，输入从 8,279 到 8,295，输出从 919 到 954，两者合计从 9,198 到 9,249，增加 51。这个样本验证了模型往返和累计上下文的减少，计费收益和跨任务的平均节省仍待测。夹具的 `answer` 字段只取聊天消息列表的最后一项，修订版 Metal 样本该字段为空。该次主 Agent 的最后一条模型消息报告了两项完成，文件与审批均已独立核验。用户界面未在这轮检查。[原始主 Agent 消息、审批与文件](runs/candidate-03-metal.json)

第一版的主 Agent 主动传了两条正确的 ID，同时传入 `view:"file", offset:0, limit:2048`。工具要求它改为单读。它随后正确读回两份正文，最终回复说准备应用，轨迹中却没有 `apply_artifact` 调用。磁盘仍为原文。这一轮保留为失败样本，计算节省量时只比较完成相同交付的样本。[完整调用与审批记录](runs/candidate-01.json)

修订版的 CPU 实测中，首个模型请求到 420 秒时取消，整轮也用尽 1,200 秒。该轮共记录 8 次请求，其中 6 次提供完整计量，已知输入 12,389、输出 515。两次缺报使全程用量未知。随后在 Metal 上重新冷启动旧版和修订版，两臂均通过同一套文件判分。[CPU 原始轨迹](runs/candidate-02.json) · [首个请求的服务端取消记录](cpu-timeout.txt)

在独立的错误恢复验证中，测试驱动把第二条 ID 改成 `mistyped`，保留第一份真实差异。Qwen 按回执从已发布的提案中选出缺失的 ID，只补读了 `beta.conf`，最终给出 `workers=3`、`retries=5`。两次模型请求共 1,555 token，输入 1,353（其中 598 缓存命中），输出 202。此处刻意构造了第一次错误，补读的 ID 及最终答复由模型决定。使用修订版的 Metal 服务续跑，未加入完整双助手任务的用量。[错误回执、模型调用与回复](runs/recovery-01.json) · [恢复验证驱动](recovery.mjs)

## 接口与错误

单项使用 `read_artifact({id})`，现有的单项全文分页仍用 `{id, view:"file", offset, limit}`。批量使用 `{ids:[id1,id2]}`，最多 8 个输入，默认按首次出现顺序交付变更摘要。`view:"file"` 以及 `offset`、`limit` 可以同时作用于多个文件，每项分别返回 `nextOffset`。同一个 Direct 助手的多个提案在这一调用中共享已授权的作业和快照读取。应用仍逐项检查文件版本和写入审批。

| 情况 | 模型得到的回执 |
| --- | --- |
| 同时传入 `id` 和 `ids`、将 `view:"change"` 和分页参数混用，或数组元素类型错误 | `invalid_arguments` 并说明应选哪种调用方式 |
| 字符串 ID 格式错误 | `invalid_id` 和原输入索引，从 0 开始计数。有效项照常返回 |
| 找不到提案或 ID 来自其他回合 | `unavailable`，提示使用本轮助手回执里的 ID |
| 合并回执超过 32 KiB | 保留能装下的完整摘要或正文页，其余带 ID 和 `read_separately`，可单独读取或缩小正文页 |
| 阅读偏移越界 | `invalid_offset` 和该文件实际允许的偏移范围。批次中其他文件继续返回页内容 |

同类错误在一批结果中共用一条提示。成功的批量回执只有 `items`。Direct 回归还覆盖重复 ID、越权读取、三种协议的工具回执保留出错字段，以及读取后磁盘内容和审批状态。[Direct 用例](../../../../tests/direct-harness.spec.ts) · [独立 harness 工作流](../../test/workflow.test.mjs) · [回执大小边界](../../test/proposals.test.mjs)

在 8 个文件分别返回 2,048 个四字节字符的边界用例里，回执为 25,559 字节，容纳 3 页完整正文和其余 5 个可单读的 ID。达到字节上限时，模型仍能看到哪些 ID 尚待读取。[Unicode 分页回归](../../test/proposals.test.mjs)

## 复核与复跑

运行环境为 Node 24.15.0、macOS arm64、Seatbelt 和 llama.cpp `c1a4feb`。模型是 Qwen3-8B-Q4_K_M，GGUF SHA-256 为 `d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785`，llama-server SHA-256 为 `4cb97b60a12a14310035bc2f5066347b9f059872346ecc1145003f19492762e5`。使用 12,288 上下文、单槽、6 个 CPU 线程、温度 0、种子 42、关闭 reasoning，每次最多输出 512 token。单次请求时限 420 秒，整轮 1,200 秒。CPU 各轮指定 0 个 GPU 层，Metal 两臂在同一台 Apple M5 Pro 上指定 99 层以卸载整模型。

根目录 `tsc --noEmit` 通过。独立 harness 构建后，用 `node --test --test-concurrency=2 packages/harness/test/*.test.mjs` 跑通 136 项。Direct 使用默认时限的一次高负载复测有 5 项超过 5 秒，单独以 `vitest run tests/direct-harness.spec.ts --testTimeout=30000` 复跑，38 项全部通过。协议回归覆盖 OpenAI Chat、Responses 和 Anthropic 三种本地 HTTP 测试端点。本轮实际推理的模型为上述 Qwen。

与开发分支同期的补丁诊断和公开测试改动合并后，在 `8c24a99` 对三个通过文件判分的样本重放了助手的实际补丁、发布的 ID 和主 Agent 的单读或批读参数，所得审阅回执与原始 JSON 全部一致。合并后的类型检查、144 项独立 harness 测试及 38 项 Direct 测试全部通过。

从仓库根目录校验归档并复算每轮的判分和用量。

```sh
study=packages/harness/experiments/2026-12-03-batch-artifact-review
(cd "$study" && shasum -a 256 -c SHA256SUMS)
node "$study/score.mjs" "$study"/runs/*.json
for run in baseline-01 baseline-02-metal candidate-03-metal; do
  node --import tsx/esm "$study/recovery.mjs" --replay "$study/runs/$run.json"
done
```

重新推理时，在对应 SHA 的检出目录安装锁定依赖。每轮完整任务先启动一个空缓存的独立服务。`MODEL_PATH` 指向上述 GGUF，`GPU_LAYERS` 在 CPU 上设为 `0`，Metal 上设为 `99`。

```sh
nice -n 10 llama-server --model "$MODEL_PATH" --alias qwen3-8b \
  --host 127.0.0.1 --port 19391 --ctx-size 12288 --parallel 1 \
  --threads 6 --threads-batch 6 --n-gpu-layers "$GPU_LAYERS" --temp 0 --seed 42 \
  --jinja --reasoning off --no-warmup
```

```sh
trial=$(mktemp -d)
sh "$study/run.sh" "$TESTED_CHECKOUT" http://127.0.0.1:19391 "$trial/run.json"
```

脚本将冻结的夹具临时放在被测检出的模块解析路径中，使用同一套批量兼容判分，运行结束后清理。复跑选用新输出文件。

单独复跑错误恢复时，可从包含本记录的仓库根目录执行下列命令。要复跑冻结的修订版，先将本实验目录原样复制到 `1778f35` 检出目录中的相对位置，再从该检出目录执行。它从基线两名助手的实际 `file_patch` 回执重建提案，并让同一模型接续一个含拼错 ID 的工具回执。判分要求只补读那条缺失的真实 ID，并在末次回复中给出两项正确配置。该项只统计续跑请求，每次最多输出 256 token。

```sh
node --import tsx/esm "$study/recovery.mjs" http://127.0.0.1:19391 \
  "$study/runs/baseline-01.json" "$trial/recovery.json"
```
