# Roppo 多 Agent 上下文与常驻记忆实测

本轮从独立 Harness 的 `023ab64` 开始，随后同步同一开发线程的评测文档提交 `342cf7f`。公开数据、合成场景、评分和时间口径分别列出。所有生成调用走回环地址的 llama.cpp 与同一份 Qwen3-8B-Q4_K_M GGUF。服务配置为两个各 16,384 token 的槽位、温度 0、种子 42、关闭 reasoning。Codex 使用 Responses，其他三个客户端使用 Chat Completions。客户端保留各自系统提示与工具协议。共享设备上的并发负载、槽位缓存和原生启动时间都会影响耗时。

## 代码的执行边界

- 每个任务独立装配模型输入，保留指令、当前目标、更正指令、最近调用及成组工具结果。旧内容按词项检索后以原文片段交给模型。连续补读两轮后收回本轮的回读工具。SQLite 保存原始会话、分词索引和归档边界，重开由宿主绑定的同一会话后可查早先记录。
- 子任务可在报告中引用自己实际见到的片段。父任务可读取最多四段被引用的原文；不同子任务的同名片段随报告中的 `taskId` 区分。兄弟任务只接收依赖关系允许的报告。角色可使用不同输入预算。
- Roppo 的长期记忆复用既有事实、发布、纠正和撤销机制，补上原始人类陈述检索。正式事实和历史陈述在模型输入中有独立字段。原文先经过身份、入口、讨论、策略、接收水位和来源版本校验。私聊允许本人跨线程回忆。群聊原文限原成员自己的同一讨论；向其他成员或外部条目提供事实使用已有发布机制。来源已有受管理的事实版本时，检索走事实投影。关闭记忆、仅显式写入或要求相关性验证的策略会关闭原话回退。
- 运行时在使用上下文清单时再次检查来源与权限。保存执行账本、检索原文及其来源、自动将陈述确认为组织决议，是三种不同能力。当前词法检索与小模型推理仍会漏掉改写、日期关系，也可能误读草案。

## 公开基准

