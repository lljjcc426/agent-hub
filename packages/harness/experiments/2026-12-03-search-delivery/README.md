# 独立 harness 的搜索恢复与团队编辑交付

本实验在 TypeScript 独立 CLI 上分别测量两项改动。预注册提交 `a2478f0` 固定了题目、模型、预算、重复次数和评分标准。两项改动各自使用其冻结父版本重新运行同一组任务。[预注册方案](plan.json) · [构建、依赖和镜像摘要](sources.json)

## 168 次本地 Qwen 实测

单 Agent 的跨轮重复空搜索从 54 次降到 18 次，解决的题数保持为零。团队在最终版本通过 1/21 次，成功的是留出题 pytest-6202。其余六道题在所有版本和模式下均未完全通过。编辑交付候选版的 42 次试次中，模型遇到可选编辑范围 0 次，主动读完助手报告 0 次。这一场成功无法归因于新的编辑回执。相同的中间版本 `f7fb31e` 在两阶段分别重新运行，团队成绩分别是 1/21 和 0/21。[逐次结果](trials.csv) · [模型在提示后的实际动作](diagnostics.json)

每组每个版本为七题各三次。留出题占其中 12 次。耗时列给出每组全部 21 次的中位数，token 列给出同题同轮、前后均取得完整计量的子集内两侧各自的中位数。

| 改动 | 模式 | 完整通过，前 → 后 | 其中留出题，前 → 后 | 耗时中位数（秒） | token 中位数 | 完整 token 配对 |
| --- | --- | --- | --- | --- | --- | --- |
| 重复空搜索 | 单 Agent | 0/21 → 0/21 | 0/12 → 0/12 | 20.0 → 17.4 | 28,488 → 25,196 | 18/21 |
| 重复空搜索 | 团队 | 2/21 → 1/21 | 2/12 → 1/12 | 41.6 → 46.6 | 51,044 → 46,109 | 14/21 |
| 编辑交付 | 单 Agent | 0/21 → 0/21 | 0/12 → 0/12 | 19.6 → 19.5 | 25,196 → 25,196 | 18/21 |
| 编辑交付 | 团队 | 0/21 → 1/21 | 0/12 → 1/12 | 39.8 → 46.6 | 46,120 → 46,136 | 13/21 |

先算每对的差、再取中位数，表中四行的 token 变化分别为 0、−356、0、+554。搜索阶段单 Agent 两组实际记录的总消耗下界分别为 797,211 和 1,227,107 token，少数高消耗试次会影响总量。全实验 2,323 个 HTTP 模型请求中有 2,287 个取得完整用量，合计观测到 11,726,092 个输入加输出 token。缓存命中的输入已计入其中。[分组汇总与配对差值](summary.json)

最终版本在同题同轮、相同总预算下，团队比单 Agent 的耗时差中位数为 +18.19 秒（21 对），token 差中位数为 +13,170（13 对）。团队 21 次中，两名助手都实际发起模型调用的有 12 次，一名助手调用的有 3 次，零名助手调用的有 6 次。团队 20/21 次未提交补丁，单 Agent 为 18/21。[逐题耗时及 token](case-pairs.csv) · [逐次角色与工具回执](runs)

| 题目 | 搜索改动，单 Agent | 搜索改动，团队 | 交付改动，单 Agent | 交付改动，团队 |
| --- | --- | --- | --- | --- |
| Flask-5014 | 0 → 0 | 0 → 0 | 0 → 0 | 0 → 0 |
| pytest-10081 | 0 → 0 | 0 → 0 | 0 → 0 | 0 → 0 |
| Aider tree-building | 0 → 0 | 0 → 0 | 0 → 0 | 0 → 0 |
| Requests-1921（留出） | 0 → 0 | 0 → 0 | 0 → 0 | 0 → 0 |
| Requests-2931（留出） | 0 → 0 | 0 → 0 | 0 → 0 | 0 → 0 |
| pytest-6202（留出） | 0 → 0 | 2 → 1 | 0 → 0 | 0 → 1 |
| pytest-7571（留出） | 0 → 0 | 0 → 0 | 0 → 0 | 0 → 0 |

