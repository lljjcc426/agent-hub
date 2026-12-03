# 空搜索与双助手事实汇总的可行性试验

在真实 pytest 修复中，两种空搜索提示都没有帮 Qwen 提交补丁。另一个较窄的场景有收益。两个助手已经取得完整的搜索回执时，宿主核对文件版本、直接合并事实，省去一次父模型调用。两轮团队总 token 都减少约 34.7%，全部路径、归属和行号均正确。原型只在本实验目录启用。[一阶段登记](PLAN.md) · [二阶段登记](followup/PLAN.md) · [逐次答案和评分](summary.json) · [逐请求账本](runs/)

## 空正文搜索

此前真实运行中出现过反复用 issue 中示例文件名搜正文的情况。A 组使用冻结的原生 harness。B 组在同一角色、范围和可读文件版本上重复搜空时给提示。C 组在完整的首次零命中页上，为形似文件名的字面量补充本次成功读取范围内的同名文件数和最多三个路径。两组各自和 A 比较。[冻结清单](frozen.json) · [B 组代码](repeat.patch) · [C 组代码](evidence.patch)

| pytest 场景 | 原版 A | 重复提示 B | 同名路径 C |
| --- | ---: | ---: | ---: |
| SWE-bench Verified 10081，自由修复总 token | 49,959 | 48,510 | 48,417 |
| 自由修复，完整零命中搜索次数 | 8 | 10 | 11 |
| 自由修复，模型请求 / 补丁字节 | 15 / 0 | 15 / 0 | 15 / 0 |
| 四文件核查，单 Agent 两轮总 token | 2,176 / 2,176 | 2,176 / 2,176 | 2,176 / 2,176 |
| 同一核查，双助手加父 Agent 两轮总 token | 6,299 / 6,299 | 6,294 / 6,291 | 6,345 / 6,345 |

自由修复沿用公开 issue，各组在干净的完整仓库自由读写。三组都耗尽 15 步，工作树 diff 均为空，按未解决计。该实例以往的官方评估回执显示原树失败、参考补丁通过，本次没有重跑官方容器。自然运行中 B 没有向模型展示重复提示。C 实际展示的 10 条同名提示全部对应 Python 符号 `unittest.TestCase`。两个候选的总 token 分别低 2.90%、3.09%，空搜索反而更多。[官方正反对照](../2026-12-03-repair-feedback/controls/swe.json) · [修复基线](runs/issue-base-1.json) · [C 组轨迹](runs/issue-evidence-1.json)

四文件核查分别覆盖仅有同名路径、仅有正文引用、两者皆有、两者皆无。单 Agent 六次都提交了带末尾斜杠的目录，收到参数错误后宣称文件不可访问。双助手六次均找对了路径和行号，但在要求的引用字符串后附加了源码片段，严格格式六次均失败。C 每轮多用 46 个 token。判分器同时保留严格格式分，以及允许附加真实原行片段时的事实分。[最终答案和两种评分](summary.json) · [独立真值](truth.json)

另用 17 项工具对照检查正命中、正则、翻页、二进制文件、权限范围、目录交集、输出截断和错误。被测原字段和错误均与基线一致。使用五次脚本调用核对实际送入模型的投影，B 只在同一范围第二次搜空时出提示。这些机制检查没有进行模型推理。[工具对照](controls.json) · [模型可见回执](delivery.json)

### 这次长任务的输入花在哪里

原版自由修复有 49,369 个输入、590 个输出，其中 45,148 个输入被服务端计作缓存读。下面用同一 Qwen 分词器核算实际请求各部分的累计暴露。文件列表比正文搜索返回多占了 6,599 个 token。[逐请求来源与摘要](runs/issue-base-1.json)

| 输入来源 | 累计片段 token | 其中首次以后的重复暴露 |
| --- | ---: | ---: |
| 工具定义 | 13,245 | 12,362 |
| 原始用户任务 | 11,310 | 10,556 |
| 文件列表回执 | 8,736 | 7,800 |
| 历史工具调用参数及标识 | 7,304 | 6,314 |
| 正文搜索回执 | 2,137 | 1,901 |

按源计量采用消息正文和紧凑 JSON，保留角色、片段摘要及其进入的每次请求。分词边界和聊天模板产生的有符号差额单列，此例为 3,383。端到端数字使用 provider 的全部输入和输出，与原生 SQLite 的角色账本逐笔核对。缓存读属于输入的一部分。这是一道修复题的分布。[计量实现](score.py)

## 复用助手已经取得的工具回执

