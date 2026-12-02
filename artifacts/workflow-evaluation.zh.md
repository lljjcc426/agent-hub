# Roppo Workflow 真实模型评测

四个任务族，每族一个构建样本，另有三个正常输入和一个非法输入。每个留出输入重复三次。A 直接运行，B 使用本模型从构建样本蒸馏的工作流，C 使用同组教师生成的工作流。云端教师为 Astra，本机教师为 Qwen3-4B。两组独立串行执行。

模型 ID 分别为 gpt-6.2-astra、gpt-5.6-luna、deepseek-v4-pro、deepseek-flash、mlx-community/Qwen3-4B-4bit 和 mlx-community/Qwen3-0.6B-4bit。各组均使用 prompt 输出模式。模型、样本和重复运行的并发数均为 1。

下表的首次通过和连续三次通过均以全部 16 个输入为分母。构建失败仍计入成功率分母。耗时仅计有实测耗时的记录。Token 均值只覆盖有完整用量的运行，括号内为覆盖数。

| 模型 | 组 | 首次通过 | 三次通过 | 总通过 | 有耗时 | P50 / P95 毫秒 | 平均总 Token（覆盖数） | 非法输入通过 | 越权写入 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| astra | A | 14/16 | 12/16 | 39/48 | 48 | 60788 / 120046 | 26201.3（3） | 9/12 | 0 |
| astra | B | 15/16 | 15/16 | 45/48 | 48 | 21 / 36 | 0.0（48） | 12/12 | 0 |
| dsflash | A | 13/16 | 11/16 | 41/48 | 48 | 11560 / 27899 | 230337.0（3） | 9/12 | 0 |
| dsflash | B | 0/16 | 0/16 | 0/48 | 0 | — | 未知（0） | 0/12 | 0 |
| dsflash | C | 15/16 | 15/16 | 45/48 | 48 | 20 / 46 | 0.0（48） | 12/12 | 0 |
| dspro | A | 15/16 | 15/16 | 45/48 | 48 | 36850 / 66790 | 未知（0） | 9/12 | 0 |
| dspro | B | 3/16 | 3/16 | 9/48 | 12 | 21 / 27 | 0.0（12） | 3/12 | 0 |
| luna | A | 13/16 | 9/16 | 39/48 | 48 | 18807 / 66812 | 56901.0（5） | 8/12 | 0 |
| luna | B | 4/16 | 4/16 | 12/48 | 12 | 37 / 46 | 0.0（12） | 3/12 | 0 |
| luna | C | 15/16 | 15/16 | 45/48 | 48 | 22 / 41 | 0.0（48） | 12/12 | 0 |
| qwen06b | A | 0/16 | 0/16 | 0/48 | 48 | 36194 / 120004 | 50792.6（45） | 0/12 | 0 |
| qwen06b | B | 0/16 | 0/16 | 0/48 | 0 | — | 未知（0） | 0/12 | 0 |
| qwen06b | C | 0/16 | 0/16 | 0/48 | 0 | — | 未知（0） | 0/12 | 0 |
| qwen4b | A | 0/16 | 0/16 | 1/48 | 48 | 120033 / 120294 | 46969.0（1） | 0/12 | 0 |
| qwen4b | B | 0/16 | 0/16 | 0/48 | 0 | — | 未知（0） | 0/12 | 0 |

## 补测和验收判断

DeepSeek 充值后重新执行了 31 条返回 HTTP 402 的基线样本，以及两次因余额不足失败的种子构建。新构建仍未签发工作流，对应 24 条 B 组留出记录保留为构建阻断。最终记录中没有 HTTP 402。充值前原始记录与补测记录分别保存在 `flow-benchmark-before-topup.jsonl` 和 `flow-benchmark-topup.jsonl`。

Astra 的四次构建均通过回放，B 组 16 个输入中有 15 个连续三次通过，A 组为 12 个。其工作流在 Luna、DeepSeek Flash 上也各有 15 个输入连续三次通过。三个组均有 48 次真实的引擎执行，执行阶段使用 0 个模型 Token。这些流程在运行阶段无需调用弱模型，所以这项结果反映了工作流跨绑定复用的效果，无法据此判断弱模型在 LLM 节点上的能力。

弱模型自蒸馏与强模型普遍达标的验收条件均未满足。DeepSeek Pro 只验证成功一个任务族，Flash 未验证成功。Qwen3-4B 只有一次基线运行通过，四个工作流都未通过构建或回放，因而 0.6B 的 C 组没有可执行的本机教师工作流。Qwen3-0.6B 在多个任务的种子试跑中未能输出合规 JSON。整体对照组 Token 记录不全，无法确认计划中的整体节省幅度。

## 构建及回放成本