每格显示独立评分完整通过的次数，两侧的分母均为 3。六道 SWE 题的参考补丁均通过官方清单，未修改源码均未解决。Aider 参考实现通过 13/13，未修改源码通过 7/13。Requests 的两道历史题分别补齐了外部 HTTP 服务和超时测试所需的网络条件。参考、起始和候选补丁共享同一套评分环境。[对照回执](controls) · [网络与评分环境记录](incidents/README.md)

## 两项改动

1. 搜索恢复比较 `b39d0d9` 和 `f7fb31e`。当同一 Agent 两次用相同查询在相同范围读到相同文件版本、第一页均无结果时，运行时指出已经使用的内容搜索范围，建议按文件名列举路径或更换源码线索。文件版本、查询、搜索范围、正则模式和分页均有独立处理。子任务单独计数。判重依据来自本次扫描读到的修订号和遍历顺序。显式路径列表重排后可能重新计数，模型收到的消息只携带下一步需要的信息。
2. 编辑交付比较 `f7fb31e` 和 `11b35f6`。遇到重复锚点时，回执提供最多两个已校验、能单独选中一次出现的行范围，并标明失败编辑在批次中的位置。模型选择后才重新提交原子批次。同一行里重复且用行范围无法区分时，回执保留源码片段。若当前任务收到过助手报告的预览，且助手拿到的文件路径和修订号均匹配，回执还提供继续读取这份报告的参数。

Aider 旧交付版的两名助手都读到了分配的文件。主 Agent 已运行公开测试，并在同一份源码上连续五次提交包含重复锚点的编辑。锚点位于第 29 和 34 行，第一次是批次中的第三项，后四次是第一项。五次均在写入前整体拒绝。在保留 Qwen 原始替换文本的离线重放中，第一次的两种行选择都产生 Python 语法错误。后四次选择第 29 行时产生语法错误，选择第 34 行时与另一项编辑重叠。该记录分别解释了运行时拒绝的原因以及模型补丁自身的问题。[原始编辑与十种诊断重放](aider-rejections.json) · [历史运行记录](../2026-12-03-foundation-tools/runs/delivery/tree-building-team.json)

在搜索阶段的 84 次运行中，单 Agent 跨轮重复空搜索从 54 次降至 18 次。候选版发出 12 条提示，都有后续模型回复，其中 3 条的下一轮仍包含同一搜索。pytest-10081 的三个重复中，Qwen 在搜索文件名得到提示后都改用了文件列表工具。团队组的跨轮重复空搜索从 4 次降至 0 次，候选版该组未触发提示，单凭这组差值无法归因。四道留出题中，团队在 pytest-6202 的通过数从 2/3 变为 1/3，两版产出的正确补丁内容相同。[逐次搜索与交付诊断](diagnostics.json)

编辑交付阶段重跑 Aider 时，团队两版各三次都保留了起始文件，通过 7/13 个原题测试。六次都有两名助手实际推理，六次都在发出第一条编辑调用之前结束。改前有一次耗尽 token 预算、两次模型 API 返回 HTTP 400，改后对应两次和一次。因此，这六次没有触发可选行范围或报告回读。单 Agent 改前三次通过的测试数为 8、7、7，改后为 7、7、7。[Aider 原生试次](runs/edit-delivery/tree-building) · [逐次退出原因](diagnostics.json)

后续复核查明，三次预算退出时仍有余额，但低于下一次调用的 20,480 token 预留额。另外三次 HTTP 400 均在原 Qwen 服务上复现，输入超过了单槽的 16,384 token。六次运行中，主 Agent 收到助手报告后共执行 75 次搜索，66 次有命中。[首次编辑前的诊断报告](aider-first-write/REPORT.md) · [132 条逐请求记录](aider-first-write/turns.csv)

## 实验与复核