**LoCoMo。** 发布的十段对话共 1,986 题。按 conversation 和 category 对题目 ID 的固定 SHA-256 排序，每层最多四题，得到 196 道同题配对，含 156 道可回答题、40 道对抗题。逐题独立调用本地千问，提示只含原始对话中选出的片段、当前问题和统一作答指令。构造上下文时使用运行时的 SQLite 会话边界和投影函数。对照组保留最近原文，双方的上限均为 5,600 字节；工具描述和引用元数据占据检索组部分预算。模型端比较固定好的证据包，关闭额外回读，以单独测量检索和首答的效果。两组的 392 次生成均有用量。评分调用项目原版 QA 函数；多跳、对抗题按各自规则计算。[论文](https://aclanthology.org/2024.acl-long.747/) · [数据与评分源码](https://github.com/snap-research/locomo)

| 指标 | 近期原文 | Roppo 检索压缩 |
| --- | ---: | ---: |
| 可回答题官方 QA F1 × 100，156 题 | 5.14 | 28.96 |
| 全部抽样题官方混合分 × 100，196 题 | 23.48 | 40.91 |
| 无答案题正确拒答，40 题 | 95.0% | 87.5% |
| Gold 证据平均召回，全部有标注的 1,536 道可回答题 | 4.32% | 64.82% |
| 抽样回答输入 / 输出 token | 339,719 / 1,053 | 224,640 / 1,757 |

Roppo 在多跳、时间、开放域、单跳四类抽样上的分数分别为 24.26、30.66、7.83、50.96。拒答由 38/40 降到 35/40。有相关原话仍不足以保证模型知道何时没有答案。

**LongMemEval-S。** 对 500 条发布样本做会话检索。在 470 条适于正向证据召回的非拒答记录上，用同一生产 EvidenceIndex 对每条样本原始 haystack 的话语片段排序，以首次出现的会话取前五。排序前向检索器隐藏带有 `answer_` 前缀的会话 ID，保留原始说话者与记录日期。5 个最近会话作为对照。该实验衡量检索部件，不生成模型答案，也未使用发布方的生成评判器。[项目与数据](https://github.com/xiaowu0162/LongMemEval)

| 会话检索指标 | 最近五个会话 | 原文检索前五 |
| --- | ---: | ---: |
| 全部标注会话的平均 Recall@5，470 题 | 13.74% | 89.99% |
| 所有必需会话同时进入前五，470 题 | 5.74% | 82.98% |
| 知识更新类 Recall@5，72 题 | 22.22% | 97.92% |
| 知识更新类全部证据同时进入前五 | 1.39% | 95.83% |

## 原生客户端的同模型对照

每个客户端使用独立空配置和会话目录。每个时间点重新启动原生进程，通过它自己的会话机制续接。个人行程和企业发布各六轮，包含初始记录、更正、其他项目干扰、未批准草案、无答案字段和三批操作日志。每个场景最后应返回四个值。事实字段容许表头或有标签的列表，另记严格单行格式。Roppo 使用 6,400 字节硬预算；完整历史对照显式使用 0。其余客户端使用各自的默认压缩策略。原生版本为 Codex 0.169.0、OpenCode 1.19.5、pi 1.7.0。

| 客户端 | 个人 / 4 | 企业 / 4 | 模型请求 | 输入 / 输出 token | 两场景观察耗时 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Roppo 压缩 | 4 | 3 | 18 | 25,800 / 236 | 46.24 s |
| Roppo 完整历史 | 4 | 3 | 12 | 37,583 / 49 | 46.22 s |
| Codex | 4 | 4 | 12 | 111,691 / 50 | 66.20 s |
| OpenCode | 4 | 0 | 14 | 78,692 / 64 | 85.14 s |
| pi | 2 | 2 | 12 | 45,836 / 94 | 32.24 s |

Roppo 压缩组两场景共记录 14 次压缩、6 次额外模型请求。总输入减少 31.35%。两组本轮累计墙钟分别为 46.24 和 46.22 秒。较早一次压缩组测得 77.51 秒，输入为 25,801 token，事实得分相同；这些观察无法支持稳定的延迟优势。企业题中，正式 12% 与供应商拟议 45% 都传给了模型，压缩组回答了 45%；完整历史组答对上限却漏了负责人。OpenCode 的企业回答只返回字段名。默认组的 Codex、OpenCode、pi 都没有产生持久化压缩标记。两场景各一次，数值只能解释这些轨迹。

**触发原生压缩的复测。** 在相同物理模型窗口和相同输入下，按各客户端自身配置调节阈值。Codex 的自动压缩上限为 10,350 token；OpenCode 设置模型输入上限 9,130、保留 1,500，得到 7,630 的可用输入；pi 设置保留 13,000、近端保留 500。三者的工具及系统提示占用不同。表中的压缩次数分别来自 Codex rollout 的 `compacted`、OpenCode SQLite 的 `compaction` 和 pi 会话的 `compaction`，均为已记录事件。

| 客户端 | 个人 / 4 | 企业 / 4 | 两场景压缩次数 | 模型请求 | 输入 / 输出 token |
| --- | ---: | ---: | ---: | ---: | ---: |
| Codex | 4 | 0 | 2 | 14 | 129,804 / 680 |
| OpenCode | 4 | 4 | 2 | 18 | 88,359 / 645 |
| pi | 2 | 1 | 4 | 16 | 44,042 / 1,326 |

所有最终配置均完成了十二个原生进程调用。Codex 在企业题上仅重复四个字段名。低于上述阈值的探索试次也已留档：Codex 8,800 上限出现 180 秒单轮超时，OpenCode 可用输入 4,100 时一次试验在第二轮反复生成摘要并超时。调节阈值会改变质量、请求数及输出成本。[OpenCode 此版本的预算计算](https://github.com/anomalyco/opencode/blob/v1.19.5/packages/opencode/src/session/overflow.ts)

**同一批公开题进入五个原生客户端。** 取 LoCoMo 发布文件中第一段对话的前四场会话，依时间顺序逐场喂给客户端，随后在第五个进程中同时提问。每类取第一道全部标注来源均在这四场会话内的题，共五题，索引和期望答案仅供评估器使用。所有客户端都返回了可评分的五个字段。五题官方混合分乘 100 后分别为 Roppo 压缩 20.22、Roppo 完整历史 31.71、Codex 25.56、OpenCode 40.00、pi 25.56。四道可回答题的对应 F1 为 25.28、39.64、31.94、50.00、31.94，五组均未拒答对抗题。这是短前缀、多问题共用一次检索的对照，不能外推到 1,986 题。这里给压缩组 8,500 字节，单个长输入可以完整发送。

### 五题的失分归因

使用完成上下文与记忆实现的提交 `2d026c6` 和同版本千问，重建两组答题请求后，模型再次逐字给出原答案，输入和输出 token 数也吻合。前四轮固定为完整历史，只在答题时开启压缩，仍从 31.71 降到 20.22。五题分差全部来自前两题。[原始题目和标注](runs/five-questions/queries.json) · [原生客户端原答](runs/five-questions/scores.json) · [重建回执](runs/five-questions/replay-verification.json) · [模型及二进制指纹](runs/model.json)

| 题目 | 压缩分 | 完整历史分 | 本地千问对照结果 |
| --- | ---: | ---: | --- |
| 研究对象 | 40.00 | 66.67 | 两组都答出领养机构，压缩组借用另一句话加上了服务对象的限定。用直接原话替换一条重复指令，保持 24 个片段，得分恢复至 66.67。 |
| 活动日期 | 0.00 | 30.77 | 压缩只留下“昨天”，四个会话日期全部落选。附回 5 月 8 日的对话日期后，模型把活动也答在 5 月 8 日，与完整历史一样晚了一天。 |
| 学习方向 | 16.67 | 16.67 | 两组都答咨询及心理健康。补回两条官方标注原话，得分仍为 16.67。 |
| 公益跑主题 | 44.44 | 44.44 | 两组完整句子都包含正确的“心理健康”。保持证据相同，要求回答最短短语后得 100 分。 |
| 公益跑当事人 | 0.00 | 0.00 | 参加者是 Melanie，题干错指 Caroline。两组都沿用了错误前提。保持原证据，改问谁参加比赛，模型就答对了 Melanie。 |

原 8,500 字节预算选入 24 个片段，其中有四次重复的记录指令及一次空目录回复。只把答题预算调到 10,000 字节，请求体逐字节相同。保持证据不变、仅要求最短短语，五题均分升至 38.10，日期和当事人题仍为零。改写问题的条件单列，只用于诊断，此处公开基准成绩沿用原题。[15 组基线及干预](runs/five-questions/interventions.json) · [4 组片段数与表述对照](runs/five-questions/premise-controls.json) · [3 组写入与答题的交叉对照](runs/five-questions/cross-history.json) · [人工截取原答复算](runs/five-questions/scoring-controls.json)

## 宿主的 24 小时事件回放

两个业务作用域使用真实 Roppo ingress、SQLite、记忆清单、授权、发布和回收，再由真实 Harness 调本地千问作答。在 24 小时逻辑时钟中穿插夜间空闲、普通仓库事件、跨线程查询、来源删除、对外共享与撤销，并关闭重开 Runtime 两次。结果为 7/7 模型回答正确，13/13 条可见性和恢复断言通过。原生客户端对照另有真正的逐轮进程重启。该回放没有测量 24 个物理小时的驻留性能。

| 实际检查 | 观察结果 |
| --- | --- |
| 个人行程换线程、纠正车厢、次日再问 | 两次答 CR-906，原始订票删除后在次日上下文中查不到 CR-880 |
| 查询从未签发的酒店钥匙 | UNKNOWN |
| 企业中心查经过批准的呼叫号，存在供应商草案 | 当日和次日均答 PG-414 |
| 对合作方发布同一决议，再撤回 | 发布后答 PG-414。撤回后旧清单校验失败，新查询答 UNKNOWN |
| 私人行程、企业内部备注和未发布草案进入合作方上下文 | 指定探针均未出现 |

**多 Agent 核验。** 宿主固定派工图，两个独立子任务各读一份文件，父任务综合签署值和建议值。两名子 Agent 和最终综合都使用本地千问，记录每次模型输入。开发中有一轮子任务把工具回执当成业务呼叫号；父任务只能看到含糊的报告。运行时现在能把子任务实际引用的片段 ID 或工具回执解析到该子任务确实看到的原文，只授权给直接父任务。

冻结后按压缩、完整历史交替跑三对试验。两组各 3/3 正确给出 BY-619 和 SX-721。六次运行都检查了两个子任务的模型输入，均未出现另一侧的测试标记。压缩组累计输入 13,157、输出 548 token，完整历史组输入 19,149、输出 489，输入减少 31.29%。压缩组有 9 次压缩和 18 次真实模型请求，对照组有 15 次真实模型请求。该实验覆盖固定派工图中的压缩与交接，自主决定如何拆任务需要另测。

## 复现入口

[汇总数据、原生回答、逐轮用量索引与三对多 Agent 结果](runs/summary.json)。

原轮次的 [392 次 LoCoMo 回答与用量](runs/locomo/predictions.jsonl)、[近期原文逐题成绩](runs/locomo/recent-scores.json)、[检索压缩逐题成绩](runs/locomo/ranked-scores.json) 和[六次父子任务回执](runs/team)均已留档。在本实验目录执行 `shasum -a 256 -c SHA256SUMS` 可核对文件内容。上述推理观测对应记忆功能提交，集成代码时复核了记录和回归测试。

- [原生会话比较](../../bench/context-clients.py) 和 [结果汇总](../../bench/context-results.py) 保存逐轮输出、退出码、耗时、HTTP 路径、模型请求与原生用量。仅向回环地址发送基准。
- [LoCoMo 上下文构造](../../bench/locomo-context.mjs)、[千问回答与官方评分](../../bench/locomo-qwen.py)、[原生客户端共用题目](../../bench/locomo-clients.py)、[LongMemEval-S 检索](../../bench/longmemeval-retrieval.mjs) 复用生产代码。LoCoMo 数据 SHA-256 为 `79fa87e90f04081343b8c8debecb80a9a6842b76a7aa537dc9fdf651ea698ff4`，评分文件为 `8e3be5d57ff2ff9ec5cd05939592f468c5f3f1fd95d13e431932bdf6bf0fd6fd`，LongMemEval-S 为 `d6f21ea9d60a0d56f34a05b609c79c88a451d2ae03597821ea3d5a9678c3a442`。
- [宿主日程回放](../../bench/roppo-memory-day.mts) 和 [多 Agent 对照](../../bench/context-team.mjs) 使用新建目录作为状态目录。后者末尾传 `0` 可以关闭压缩。

在仓库根目录运行下列命令。`EVAL_DIR` 为新的测试目录，`LOCOMO_DIR` 为官方项目目录，`LONGMEM_S` 指向官方 cleaned S 文件。评分用 Python 环境需安装 NumPy、regex 和 NLTK。

```sh
npm --prefix packages/harness run build
mkdir -p "$EVAL_DIR/locomo"
python3 packages/harness/bench/qwen-local.py start --state "$EVAL_DIR/service" --server "$LLAMA_SERVER" --model-file "$QWEN_GGUF" --port 19583
python3 packages/harness/bench/context-clients.py --out "$EVAL_DIR/clients"
python3 packages/harness/bench/context-clients.py --pressure --timeout 240 --agents codex opencode pi --out "$EVAL_DIR/pressure"
node packages/harness/bench/locomo-context.mjs "$LOCOMO_DIR/data/locomo10.json" "$EVAL_DIR/locomo"
python3 packages/harness/bench/locomo-qwen.py --out "$EVAL_DIR/locomo" --scorer "$LOCOMO_DIR/task_eval/evaluation.py"
python3 packages/harness/bench/locomo-clients.py --out "$EVAL_DIR/public-clients" --dataset "$LOCOMO_DIR/data/locomo10.json" --scorer "$LOCOMO_DIR/task_eval/evaluation.py"
node packages/harness/bench/longmemeval-retrieval.mjs "$LONGMEM_S" "$EVAL_DIR/longmem-retrieval.json"
node_modules/.bin/tsx packages/harness/bench/roppo-memory-day.mts "$EVAL_DIR/day"
node packages/harness/bench/context-team.mjs "$EVAL_DIR/team"
node packages/harness/bench/context-team.mjs "$EVAL_DIR/team-full" http://127.0.0.1:19583/v1 0
python3 packages/harness/bench/qwen-local.py stop --state "$EVAL_DIR/service"
```