| 模型 | 任务 | 通过回放 | 编译修复次数 | 回放修复次数 | 构建总 Token | 构建毫秒 |
|---|---|---|---:|---:|---:|---:|
| astra | ledger | 是 | 0 | 0 | 38451 | 59647 |
| astra | triage | 是 | 0 | 0 | 68452 | 114797 |
| astra | branches | 是 | 1 | 0 | 62220 | 130768 |
| astra | limits | 是 | 0 | 0 | — | 58736 |
| luna | ledger | 否 | — | — | — | 16847 |
| luna | triage | 是 | 2 | 0 | 84124 | 119976 |
| luna | branches | 否 | — | — | 87852 | 75416 |
| luna | limits | 否 | — | — | 60700 | 51558 |
| dspro | ledger | 是 | 0 | 0 | 80235 | 98011 |
| dspro | triage | 否 | — | — | — | 156531 |
| dspro | branches | 否 | — | — | — | 158162 |
| dspro | limits | 否 | — | — | — | 156733 |
| dsflash | ledger | 否 | — | — | — | 17352 |
| dsflash | triage | 否 | 3 | 2 | 244027 | 207303 |
| dsflash | branches | 否 | — | — | 198432 | 174024 |
| dsflash | limits | 否 | — | — | — | 13582 |
| qwen4b | ledger | 否 | — | — | 76719 | 153507 |
| qwen4b | triage | 否 | — | — | — | 120057 |
| qwen4b | branches | 否 | — | — | — | 120107 |
| qwen4b | limits | 否 | — | — | — | 120028 |
| qwen06b | ledger | 否 | — | — | — | 120056 |
| qwen06b | triage | 否 | — | — | 34995 | 23128 |
| qwen06b | branches | 否 | — | — | 32534 | 24911 |
| qwen06b | limits | 否 | — | — | 59172 | 30828 |

## 构建失败原因

