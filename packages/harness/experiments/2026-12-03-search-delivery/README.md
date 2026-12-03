# 独立 harness 的搜索恢复与团队编辑交付

本实验在 TypeScript 独立 CLI 上分别测量两项改动。预注册提交 `a2478f0` 固定了题目、模型、预算、重复次数和评分标准。两项改动各自使用其冻结父版本重新运行同一组任务。[预注册方案](plan.json) · [构建、依赖和镜像摘要](sources.json)

## 两项改动

1. 搜索恢复比较 `b39d0d9` 和 `f7fb31e`。当同一 Agent 两次用相同查询在相同范围读到相同文件版本、第一页均无结果时，运行时指出已经使用的内容搜索范围，建议按文件名列举路径或更换源码线索。文件版本、查询、搜索范围、正则模式和分页均有独立处理。子任务单独计数。判重依据来自本次扫描读到的修订号和遍历顺序。显式路径列表重排后可能重新计数，模型收到的消息只携带下一步需要的信息。
2. 编辑交付比较 `f7fb31e` 和 `11b35f6`。遇到重复锚点时，回执提供最多两个已校验、能单独选中一次出现的行范围，并标明失败编辑在批次中的位置。模型选择后才重新提交原子批次。同一行里重复且用行范围无法区分时，回执保留源码片段。若当前任务收到过助手报告的预览，且助手拿到的文件路径和修订号均匹配，回执还提供继续读取这份报告的参数。

Aider 旧交付版的两名助手都读到了分配的文件。主 Agent 已运行公开测试，并在同一份源码上连续五次提交包含重复锚点的编辑。锚点位于第 29 和 34 行，第一次是批次中的第三项，后四次是第一项。五次均在写入前整体拒绝。在保留 Qwen 原始替换文本的离线重放中，第一次的两种行选择都产生 Python 语法错误。后四次选择第 29 行时产生语法错误，选择第 34 行时与另一项编辑重叠。该记录分别解释了运行时拒绝的原因以及模型补丁自身的问题。[原始编辑与十种诊断重放](aider-rejections.json) · [历史运行记录](../2026-12-03-foundation-tools/runs/delivery/tree-building-team.json)

## 实验与复核

Flask-5014、pytest-10081、Aider Python tree-building 用于复测既有失败。四道留出题在本轮实施前按公开题意选定。每阶段、每道题、每种模式、每个版本均运行三次，共 168 个计划内 CLI 试次。单人模式和双助手模式共享整次运行的 32 个模型步、160,000 个输入加输出 token、180 秒期限和每次输出 4,096 token 的上限。并发子任务预留用量同样占用总预算。团队模式给予两名助手的委派额度并请求两项只读调查，记录实际进行了模型推理的助手人数。模型使用同一 Qwen3-8B Q4_K_M 权重、温度 0、种子 42 和两个 16,384 token 的槽，试次之间清空推理缓存。每道题同一重复内轮换模式和版本顺序。单人与团队的任务内容相同，团队额外获得通用委派说明。

SWE 公开测试使用基础仓库中原有的测试，最终工作树由独立的官方评分器按 FAIL_TO_PASS 与 PASS_TO_PASS 判分。参考补丁必须解决问题，未修改源码的对照必须失败。空补丁计为未解决。相同题目、同一基础版本、相同补丁字节复用一次独立判分，模型执行与计时每次重做。Aider 独立运行固定版本的原题 13 个测试。[SWE-bench 官方评分程序](https://github.com/SWE-bench/SWE-bench) · [Verified 数据](https://huggingface.co/datasets/princeton-nlp/SWE-bench_Verified) · [Aider 原题](https://github.com/Aider-AI/polyglot-benchmark/tree/7e0611e77b54e2dea774cdc0aa00cf9f7ed6144f/python/exercises/practice/tree-building)

耗时按原生 CLI 启动到退出计算，包含 Agent 调用的公开测试。官方评分在计时之外。token 统计汇集父子 Agent 的 HTTP 请求，保存输入、输出与缓存输入。缺回执的总量按观测下界列出。配对 token 差值只使用双方都有完整回执的试次。相同权重与种子下的重复结果可能高度相关，四道留出题的结果只描述这个样本。[实验环境事件](incidents/README.md)

使用同一口径回看两个版本的搜索时，按 Agent、查询、正则模式、目录和路径集合匹配。只计第一页读到底且零命中、其间该 Agent 没有成功写入的查询。同一模型回复发出的并列调用与模型下一轮见到零命中后再搜分别计数。编辑诊断同时记录实际返回的行范围和该 Agent 后来在同一文件版本上重试相同锚点时选择的范围。CLI 的退出原因取自终态或外部截止时间。[诊断程序](diagnose.py)

## 复现

在本目录运行 `python3 -B summarize.py`，可以用标准库从已归档的逐次记录、补丁和官方判分重建通过率、耗时与 token 表。重新运行模型时，按下面的步骤准备环境。

需要 Node 24.15、Python 3.12、macOS 本地隔离判分程序、Docker、同一 llama.cpp 服务，在独立 Python 环境中安装 `swebench==3.0.10` 和 PyArrow。将本目录赋给 `EXP`、仓库根目录赋给 `REPO`，`DOCKER_HOST` 指向实验专用的 Docker 引擎。独立 harness 包使用锁定依赖。下列 Docker 网络为 Requests 原有测试提供 HTTP 服务和未被分配的超时测试地址。[固定 Qwen 权重](https://huggingface.co/Qwen/Qwen3-8B-GGUF/blob/7c41481f57cb95916b40956ab2f0b139b296d974/Qwen3-8B-Q4_K_M.gguf) · [llama.cpp 启动参数](../../bench/README.md)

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
python -B "$EXP/run.py" --state "$TRIAL_DIR" --polyglot "$AIDER" --docker-host "$DOCKER_HOST" --stage empty-search --before b39d0d905a107651901c4713a9d49f0b14f4463a --after f7fb31e3bcee08eea9446831dcee52e0fc6d692f --output "$NEW_RESULTS"
python -B "$EXP/run.py" --state "$TRIAL_DIR" --polyglot "$AIDER" --docker-host "$DOCKER_HOST" --stage edit-delivery --before f7fb31e3bcee08eea9446831dcee52e0fc6d692f --after 11b35f61e4dd1a0aa8f293cf23cdf199c0c20ec5 --output "$NEW_RESULTS"
python -B "$EXP/grade.py" --state "$TRIAL_DIR" --output "$NEW_RESULTS"
python -B "$EXP/summarize.py" --output "$NEW_RESULTS"
python -B "$EXP/diagnose.py" --raw "$TRIAL_DIR/raw" --output "$NEW_RESULTS"
python -B "$EXP/httpbin_fixture.py" stop "$TRIAL_DIR/inputs/psf__requests-1921.httpbin.json"
docker network rm "$TIMEOUT_NETWORK"
```
