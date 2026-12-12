# 阶段验收与报告交接

普通团队可以自由分工。需要限制交付顺序时，给相应的父角色添加 `stages`。这个字段只管本轮该父角色的直属任务，子角色可以另设阶段。模板里没有固定的模型、学科和阶段数要求，每层最多 32 个阶段。

## 最小示例

下面的编辑团队会先让作者交稿，再要求校对员读完整份稿件。编辑确认校对结果后只写摘要，平台将通过验收的原稿附在最后。

```yaml
id: article
name: 编辑团队
root:
  id: editor
  description: 组织撰稿与校对
  instructions: |
    完整写作请求按阶段分别派工。逐份读完报告，再用 team_review 验收。
    校对退回时让作者修订并重新校对。定稿只写简短说明。
  todo:
    - { id: draft, title: 组织撰稿 }
    - { id: check, title: 校对并确认, after: [draft] }
  stages:
    - { role: writer, todo: draft, append: true }
    - { role: proofreader, todo: check, after: [writer], readInputs: true, requireApproval: true }
  children:
    - id: writer
      description: 撰稿
      instructions: 按需求提交全文，修订时返回完整新稿。
      todo: [{ id: write, title: 提交全文 }]
    - id: proofreader
      description: 校对
      instructions: |
        用 resource_read 读完 priorReports 中的稿件，检查数字与术语。
        首行只写 APPROVE 或 REVISE，下一行说明依据和待改位置。
      todo: [{ id: proof, title: 核对原稿 }]
```

在支持该格式的新版普通 Chat 中新建会话，加载模板并允许委派。已建立的会话继续使用当时的快照。旧版解析器拒绝新字段，回滚运行时请配套使用旧版模板。

## 派工和验收

1. 每个 `role` 对应一个直属子角色，每个 `todo` 对应本层初始清单中的一个步骤。两者在本层阶段内各自唯一。`stages[].after` 引用先声明的角色 ID。`todo[].after` 引用步骤 ID。前者约束派工，后者用于清单管理。没有依赖的角色可以并行。
2. 用 `direct_delegate` 传入 `template` 与 `parentTodoId`。只给一项时平台可按声明补齐另一项。角色与步骤冲突、同一阶段在同一批次出现多次或使用 `readers` 复制阶段任务时，该批次无法派出。辅助任务不能代替必经阶段。
3. 父角色按 `resource_read` 返回的 `nextOffset` 读完 `job/<任务 ID>/report`，再调用 `team_review`。例如 `{"id":"<最新任务 UUID>","decision":"accept","summary":"已核对总数和原始来源，尚缺第三季度数据"}`。摘要限 1800 字符。工具检查实际返回的报告页是否连续覆盖全文，重复页不补缺页。读取完成只能证明材料已送达。
4. 下游从 `priorReports` 取得已验收的前置报告地址和验收摘要。启用 `readInputs: true` 时，本次激活的 `priorReports` 只列指定前置报告。`requiredReads` 同时给出必读地址和偏移量。漏读多份时，纠正提示一次列出每份缺页的起点。下游须在继续派工或提交前读完全部指定输入。其他有权访问的报告仍可通过 `work/reports` 查询。原来的文件、连接器、工作区与会话授权仍生效。不要向下一层转交它没有权限读取的任务地址，可在委派时传入相关事实与原始来源。不同任务的预算各自计算。
5. `requireApproval: true` 要求报告去掉首尾空白后的第一行只有 `APPROVE`，仍需父角色验收。遇到问题时用 `revise` 说明理由，再向对应实例发送 `assistant_message`。新任务替换旧版本，依赖旧版的后续验收一并失效，独立分支可以保留。已完成的负责人续接修订时，会收到 `retainedAttachments` 列表。未修改的附件需要重新读完并确认，需修改的附件交由原角色更新。普通报告交完整新稿，任务表可按下文方式修订。已停止、失败、空白、部分恢复或仍有待处理事项的结果不能通过。
6. `append: true` 让宿主重新检查读取权限，按声明顺序附上已验收的当前版本。工作区与经典聊天的协作时间线显示待验收、已验收、待修订或旧版本。主控还可以用 `team_status` 查看各阶段及阻塞依赖。