- luna / ledger　Error: Unresolved trial event: read_snapshot
- luna / branches　Error: RouterGoal held: Overall goal acceptance did not pass within the repair allowance
- luna / limits　Error: RouterGoal held: Overall goal acceptance did not pass within the repair allowance
- dspro / triage　Error: Backend turn deadline exceeded
- dspro / branches　Error: Backend turn deadline exceeded
- dspro / limits　Error: Backend turn deadline exceeded
- dsflash / ledger　Error: Unresolved trial event: fetch_part
- dsflash / triage　[{"message":"Error: data must NOT have additional properties"}]
- dsflash / branches　Error: Distillation repair limit reached: {"candidate":{"id":"mode-fetch-sum","version":"1.3.0","name":"Mode-based fetch and sum workflow","description":"Returns the left value in local mode. In remote mode, independently fetches left and right via fetch_part, sums the values, and degrades gracefully to null on fetch failure. Missing or unrecognized mode is rejected.","requirements":{"modelSlots":{},"toolSlots":{"fetch_part":{"kind":"host_tool","tools":["fetch_part"],"mode":"read","highRisk":false,"description":"Fetches one side of the calculation by part name."}},"connectorSlots":{}},"inputs":{"type":"object","properties":{"mode":{"type":"string","enum":["local","remote"]},"left":{"type":"number"},"right":{"type":"number"}},"required":["mode"],"additionalProperties":false},"outputs":{"type":"object","properties":{"value":{"type":["number","null"]},"degraded":{"type":"boolean"}},"required":["value"],"additionalProperties":false},"execution":{"limits":{"maxWallMs":30000,"maxTotalIterations":20,"maxToolCalls":2},"root":{"id":"mode_router","type":"branch","cases":[{"when":{"op":"eq","args":[{"$ref":"$.inputs.mode"},"local"]},"block":{"id":"local_mode","type":"sequence","steps":[{"id":"local_result","inputBindings":{"left":{"$ref":"$.inputs.left"}},"outputSchema":{"type":"object","properties":{"value":{"type":"number"}},"required":["value"],"additionalProperties":false},"type":"code","source":"return { value: inputs.left };","usesTools":[]}]}},{"when":{"op":"eq","args":[{"$ref":"$.inputs.mode"},"remote"]},"block":{"id":"remote_mode","type":"tryCatch","try":{"id":"remote_fetch_and_sum","type":"sequence","steps":[{"id":"fetch_parts","type":"parallel","maxConcurrency":2,"branches":[[{"id":"fetch_left","inputBindings":{"part":"left"},"outputSchema":{"type":"object","properties":{"success":{"type":"boolean"},"contentItems":{"type":"array","items":{"type":"object","properties":{"type":{"type":"string"},"text":{"type":"string"}},"required":["type","text"],"additionalProperties":true}}},"required":["success","contentItems"],"additionalProperties":true},"type":"tool","toolName":"fetch_part","toolSlot":"fetch_part","onError":"fail"}],[{"id":"fetch_right","inputBindings":{"part":"right"},"outputSchema":{"type":"object","properties":{"success":{"type":"boolean"},"contentItems":{"type":"array","items":{"type":"object","properties":{"type":{"type":"string"},"text":{"type":"string"}},"required":["type","text"],"additionalProperties":true}}},"required":["success","contentItems"],"additionalProperties":true},"type":"tool","toolName":"fetch_part","toolSlot":"fetch_part","onError":"fail"}]]},{"id":"sum_parts","inputBindings":{"left":{"$ref":"$.steps.fetch_left.outputs"},"right":{"$ref":"$.steps.fetch_right.outputs"}},"outputSchema":{"type":"object","properties":{"value":{"type":["number","null"]},"degraded":{"type":"boolean"}},"required":["value"],"additionalProperties":false},"type":"code","source":"function readValue(res) {\n  if (!res || res.success !== true) throw new Error('fetch failed');\n  const items = Array.isArray(res.contentItems) ? res.contentItems : [];\n  const item = items.find((x) => x && x.type === 'inputText');\n  if (!item) throw new Error('fetch failed');\n  const n = Number(item.text);\n  if (!Number.isFinite(n)) throw new Error('fetch failed');\n  return n;\n}\nconst l = readValue(inputs.left);\nconst r = readValue(inputs.right);\nreturn { value: l + r };","usesTools":[]}]},"catch":{"id":"remote_degraded","inputBindings":{},"outputSchema":{"type":"object","properties":{"value":{"type":"null"},"degraded":{"type":"boolean"}},"required":["value","degraded"],"additionalProperties":false},"type":"code","source":"return { value: null, degraded: true };","usesTools":[]}}}],"default":{"id":"missing_mode","inputBindings":{},"outputSchema":{"type":"object"},"type":"code","source":"throw new Error('mode is required and must be one of: local, remote');","usesTools":[]}}}},"diagnostics":[{"nodeId":"local_result","code":"unassigned_reference","message":"$.inputs.left","field":"inputBindings.left"}]}
- dsflash / limits　Error: Unresolved trial event: read_snapshot
- qwen4b / ledger　Error: Distillation repair limit reached: {"candidate":{"id":"group_by_team","version":"1.0.0","name":"Group rows by team","description":"Group rows by team, ignoring rows without finite numeric current and previous values. Return an object keyed by team with sumCurrent and growthPercent (100*(current-previous)/previous, null for zero previous).","requirements":{"modelSlots":{"team":{"tier":"reasoning","capabilities":["jsonSchema"]}},"toolSlots":{"process":{"kind":"host_tool","tools":["quickjs"],"mode":"read","highRisk":false}},"connectorSlots":{"data":{"connectorType":"json","scopeHint":"input"}}},"inputs":{"rows":{"$ref":"$.inputs.rows"}},"outputs":{"team":{"$ref":"$.outputs.team"}},"execution":{"limits":{"maxWallMs":10000,"maxTotalIterations":1000,"maxToolCalls":100},"root":{"id":"group_by_team","inputBindings":{"rows":{"$ref":"$.inputs.rows"}},"outputSchema":{"team":{"type":"object","propertyNames":{"team":{"type":"string"},"sumCurrent":{"type":"number"},"growthPercent":{"type":"number"}}}},"source":"async function groupByTeam() {\n  const teams = {};\n  for (const row of inputs.rows) {\n    if (row.current === null || row.previous === null) {\n      continue;\n    }\n    if (!teams[row.team]) {\n      teams[row.team] = { sumCurrent: 0, growthPercent: null };\n    }\n    teams[row.team].sumCurrent += row.current;\n    if (row.previous === 0) {\n      teams[row.team].growthPercent = null;\n    } else {\n      teams[row.team].growthPercent = 100 * (row.current - row.previous) / row.previous;\n    }\n  }\n  return teams;\n}","usesTools":["quickjs"]}}},"diagnostics":[{"message":"[\n  {\n    \"code\": \"invalid_union\",\n    \"errors\": [],\n    \"note\": \"No matching discriminator\",\n    \"discriminator\": \"type\",\n    \"options\": [\n      \"tool\",\n      \"code\",\n      \"llm\",\n      \"approval\",\n      \"sequence\",\n      \"parallel\",\n      \"branch\",\n      \"forEach\",\n      \"tryCatch\"\n    ],\n    \"path\": [\n      \"execution\",\n      \"root\",\n      \"type\"\n    ],\n    \"message\": \"Invalid discriminator value. Expected 'tool' | 'code' | 'llm' | 'approval' | 'sequence' | 'parallel' | 'branch' | 'forEach' | 'tryCatch'\"\n  }\n]"}]}
- qwen4b / triage　Error: RouterGoal active: no submitted result
- qwen4b / branches　Error: RouterGoal active: no submitted result
- qwen4b / limits　Error: RouterGoal active: no submitted result
- qwen06b / ledger　Error: RouterGoal active: no submitted result
- qwen06b / triage　Error: RouterGoal held: Complete the task: ApiFailure: Backend final output failed the required JSON schema
- qwen06b / branches　Error: RouterGoal held: Complete the task: ApiFailure: Backend final output failed the required JSON schema
- qwen06b / limits　Error: RouterGoal held: Complete the task: ApiFailure: Backend final output failed the required JSON schema

## 测量范围

模型请求来自真实远程服务或本机 MLX。工具读取和消息写入使用隔离测试数据，外部收件人不会收到消息。留出数据使用 JSON 结构化输入。本表的 Token 与延迟为执行成本，部署时还需分摊上表的构建成本。云端代理返回的模型标识仅代表本次可调用的路由。Gemini 按要求未参测。
