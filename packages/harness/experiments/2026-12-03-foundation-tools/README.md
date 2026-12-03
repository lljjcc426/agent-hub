# 基础工具对多 Agent 成本和正确率的影响

本轮以开发分支 `a89d927` 为基线，验证主 Agent 能否根据两个助手的提案修改正确的文件，并复跑曾经卡在搜索、连续短读和补丁冲突的三道题。两处配置文件的预期内容事先固定，验收同时要求两个独立助手产生提案、父任务按 ID 审阅和应用、文件在授权前保持原值、最终字节一致。修复任务由原始测试或独立评测器判分。

## Direct 双助手实测

每个正式版本各跑两次，使用同一提问、新工作区、新 SQLite 库和清空的两个模型槽。每一行计入父任务及所有助手。扣缓存用量等于输入加输出再减服务端上报的缓存输入。模型为本地 Qwen3-8B Q4_K_M，温度 0、seed 42。Direct 每个模型最多 10 步，每次最多输出 512 token。宿主启用 Seatbelt。每次只有模型调用工具，评测器只按预设路径处理两次落盘审批，再读取文件判分。[原始场景与验收程序](../2026-12-03-batch-artifact-review/run.sh) · [逐次完整记录](runs/direct)

| 版本 | 两个文件均正确并按 ID 审阅应用 | 模型调用 | 总 token | 扣缓存 token |
| --- | --- | ---: | ---: | ---: |
| [基线 1](runs/direct/before-01.json) | 通过 | 10 | 28,637 | 13,347 |
| [基线 2](runs/direct/before-02.json) | 两份都停在提案 | 8 | 19,101 | 12,648 |
| [交付版 1](runs/direct/delivery-01.json) | 通过 | 8 | 28,040 | 14,524 |
| [交付版 2](runs/direct/delivery-02.json) | 通过 | 8 | 28,032 | 14,520 |

在两边都成功的运行中，父任务仍用了 4 次调用，每位助手从 3 次降到 2 次。交付版每位助手直接取得已授权短文件的原文和版本，省掉一次模型往返。总 token 降约 2.1%，扣缓存用量增加约 8.8%。两次正式运行的通过数从 1/2 变为 2/2。这个样本不能确立整体成功率或整体 token 优势。第二次基线因提前结束而更省 token，保留在表内。

三次开发试跑也保留了完整记录。扩展工具后第一次成功交付用了 32,751 token。随后为获准编辑的助手附带短文件原文，单项最多 256 字节、每位助手最多 512 字节。一次运行中，父任务把工具名填入模板名，两个助手都未启动。修正模板显示后，另一轮父任务只要求“修改 alpha.conf”，省略目标值，助手将 2 改为 4，父任务审阅后仍然应用了错误提案。最后调整了委派字段指引和逐项核对要求。对较长文件保留按需读，实际落盘仍使用版本校验和审批。[工具扩展后的成功记录](runs/direct/expanded.json) · [模板错误](runs/direct/unknown-template.json) · [错误改值](runs/direct/missing-target.json)

## 固定审阅操作的 token

给两个助手各分配一个文件，每个文件的两处改动之间隔 100 行。成功条件为从工具结果中辨认四个新值。用真实审阅实现生成回执，交给同一 Qwen GGUF 的 `/tokenize` 逐段分词。基线先批量审阅两份 ID，再批量读取文件尾部；直接提供第二处的正确偏移，避免人为放大查找成本。新版一次批量审阅即可看到全部四处。工具参数与回执 JSON 合计从 **470 降至 235 token**。这里的 50% 对应固定工具交互，模型提示、推理和对话缓存计入上面的真实任务。[原始参数、回执及逐项计数](runs/review-token-counts.json) · [复现脚本](review-tokens.mjs)

## 历史失败任务

同一 Qwen 服务，CLI 每个 Agent 单次输出上限 4,096，运行最多 32 个模型步骤、180 秒。Flask 和 pytest 使用 SWE-bench Verified 固定基础版本、冻结公开测试和独立官方镜像。空提交由评分器直接判未解决；带补丁的中间版本实际进入镜像评分。Aider 使用固定的 Python tree-building 原题和原始测试文件中的 13 个用例，要求先委派两名只读助手。工作区和令牌计量与验收相互独立。[固定来源、模型摘要和各版本构建](sources.json) · [初次正反对照和官方评分口径](../2026-12-03-repair-feedback/README.md)