Flask-5014、pytest-10081、Aider Python tree-building 用于复测既有失败。四道留出题在本轮实施前按公开题意选定。每阶段、每道题、每种模式、每个版本均运行三次，预注册的 168 个 CLI 试次全部完成。单 Agent 和团队每次运行的上限均为 32 个模型步、160,000 个输入加输出 token、180 秒期限和每次输出 4,096 token。团队父子共用整次运行的预算，并发子任务预留用量同样占用总额。团队可委派两名助手，提示要求分别做两项只读调查。模型使用同一 Qwen3-8B Q4_K_M 权重、温度 0、种子 42 和两个 16,384 token 的槽，试次之间清空推理缓存。每道题同一重复内轮换模式和版本顺序。两种模式的任务内容相同，团队额外获得通用委派说明。

搜索改动 review 后通过 178/178 项 SDK 测试，编辑交付改动通过 182/182 项。合入同期开发分支后，SDK 源码、测试和锁文件与冻结的交付候选一致，重新运行通过 182/182，打包安装测试通过 7/7。四个留出题标识在冻结基线的独立 harness 中均未出现，运行时改动中也没有评测题标识。评测在共享主机上串行进行，主机负载和其他推理进程数有变化。[逐项 review](review.json) · [主机采样](host-samples.csv)