一阶段暴露引用格式失真后，先写下二阶段协议，再在没有参加一阶段的 Flask 源码上运行。两个只读助手分工核查四个字面量。宿主固定初始派发，助手各自调用真实 Qwen，自己选择工具并生成报告。两组都保留这四次助手推理。普通组用父模型汇总。归并组在最后一步读取任务日志中的授权快照、成功搜索回执和原调用参数，再将同名路径与正文引用分别归入对应字面量。判分器独立读取冻结源码并逐行扫描。[Flask 源码](https://github.com/pallets/flask/tree/7ee9ceb71e868944a46e1ff00b506772a53a4f1d) · [归并代码](followup/receipts.mjs) · [源码真值](truth.json)

| 复核版 | 普通父模型总 token | 回执归并总 token | 减少 | 严格判分（普通 / 归并） |
| --- | ---: | ---: | ---: | --- |
| 第一轮 | 5,949 | 3,883 | 34.73% | 错 / 全对 |
| 第二轮，反序 | 5,947 | 3,883 | 34.71% | 错 / 全对 |

普通组共 5 次模型请求，归并组共 4 次。两边助手均为 3,449 输入和 434 输出。第一轮省下的是父模型的 1,888 输入和 178 输出。普通组把 `logging.py` 第 21、45、64 行错误归到了 `signals.py`，还把没有同名文件的 `flask.log` 填成 `src/flask/logging.py`。归并组两轮的四个字面量、全部同名路径、五条正文引用均与源码相符。[普通组账本](runs/reviewed-flask-model-1.json) · [归并组账本](runs/reviewed-flask-receipts-1.json)

归并条件要求两个任务都完成，回执属于本轮对应角色和尝试，两个授权快照路径与版本相同，字面量搜索覆盖全部授权路径，结果无下一页和不可读项，命中行对应授权版本。归并从快照得出路径，从正文命中得出行号。它适合格式明确的逐项并集。需要解释代码、权衡证据或提出修复时，仍需模型判断。[21 项正反对照](followup/controls.json)

复核时发现助手可能捕获不同版本，补充了跨快照一致性、完成态和结果形状检查，随后用真实模型重跑整个 Flask 对照。两版各做一次隐去 `routes.py` 回执的挑战，均回退至父模型，恢复为 5 次请求。回退后的最终事实仍然错误。首次实验、复核后重跑及失败样本全部保留。[复核差异](followup/review.patch) · [回退账本](runs/reviewed-flask-withhold-1.json)

同题还有一个更简单的基线。若文件、字面量和输出格式在任务开始时就已给齐，直接执行一次授权快照和四次搜索也能全部答对，使用 **0 个模型 token**。这里测得的协作收益适用于助手已经因其他工作取得证据、又需要交接这些事实的场景。样本为一个本地模型、一道留出的事实核查题和两个顺序交换的重复。[直接工具实跑](followup/direct.json)

## 复核与复跑

归档包含 25 次真实运行、133 次模型请求，合计 236,373 输入和 12,669 输出。逐轮记录包括模型角色、请求用量、缓存、耗时、最终答案、分数、来源摘要及调用参数。本机绝对路径等原始内容只保存在独立运行目录。共享机器负载会影响耗时。三份构建均从冻结基线和归档补丁重新编译，并逐份验证完整 dist 摘要。[冻结环境](frozen.json) · [原始用量账本](runs/)

```sh
shasum -a 256 -c SHA256SUMS
python3.12 -B verify.py
node followup/control.mjs followup/fixture.json truth.json /tmp/roppo-search-controls.json
```

实际重跑需要 Node 24.15.0、Python 3.12、锁定的仓库依赖、Qwen GGUF 和独占本地 llama-server。下方 `data_dir` 指向已准备好两份源码归档和 instances.json 的宿主目录；`model_file` 为权重。模型只看到每组的干净源码和公开题面。[数据准备程序](../2026-12-03-repair-feedback/prepare.py) · [公开数据锁定清单](../2026-12-03-repair-feedback/sources/plan.json)

```sh
set -e
trial=$(mktemp -d)
mkdir "$trial/slots"
python3.12 -B build.py "$trial/builds"
if lsof -nP -iTCP:19379 -sTCP:LISTEN >/dev/null; then exit 1; fi
llama-server --model "$model_file" --alias qwen3-8b --host 127.0.0.1 --port 19379 \
  --ctx-size 32768 --parallel 2 --temp 0 --seed 42 --jinja --reasoning off \
  --cache-ram 0 --metrics --slot-save-path "$trial/slots" >"$trial/model.log" 2>&1 &
model_pid=$!
trap 'kill "$model_pid" 2>/dev/null || true' EXIT
endpoint=http://127.0.0.1:19379
base="$trial/builds/base/packages/harness"
repeat="$trial/builds/repeat/packages/harness"
evidence="$trial/builds/evidence/packages/harness"
until curl -fsS "$endpoint/health" >/dev/null; do kill -0 "$model_pid" || exit 1; sleep 1; done

for suite in issue audit; do
  python3.12 -B run.py --suite "$suite" --endpoint "$endpoint" --out "$trial/trials" \
    --archive "$data_dir/pytest-dev__pytest-10081.tar.gz" --instances "$data_dir/instances.json" \
    --base "$base" --repeat "$repeat" --evidence "$evidence"
done
python3.12 -B followup/run.py --endpoint "$endpoint" --out "$trial/trials" \
  --archive "$data_dir/pallets__flask-5014.tar.gz" --base "$base"
mkdir "$trial/export"
python3.12 -B score.py "$trial/trials" "$trial/export/runs" --endpoint "$endpoint"
```

上述命令运行一阶段及最终归并版本。复现首次 Flask 实验时，可在另一份实验目录副本中逆向应用 `followup/review.patch`，使用独立输出目录，并用 `score.py --reviewed` 添入第二批结果。每次运行前重置两个专用推理槽，运行内部保留自然缓存。各次实跑使用新目录。
