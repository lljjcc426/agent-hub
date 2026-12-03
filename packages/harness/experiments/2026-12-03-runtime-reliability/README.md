# 多 Agent harness 的委派恢复、失败反馈与仓库验收

在同一本地 Qwen3-8B 上，委派组严格通过从 1/4 提高到 3/4。两个新选的 SWE-bench Verified 实例前后均为 0/2。仓库验收拦下了一次公开测试通过、问题仍然存在的交卷。三组原定实验共 22 次原生 CLI 运行。针对重复失败另做 6 次独立复测，另存 2 次受 Docker 故障影响的 Aider 运行。每题每侧各取一次，表中耗时为各次 CLI 实际用时之和。

| 改动 | 严格通过（前 → 后） | 总耗时（秒） | 输入加输出 token | 有用量回执的调用（前 → 后） |
| --- | ---: | ---: | ---: | ---: |
| 委派角色与恢复 | 1/4 → 3/4 | 199.47 → 154.18 | ≥201,851 → 209,986 | 37/38 → 49/49 |
| 重复失败提示 | 2/3 → 2/3 | 46.36 → 74.78 | 103,445 → 117,395 | 37/37 → 37/37 |
| 仓库修复验收 | 2/4 → 2/4 | 74.20 → 87.29 | 243,984 → 294,617 | 63/63 → 73/73 |
| 重复失败后切换动作 | 2/3 → 2/3 | 50.32 → 147.94 | 117,395 → 115,038 | 37/37 → 29/29 |

严格通过要求 CLI 正常完成、实际调用了模型且独立判分通过。总 token 包含父子、重试和缓存输入。每次 HTTP 请求的缓存命中、输入与输出另行记录。第一组旧版 Aider 超时，缺最后一通请求的回执。该组旧版的总量为未知，表中给出观测下界。耗时包括运行内的公开测试和宿主行为检查，独立评分在计时结束后执行。本机有其他服务运行，单次墙钟时间会随负载变化。[汇总与逐例统计](summary.json) · [各版本和权重摘要](environment.json)

## 各项改动的结果

1. 同步和异步委派都在扣除子任务预算前整批验证角色，给出可用名称和默认助手用法。刻意首发错误角色的用例里，旧版创建 4 个子任务，实际推理 0 个。新版拒绝首批后创建 2 个子任务，两者都读到了各自文件并完成。该例从 12.20 秒、12,109 token 降至 9.08 秒、7,295 token。Aider 重跑中，两名助手的实际推理从 0 人增至 2 人，最终两侧都未通过。旧版修改后的代码通过 0/13，新版保留的初始代码通过 7/13。[角色恢复记录](runs/1/role-retry) · [Aider 保存的代码改动与逐项断言](runs/1/aider-team)
2. 每个任务按真实编辑锚点、文件版本和已确认的参数错误识别重复失败。控制题在触发提示前就修正了歧义。已知的 pytest-10081 中，错误搜索从 31 次变为 24 次，Qwen 收到 8 次提示，仍耗尽 32 步，未产生补丁。[首次前后对照](runs/2/pytest-dev__pytest-10081)
3. 宿主以同一 issue 行为检查观察初始和交卷时的工作树。原本满足需求且保持原状时，记录 `already-satisfied`。观察到工作树发生变化且检查从失败转为通过时，记录 `repaired`。在 Requests-1142 上，两侧的普通公开测试都通过。旧版输出仍需修改代码，但运行状态已经是 `completed`。新版要求继续修复，最后因步数用尽返回失败。新选的 pytest-5262 两侧也都未产出补丁。[Requests 运行](runs/3/psf__requests-1142) · [已满足需求的对照](runs/3/already-satisfied) · [普通测试与 issue 检查的对照](runs/3/unrelated-green)
4. 根据第二项的实际失败，另行登记了一轮相邻版本对照。第六次同类失败后，有其他获准动作时暂时停用原动作一轮。pytest-10081 的错误搜索从 24 次降至 6 次，模型随后读取了 11 次文件。它仍未生成补丁，最后一个模型响应输出了 4,096 token，适配器返回响应不完整。该题耗时从 39.25 秒增至 137.06 秒。普通分页和局部编辑两侧仍均通过。这是已知问题上的适应性复测。[补测登记](followup-plan.json) · [逐调用轨迹](runs/2b/pytest-dev__pytest-10081)

### 每个配对

| 阶段 | 样本 | 严格通过（前 → 后） | 秒（前 → 后） | token（前 → 后） |
| --- | --- | --- | ---: | ---: |
| 1 | [role-retry](runs/1/role-retry) | 失败 → 通过 | 12.20 → 9.08 | 12,109 → 7,295 |
| 1 | [aider-team](runs/1/aider-team) | 失败 → 失败 | 180.01 → 132.84 | ≥182,853 → 191,803 |
| 1 | [plain-single](runs/1/plain-single) | 通过 → 通过 | 3.55 → 3.52 | 3,690 → 3,690 |
| 1 | [team-default](runs/1/team-default) | 失败 → 通过 | 3.72 → 8.73 | 3,199 → 7,198 |
| 2 | [ambiguous-edit](runs/2/ambiguous-edit) | 通过 → 通过 | 12.63 → 13.36 | 4,019 → 4,019 |
| 2 | [pytest-dev__pytest-10081](runs/2/pytest-dev__pytest-10081) | 失败 → 失败 | 29.35 → 57.12 | 96,728 → 110,678 |
| 2 | [forward-pages](runs/2/forward-pages) | 通过 → 通过 | 4.38 → 4.29 | 2,698 → 2,698 |
| 3 | [already-satisfied](runs/3/already-satisfied) | 通过 → 通过 | 4.44 → 4.56 | 5,428 → 5,428 |
| 3 | [unrelated-green](runs/3/unrelated-green) | 通过 → 通过 | 8.33 → 8.27 | 7,528 → 7,528 |
| 3 | [psf__requests-1142](runs/3/psf__requests-1142) | 失败 → 失败 | 22.52 → 34.13 | 55,237 → 105,870 |
| 3 | [pytest-dev__pytest-5262](runs/3/pytest-dev__pytest-5262) | 失败 → 失败 | 38.91 → 40.34 | 175,791 → 175,791 |
| 2b | [ambiguous-edit](runs/2b/ambiguous-edit) | 通过 → 通过 | 6.75 → 6.61 | 4,019 → 4,019 |
| 2b | [pytest-dev__pytest-10081](runs/2b/pytest-dev__pytest-10081) | 失败 → 失败 | 39.25 → 137.06 | 110,678 → 108,321 |
| 2b | [forward-pages](runs/2b/forward-pages) | 通过 → 通过 | 4.32 → 4.27 | 2,698 → 2,698 |

