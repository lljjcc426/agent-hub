# 多 Agent 工具的通信 token

2026-12-03。子 Agent 把长报告交给父 Agent，以及编辑者向父 Agent 提交文件改动时，能否减少反复进入模型上下文的工具正文，同时保住答案和文件质量？本实验比较整份交付与按需读取、旧回执与明确的暂存回执，并保留短报告与单 Agent 对照。

## 环境和计量

本机 llama.cpp、Qwen3-8B-Q4_K_M，GGUF SHA-256 为 `d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785`。上下文 8,192，单槽，4 个低优先级 CPU 线程，GPU 层数 0，温度 0，种子 42，关闭推理输出。各次调用可能复用槽缓存。总 token 为父、子及重试的实际输入加输出，已缓存输入包含在输入中。每个对照臂在该场景只跑一轮。

[逐次记录](runs/)包含 28 次模型运行、4 份固定动作回放、2 份搜索分词测量、1 份双作者补丁测量、1 份提案审阅测量和 1 份历史到达时间聚合。28 次模型运行中有 9 次严格判分失败，其中 4 次超时、总 token 未知。部分回执及未取得回执的状态都保留在相应 JSON 中。两份早期 compact 记录有逐请求用量，生成时还没有记录 attemptedQwenCalls 字段。

## 真实模型运行

| 对照 | 验收与模型调用 | 全部输入 + 输出 | 变化 |
| --- | --- | ---: | ---: |
| 三份长报告，整份交付 → 摘要和可读回的正文 | 同一提交 `dc04dbb`，只切换交付方式。三个确定性检查者各交付 5,696 字节，首轮委派固定，之后父 Agent 真实调用 Qwen。两臂均正确返回三个审核码且子任务交付完整。 | 5,619 + 15 → 1,560 + 15 | **5,634 → 1,575（−72.0%）**。[整份交付](runs/latest-mixed-inline.json) · [按需读取](runs/latest-mixed-compact.json) |
| 协作编辑 24 行配置，比较早期候选与明确告知「已暂存」的版本 | 父子都使用 Qwen。两臂均由父 Agent 应用提案，最终文件与只改一行的预期逐字节相等。模型请求 13 → 7 次。 | 25,408 + 1,460 → 11,957 + 472 | **26,868 → 12,429（−53.7%）**。[早期候选](runs/final-edit-1.json) · [暂存回执](runs/staged-edit-1.json) |
| Direct 单 Agent 独立读文件 | 两臂均为 2 次模型请求，答案正确。 | 846 + 41 → 846 + 41 | 887 → 887。[基线](runs/baseline-direct-1.json) · [候选](runs/final-direct-1.json) |
| 短报告交接 | 父子均使用 Qwen，两臂都正确。 | 2,386 + 112 → 2,386 + 112 | 2,498 → 2,498。[基线](runs/baseline-short-1.json) · [初版](runs/candidate-short-1.json) |

协作编辑的工具轨迹显示，后一个版本中子 Agent 一次读取、一次局部补丁就完成了提案。两次使用的是不同整套构建，因此 53.7% 是这对构建在该任务的观测差值，无法单独归因给回执文案。两组主结果均为单次配对，尚无生产平均节省量或跨模型估计。

## 失败和反向结果