| 案例 | 模型请求（基线 → 交付） | 有回执的总 token | 有回执的扣缓存 token | 独立验收（基线 → 交付） |
| --- | ---: | ---: | ---: | --- |
| SWE-bench Verified · Flask 5014 | 32 → 13 | 159,369 → 99,329* | 8,734 → 16,152* | 空补丁 → 空补丁 |
| SWE-bench Verified · pytest 10081 | 32 → 15 | 96,728 → 44,461 | 5,082 → 3,963 | 空补丁 → 空补丁 |
| Aider · tree-building，双助手 | 26 → 25 | 170,089* → 111,141 | 15,318* → 18,230 | 语法错误 → 通过 7/13 |

星号表示计量不完整。Flask 交付版有 12/13 次请求返回用量，Aider 基线有 25/26 次。两次均保留可核实的小计，完整 token 总数未知。

Flask 的基线连续按字符读取了 28 次。交付版改为 4 次读文件和 8 次搜索，其中多次重复相同搜索，最后请求超过模型槽的上下文限制。pytest 基线 31 次搜索全部出错，实际参数把目录 `src` 放进了 `paths`。现在路径列表支持目录，与 `directory` 同时传入时取交集。交付版 11 次搜索都正常返回，但模型反复用内容搜索找一个文件名，11 次均无命中，最终提交为空。Aider 的基线创建了两个子任务，两者均因未知角色在首次推理前失败。交付版每位助手实际调用模型两次，父任务仍有五次补丁被拒绝，最终文件与题目初始版本相同，通过 7/13 个测试。三个案例均未达到各自的完整验收条件。

在加入目录参数修正前，pytest 的一次开发试跑生成了补丁，官方评分仍未解决。合并开发分支期间同步了另一个线程提交的角色验证、重复失败反馈和仓库验收代码。各次运行冻结的 CLI、模型调用、失败回执、提交摘要和实际补丁均独立保存，可分开观察工具改动和合并后行为。每个版本每个案例只运行一次。由于提前结束、缺失用量和机器并发负载，墙钟只作为原始观察值。[基线](runs/before) · [早期候选](runs/pilot) · [基础工具修正后](runs/after) · [合并后](runs/integrated) · [最终交付代码](runs/delivery)

## 工程复核与复现

新增回归覆盖 Unicode 和 CRLF 行页、已读范围、文件版本、授权内路径交集、大小和页界、重复锚点、竞争移动、私有新文件提案、稀疏 diff、相同快照搜索合并与独立取消、同步和异步委派角色、stdin 请求去重、真实 PTY 及 CLI 宿主意外退出。相同授权与参数的两次并发助手搜索在定向测试中只执行一次扫描，授权不同和后续新请求独立执行。真实修复样本未测得这项优化的独立 token 收益。[定向测试](../../test/foundation-tools.test.mjs) · [CLI 测试](../../test/cli.test.mjs) · [Direct 集成测试](../../../../tests/direct-harness.spec.ts)

在本次 macOS 主机上，通过 TypeScript 全项目类型检查、168 项独立 harness 测试、3,181 项仓库测试（另 4 项跳过）及 Node 22.19 最低支持版的安装包验证（7 项 CLI 用例）。两次实际交付均由本地 Qwen 调用 Direct。交互命令的程序测试同时验证了管道、真正的 PTY、退出码和已经写入的文件。

在本目录执行以下命令可离线复算模型用量、重新评分 Direct 轨迹并核对文件摘要。

```sh
python3 -B verify.py
shasum -a 256 -c SHA256SUMS
```

重新推理需从 [原数据准备脚本](../2026-12-03-repair-feedback/prepare.py) 取得相同的基础源码归档、实例清单和镜像，按 [本地模型运行说明](../../bench/README.md) 启动专用 Qwen 服务。每个对照臂单独检出并构建，使用空的 TRIAL 目录，各次都启用同一个公开测试命令。BENCH 指向 `6289454` 检出中的 `packages/harness/bench`。评分使用独立安装的 SWE-bench 3.0.10 Python 环境。

```sh
python3.12 -B rerun.py --bench "$BENCH" --state "$TRIAL" --inputs "$INPUTS" --cli "$CLI" --polyglot "$AIDER" --endpoint "$QWEN/v1" --docker-host "$DOCKER_HOST"
"$GRADER_PYTHON" -B score.py --state "$TRIAL" --inputs "$INPUTS" --label delivery --docker-host "$DOCKER_HOST"
python3.12 -B record.py "$TRIAL" delivery "$COMMIT" "$NEW_RECORD_DIR"
sh ../2026-12-03-batch-artifact-review/run.sh "$CHECKOUT" "$QWEN" "$NEW_DIRECT_JSON"
node review-tokens.mjs "$BEFORE_DIST" "$DELIVERY_DIST" "$QWEN" "$NEW_TOKEN_JSON"
```