SWE 公开测试使用基础仓库中原有的测试，最终工作树由独立的官方评分器按 FAIL_TO_PASS 与 PASS_TO_PASS 判分。参考补丁必须解决问题，未修改源码的对照必须失败。空补丁计为未解决。相同题目、同一基础版本、相同补丁字节复用一次独立判分，模型执行与计时每次重做。Aider 独立运行固定版本的原题 13 个测试。[SWE-bench 官方评分程序](https://github.com/SWE-bench/SWE-bench) · [Verified 数据](https://huggingface.co/datasets/princeton-nlp/SWE-bench_Verified) · [Aider 原题](https://github.com/Aider-AI/polyglot-benchmark/tree/7e0611e77b54e2dea774cdc0aa00cf9f7ed6144f/python/exercises/practice/tree-building)

耗时按原生 CLI 启动到退出计算，包含 Agent 调用的公开测试。官方评分在计时之外。token 统计汇集父子 Agent 的 HTTP 请求，保存输入、输出与缓存输入。缺回执的总量按观测下界列出。配对 token 差值只使用双方都有完整回执的试次。相同权重与种子下的重复结果可能高度相关，四道留出题的结果只描述这个样本。[实验环境事件](incidents/README.md)

使用同一口径回看两个版本的搜索时，按 Agent、查询、正则模式、目录和路径集合匹配。只计第一页读到底且零命中、其间该 Agent 没有成功写入的查询。同一模型回复发出的并列调用与模型下一轮见到零命中后再搜分别计数。编辑诊断同时记录实际返回的行范围和该 Agent 后来在同一文件版本上重试相同锚点时选择的范围。CLI 的退出原因取自终态或外部截止时间。[诊断程序](diagnose.py)

## 复现

在新检出的本目录运行以下命令，用 Python 标准库从逐次回执、补丁、官方判分及工具事件重建表格，再校验与发布数据逐字节一致。工具事件保留模型轮次、动作、匹配范围和退出原因。编辑锚点用 SHA-256 标识，可检查重试是否选中了同一锚点。公开错误回执中的临时工作区用项目相对路径表示。完整 SQLite、WAL 和进程输出另存于本次实测主机。[收录的诊断事件](diagnostic-events.jsonl.gz) · [文件摘要](SHA256SUMS)

```sh
python3 -B summarize.py
python3 -B diagnose.py
shasum -a 256 -c SHA256SUMS
```

重跑模型需要 Node 24.15、Python 3.12、macOS 本地隔离判分程序、Docker、同一 llama.cpp 服务，在独立 Python 环境中安装 `swebench==3.0.10` 和 PyArrow。将本目录赋给 `EXP`、仓库根目录赋给 `REPO`，用 `npm ci --prefix "$REPO/packages/harness"` 安装锁定依赖。`VERIFIED_PARQUET` 指向与预注册摘要一致的数据文件，`AIDER` 指向上述固定提交的原题仓库，`TRIAL_DIR` 和 `NEW_RESULTS` 分别指向新的工作目录和结果目录。导出 `DOCKER_HOST` 指向实验专用的 Docker 引擎。下列 Docker 网络为 Requests 原有测试提供 HTTP 服务和未被分配的超时测试地址。[固定 Qwen 权重](https://huggingface.co/Qwen/Qwen3-8B-GGUF/blob/7c41481f57cb95916b40956ab2f0b139b296d974/Qwen3-8B-Q4_K_M.gguf) · [llama.cpp 启动参数](../../bench/README.md)

```sh
python -B "$EXP/prepare.py" --dataset "$VERIFIED_PARQUET" --state "$TRIAL_DIR/inputs" --pull
TIMEOUT_NETWORK=$(docker network create --driver bridge --subnet 10.255.255.0/24 --gateway 10.255.255.254 --ip-range 10.255.255.128/25 harness-eval-timeout)
docker pull --platform linux/amd64 kennethreitz/httpbin@sha256:599fe5e5073102dbb0ee3dbb65f049dab44fa9fc251f6835c9990f8fb196a72b
python -B "$EXP/httpbin_fixture.py" --image "swebench/sweb.eval.x86_64.psf_1776_requests-1921@sha256:2ee0a4c706f04d2926a1622ec51b53d4ce6010b80d3ee10d414ea2a276c26cc9" --trust-path /testbed/requests/cacert.pem --output "$TRIAL_DIR/inputs/psf__requests-1921.httpbin.json"
for rev in b39d0d905a107651901c4713a9d49f0b14f4463a f7fb31e3bcee08eea9446831dcee52e0fc6d692f 11b35f61e4dd1a0aa8f293cf23cdf199c0c20ec5
do
  python -B "$EXP/freeze.py" "$REPO" "$TRIAL_DIR" "$rev"
done
python -B "$EXP/run.py" --state "$TRIAL_DIR" --polyglot "$AIDER" --docker-host "$DOCKER_HOST" --preflight --output "$NEW_RESULTS"
python -B "$EXP/grade.py" --state "$TRIAL_DIR" --controls --output "$NEW_RESULTS"
for STAGE in empty-search edit-delivery
do
  if [ "$STAGE" = empty-search ]; then
    BEFORE_BUILD=b39d0d905a107651901c4713a9d49f0b14f4463a
    AFTER_BUILD=f7fb31e3bcee08eea9446831dcee52e0fc6d692f
  else
    BEFORE_BUILD=f7fb31e3bcee08eea9446831dcee52e0fc6d692f
    AFTER_BUILD=11b35f61e4dd1a0aa8f293cf23cdf199c0c20ec5
  fi
  for TRIAL_CASE in tree-building pallets__flask-5014 pytest-dev__pytest-10081 psf__requests-1921 psf__requests-2931 pytest-dev__pytest-6202 pytest-dev__pytest-7571
  do
    python -B "$EXP/run.py" --state "$TRIAL_DIR" --polyglot "$AIDER" --docker-host "$DOCKER_HOST" --stage "$STAGE" --case "$TRIAL_CASE" --before "$BEFORE_BUILD" --after "$AFTER_BUILD" --output "$NEW_RESULTS"
    if [ "$TRIAL_CASE" != tree-building ]; then
      python -B "$EXP/grade.py" --state "$TRIAL_DIR" --case "$TRIAL_CASE" --output "$NEW_RESULTS"
    fi
  done
done
python -B "$EXP/summarize.py" --output "$NEW_RESULTS"
python -B "$EXP/diagnose.py" --raw "$TRIAL_DIR/raw" --output "$NEW_RESULTS"
python -B "$EXP/httpbin_fixture.py" stop "$TRIAL_DIR/inputs/psf__requests-1921.httpbin.json"
docker network rm "$TIMEOUT_NETWORK"
```

上例预取六个官方镜像。此次实测使用 `prepare.py` 先准备所有源码和镜像摘要，再按同一题序逐个拉取镜像。在该题的预检、对照和候选判分完成后，实验专用引擎释放该镜像。每个题组启动时检查两个构建的摘要。镜像传输和外部判分在 CLI 耗时统计之外。