- 早期约 768 字节的阈值把一份中等报告截为摘要。结论在首部时，初版用了 3,165 token 且答错，旧基线 3,041 且答对。结论在尾部时，初版用了 4,658 且答错，基线 3,045 且答对。改为整批 JSON 在 3 KiB 内直接交付后，两项分别以 3,037 和 3,049 token 恢复通过。[首部基线](runs/baseline-head-1.json) · [首部初版](runs/candidate-head-1.json) · [首部修订](runs/release-head-1.json) · [尾部基线](runs/baseline-tail-1.json) · [尾部初版](runs/candidate-tail-1.json) · [尾部修订](runs/release-tail-1.json)
- 试跑中自然语言委派的 4 项有 3 项严格判分失败，后续配对为两臂给出相同的委派参数。两次编辑超时，各保留已观测调用。两次长报告整份交付试跑在单槽争用期间中断。四者总量均为 `null`。[早期委派示例](runs/baseline-short-0.json) · [编辑基线超时](runs/baseline-edit-1.json) · [编辑候选超时](runs/candidate-edit-1.json) · [整份交付第一次超时](runs/candidate-mixed-inline.json) · [第二次超时](runs/release-mixed-inline.json)
- 固定角色动作、使用同一 Qwen 模板与 tokenizer 回放时，顺序分页查报告尾部使全角色输入从 18,483 **升到 20,887**。定点查尾的配对从 18,465 **降到 12,242**。这项只计输入。模板在真实 Direct 两轮的校准为 355/355、491/491。[逐轮回放与校准](runs/replay-seek.json)
- 只量工具响应时，搜索命中密集的一组从 10,432 降到 2,820 token。稀疏两组分别从 368 升到 380、1,356 升到 1,416。双作者文件最终摘要一致，所选工具回执共从 3,266 降到 1,102，修改参数从 2,346 降到 188。审阅 240 行文件的一处变更时，单次响应从 3,021 降到 268，分页可恢复完整文件。[搜索各组](runs/grouped-search-final.json) · [双作者补丁](runs/two-writer-patch.json) · [局部审阅](runs/proposal-review.json)

## 复核与重跑

在本目录离线复核。第一条核对归档文件的 SHA-256，第二条从逐请求回执重算总量、按角色核算用量，并核对预期答案、实际文件、工具或回放记录。两条命令均可在没有模型权重的机器运行。

```sh
shasum -a 256 -c SHA256SUMS
python3 verify.py
```

[六个构建的清单](sources/builds.json)列出基线提交、源码、锁文件和编译输出摘要。`baseline`、`latest`、`staged` 分别直接取自 Git 提交 `192ba3c`、`dc04dbb`、`a2d077b`。`candidate`、`release`、`final` 是开发中的三个快照，其精确输入随目录归档。使用含上述提交历史的克隆、Node 24.15.0、npm 和 Python 3，从源码重建并在新目录生成驱动。输出目录必须是新路径，历史运行文件在 `runs/`。归档沿用原有 fixture、提示词和判分逻辑，调整了驱动的构建定位、服务地址配置及回放输出位置。

```sh
scratch=$(mktemp -d)
python3 prepare.py "$scratch/trial" baseline candidate release final latest staged
cd "$scratch/trial"
```

重新推理需要上述 GGUF 与 llama.cpp。历史记录未保存 llama.cpp 的精确二进制摘要。可在单独终端以相同推理参数启动本机服务，`MODEL_PATH` 指向权重。驱动默认使用本机端口 19391，设置 `ROPPO_TOKEN_URL` 可指定另一实例的根 URL。

```sh
nice -n 10 llama-server --model "$MODEL_PATH" --alias qwen3-8b --host 127.0.0.1 --port 19391 \
  --ctx-size 8192 --parallel 1 --threads 4 --n-gpu-layers 0 --temp 0 --seed 42 --jinja --reasoning off
```

在新目录逐条执行所需的对照。长报告和编辑驱动会自行写出逐次 JSON。固定轨迹和工具正文分词也使用本机 tokenizer。

```sh
node mixed.mjs latest inline
node mixed.mjs latest compact
node edit.mjs final
node edit.mjs staged
node live.mjs baseline direct-1 short-1 head-1 tail-1
node live.mjs candidate short-1 head-1 tail-1
node live.mjs release head-1 tail-1
node live.mjs final direct-1
node replay.mjs seek
node grouped-search.mjs latest > grouped-search-final.json
node proposal-review.mjs final > proposal-review.json
node two-writer-patch.mjs > two-writer-patch.json
```