## 判分、异常和评审

- 题目、步数、时限及新题选择规则在首项改动前登记。两道新题来自不同仓库，按实例 ID 排序排除已用样本。模型只获得公开 issue、基础源码和获准的测试。验收探针依据公开问题构造，测试前在基础树和参考修复上分别校准。参考补丁和官方评分测试始终保存在宿主侧。[原始计划](plan.json) · [探针与回归检查结果](checks.json)
- SWE-bench 使用 3.0.10 官方评估器和以 digest 固定的原始镜像。三组参考补丁均通过，无关改动负对照均失败。此次所有 SWE 提交为空。评分器把空提交标为 unresolved 后，又在每个相同的提交树上实际执行了官方回归脚本。三个实例各有 1 项必须由失败转为通过的测试，实际都仍失败。原本通过的测试在 Requests-1142、pytest-10081、pytest-5262 分别保持 5/5、63/63、108/108。[逐测试回执](controls) · [SWE-bench 官方评估器](https://github.com/SWE-bench/SWE-bench) · [Verified 数据](https://huggingface.co/datasets/princeton-nlp/SWE-bench_Verified)
- Aider 首次配对期间 Docker 引擎停止，公开测试超时。这两次保留在事故目录。恢复引擎、确认同一镜像可运行后，重跑了完整 Aider 配对，主表采用重跑结果。另一项基础树预检发现 pytest-5262 镜像的本地解包文件为零字节。重新拉取同一 digest 后，基础树复现失败、参考修复复现通过，随后才开始这道题的模型计时。[原始事故回执](incidents/aider-team) · [Aider 原题和公开测试](https://github.com/Aider-AI/polyglot-benchmark/tree/7e0611e77b54e2dea774cdc0aa00cf9f7ed6144f/python/exercises/practice/tree-building)
- 分页首轮的初版判分按并发文件读取的完成顺序计分，曾把新版误记为失败。两侧的模型调用顺序都是 0、64、128，并且读到了全部三个标记，最终答案顺序也都正确。已以持久化模型调用和对应的真实回执重新判分，单次记录里同时保留初判和复核值。[分页原始计量和判分勘误](runs/2/forward-pages)
- 每项先 review，再启动冻结构建的模型对照。评审覆盖委派失败后的恢复与预算、并发回执与合法分页、宿主探针退出状态与初始脏工作树，以及恢复时临时停用动作的期限。四轮各自通过 146、149、155、158 个 SDK 测试。对五个源码提交从空构建目录重建后，分发目录 SHA-256 全部匹配。最终 npm 包在 Node 22.19.0 新项目安装后通过 5 个 CLI 用例。[测试与重建摘要](checks.json)

## 复核与重跑

从本目录复算逐次 HTTP 用量、严格通过率和配对总计，并校验归档。

```sh
python3 -B score.py --verify
shasum -a 256 -c SHA256SUMS
```

复跑需要仓库检出、本地 Qwen3-8B-Q4_K_M、Node 24.15.0、Docker 和包含 pyarrow、docker、swebench==3.0.10 的独立 Python 环境。Aider 的本地判分器使用 macOS 的 sandbox-exec。将 VERIFIED_PARQUET、TRIAL_DIR、REPO、AIDER、DOCKER_HOST 设置成各自路径或套接字。模型服务使用 2 个槽、每槽上下文 16,384、温度 0、种子 42、关闭思考，每轮先清除两个槽。每次试验上限 180 秒、32 个共享模型步，每次响应最多输出 4,096 token。[模型服务启动命令](../../bench/README.md) · [权重与源码构建摘要](environment.json)

```sh
python -B prepare.py --dataset "$VERIFIED_PARQUET" --state "$TRIAL_DIR" --repo "$REPO"
for stage in 1 2 3 2b; do
  before=$(python -c 'import json,sys;print(json.load(open("environment.json"))["pairs"][sys.argv[1]][0])' "$stage")
  after=$(python -c 'import json,sys;print(json.load(open("environment.json"))["pairs"][sys.argv[1]][1])' "$stage")
  python -B run.py --state "$TRIAL_DIR" --stage "$stage" --before "$before" --after "$after" \
    --polyglot "$AIDER" --docker-host "$DOCKER_HOST"
done
```

为三个实例预拉取 environment.json 指定的 linux/amd64 镜像，同时预拉取 run.py 中 Aider 所用的固定 Python 镜像。正式评分时，使用 bench/score_swe.py 的 `--controls` 和普通提交模式分别生成参考、负对照和候选结果。第 2b 组使用独立的 submissions-2b 和 scored-2b 目录。随后运行 exact_trees.py，在空提交的基础树上执行评分脚本。collect.py 导出逐调用计量、子任务参与、补丁与独立判分。完整命令见下方脚本。[官方评分与导出命令](grade.sh)