根角色在本轮开始委派后需要完成声明的阶段。未委派的简短咨询可直接回复。已委派的阶段负责人必须完成自己的子阶段。缺页、漏验收或结构检查失败时，每次激活至多追加两次自动纠正提示。父角色主动发起的修订另计，仍受现有任务和模型预算限制。未通过时不自动拼接定稿。期间可以显示进度说明。验收期间如遇超时或网络中断，回复列出已验收和待处理角色，并保留操作错误。重试前应先查清结果未知的操作是否已经执行。

验收记录用于本轮运行，重启后不能靠一条缓存的模型回答重建全部验收过程。已启动阶段的中断回合不会据此直接发布定稿。跨用户请求也需要重新验收。

## 可选的用户确认

每个团队角色可选填 `preferredEffort`，宿主只对已确认支持该档位的连接和模型应用此偏好。根角色沿用当前连接和模型时，先保留会话已选的推理强度（包括手动选择的「默认」）或连接已配置的档位。只有尚未设置时才使用模板偏好。模板明确指定的 `effort` 仍优先。子角色按各自的配置与继承规则执行。

`requireApproval` 检查评审成员的报告首行。`userReview` 会让根角色的 `team_review` 暂停，等会话所有者确认当前报告。两个字段可以同时使用。没有设置 `userReview` 的团队使用原来的验收方式。

[科研三人组](../examples/teams/research-experiment-team.yaml) 在根角色声明了两个确认点。每种确认在一份模板中最多出现一次。

```yaml
commandLogs: task-plan
root:
  # 省略其余角色和任务声明
  stages:
    - {role: research-ideation, todo: question, append: true, userReview: topic}
    - {role: research-planning, todo: plan, after: [research-ideation], readInputs: true, append: true, userReview: experiment}
```

- `topic` 要求主助手在验收时提交 `topics`，每项包含标题 `label` 和取舍 `detail`。用户选定的原项会进入 `userSelection.topic` 和交接摘要。下游仍需回读报告。
- `experiment` 依赖唯一一份附加的 `task-plan` 报告和 `commandLogs: task-plan`。若同时设置选题，则计划必须依赖选题并读取输入。可执行任务按 `phase` 依次分为 `prepare`、`smoke`、`run`、`verify`、`package`。至少保留小样和正式运行两个阶段。本机小样、正式运行和复算分别需要独立的 `logPath`。
- `devices` 只能用 `local` 或会话中 `remoteDevices[].connection` 的值缩小选择范围。缺材料、只需方案或禁止执行时，主助手用 `blocked` 说明原因。宿主依据当前授权、任务表和预留计算选项。确认后按 `userSelection.device` 和 `userSelection.budget.tasks` 执行。本机命令和获准设备的远程调用在顶层传 `taskId`，连接检查 `ssh_check` 除外。宿主在调用远程连接前剥离该字段。原有工具审批仍适用。
- 退回后，主助手把 `userFeedback` 交给原成员。用户单独填入的预算会作为 `userBudgetLimit` 随修订任务交给计划员。新报告必须重新确认。选“停在这里”或“只保留方案”会结束本轮并保留当时的报告。
- 启用后只允许按声明派发读资料和写报告的任务。选题获准前不派依赖它的角色。执行确认前禁止实验写入和命令。确认绑定本轮会话、报告任务和当次卡片，无法复用上一版的选择。等待期间页面可刷新，服务重启会中断等待。

## 可选的结构检查

子角色可以声明 `validator`。报告须提供唯一一个标记为 `json` 的围栏代码块。宿主执行预置的数据检查并将结果排成 Markdown。模板不加载自定义脚本。完整字段示例参见[研究构思与计划团队](../examples/teams/research-ideation-planning-team.yaml)。

| 检查器 | 自动检查 | 仍需审查 |
|---|---|---|
| `source-table` | 与本轮同一助手成功调用 `web_read` 得到的页面地址、题名和开头片段比对。开头 BibTeX 记录的完整题名一致且姓、名明确时标注第一作者，其他未知署名显示为“未核实” | 署名位置、论文版本、引用定位与论断是否一致，未纳入表内的引用 |
| `permutation-examples` | 按从 1 起算的读索引或写入位置复算样例。可用 `input` 指定该规则的初始对象 ID，表中分开列出取值位置和实际对象。不涉及置换时可填空数组 | 输入和预期值是否独立取自原文，能否区分两个方向 |
| `decision-table` | 最多 8 个布尔条件，枚举全部组合，拒绝漏判和重复匹配 | 判定条件是否合理，正文中的阈值、单位和边界是否与表格一致 |
| `plan-summary` | 将负责人声明的方案编号、版本、主张集合、单位、含预留总额和上限与唯一一份已验收并附加的 `task-plan` 比对 | 原始用户约束与各章节的口径是否一致 |
| `task-plan` | 检查任务编号、顺序、显式输入依赖、主张覆盖和预算加预留，逐行标注方案与版本。`reserve` 只填任务行之外的预留 | 是否漏报输入、是否与外部上限及其他章节相符，估算是否可行 |

原有研究构思与计划团队的交付范围为问题包、开题与任务拆解。终审由不同角色执行，可能仍与作者使用同一个模型。验收通过不等于研究结论已得到实验验证。

需要实际运行时，可用[科研实验助手或科研三人组](RESEARCH_EXPERIMENTS.md)。三人组复用阶段验收与任务表检查，由主助手执行获准的实验。

## 只改任务表的一部分

`task-plan` 仍接受完整清单。需要小改时，父角色向原制表助手发送 `assistant_message`。阶段状态里的 `assistantId` 指向助手实例，`id` 指向这一版待审的任务。只有同一轮、同一父角色、同一阶段和助手的上一份已完成清单可作增量修订的底稿。以本次收到的 `revisionBase.base` 为准。如果没有这个字段，提交完整清单。

例如，若只需修改核对步骤的验收条件并升版，可将下例的 `base` 替换为系统返回的任务 UUID。保留仍然适用的简短正文，宿主只继承表格中的字段。

```json
{
  "base": "143071b8-1f1b-43fb-b386-46650cf61f74",
  "version": "v2",
  "updates": [{"id": "proof", "accept": "作者和编辑已签字"}]
}
```

- 数组字段整项替换。只改版本可用 `updates: []`。同时调整行外预留时传入 `reserve`。增删任务、改变顺序或更改表头其他字段须交完整清单。产物路径可写作 `proof/{version}/draft.md`。新版本渲染时替换占位符。其他文字、单位和旧路径仍要复核。
- 宿主拒绝过期底稿、重复行和未知任务，并对重建后的整表重新验收。新表不自动获得旧版的批准。
- 父角色验收时使用这个阶段**最近一次通过的清单**比对，包括换制表助手、先交过未通过的中间稿、或因上游调整而重新派工的情况。删除任务、直接输入、依赖、行内主张或预留标记，以及改变方案 ID、单位或提高预算上限，均要求先核实。误删时退回修改。确需调整时，在 `team_review` 中增加 `"confirmChange":{"from":"<上次通过的任务 UUID>","reason":"说明影响和替代依据"}`。一个任务仍能通过其他任务间接获取某份材料，不能自动证明删去直接输入是合理的。
- 现有检查按任务 ID 和显式字段比对，无法从第一版推断缺失的任务，也无法判断自然语言中的改名、公式或变更理由是否合理。同一父角色之外没有共享验收基准。

## 估算可完成的数量

涉及样本量、产能等估算时，可在 `validator: plan-summary` 的角色上设置 `requireCapacity: true`。在负责人提交的表头里加上 `"capacity":[{"task":"proof","amount":6,"perItem":0.5}]`。这表示在任务 `proof` 的预算中取 6 小时，每份 0.5 小时，数量上限为 12。宿主按十进制数值相除并向下取整。任务与额度须有唯一对应，额度须为正且不超过对应行的成本。

将单列的预留任务标为 `isReserve: true`。该行和表外的 `reserve` 都不能用来估算数量。每项用量尚待测量时保留任务和额度，省略 `perItem`，表内显示“待测”。已启用检查的模板不能用空数组跳过校验。若工作确实不涉及数量估算，可写 `"capacity":{"notApplicable":"仅需完成一次形式证明"}`，原因会随方案展示。未启用的模板可以省略整个字段。

审查人仍需核实任务是否漏列、预留是否正确标记、估值与单位是否可信，以及文字里算出的数量是否与表格一致。多人共同使用一份资源时，也要核对任务之间是否重复分配。

## 回归测试

```sh
npx vitest run tests/direct-team-stages.spec.ts tests/team-confirmation.spec.ts tests/direct-harness.spec.ts tests/workspace-request-cards.spec.ts
npm run typecheck
npm run build:workspace
npm run build:workspace
```

集成用例使用可控的模型响应与本地网页工具夹具，覆盖编辑团队及全套科研模板。评估真实模型时应另行保存输入、模板版本、角色调用、打回原因、实际交付和耗时。
