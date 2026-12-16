# Personal Roppo memory

A direct conversation is the stable identity of a personal Roppo. Each delivery uses the owner's bot ID, the original sender, the receiving room and the specific message. A room thread is never a personal identity. The separate managed [agent memory](../operations/maintenance.md) authority remains in force for managed workspaces. When that authority is unavailable, managed rooms receive no saved facts.

## User controls

| Direct chat | Effect |
| --- | --- |
| 请记住，春展的项目代号是青柚 | Make an ordinary fact available in this Bot's other chats, including owner-initiated group turns. |
| 只在私聊记住，春展的底色是蓝色 | Keep the note within this owner's direct chat. Mark a previous fact with 这条只留在私聊. |
| 春展的项目代号改为白桦 | Replace the active version. This-time instructions apply only to the current request. |
| 你记得我什么？ | Review saved material. The direct-only `roppo_manage.recall` tool supports text filtering and offset pagination. |
| 忘记春展的项目代号 | Withdraw matching notes and invalidate cached context. Ambiguous matches require clarification. |
| 忘记所有记忆 | Withdraw this Bot's notes, including shared profile entries it contributed. |
| 重置会话 | Start a fresh model context. This retains saved facts and existing messages. Existing history deletion controls keep their separate effects. |
| 开启自动学习 / 关闭自动学习 / 恢复自适应记忆 | Opt this Bot into background extraction, use explicit-only writes or return to adaptive learning. A host's explicit-only setting cannot be overridden in Chat. |

Only short, recognized name, time zone and language fields cross between the same owner's personal Bots. A manual profile name has priority. Ordinary room facts explicitly saved by a named recipient can return to its owner's private chat and that same room. Leaving removes those references. Broadcasts, other Bots, quoted text and card answers cannot write a personal fact. A private reply requested from a group changes where the answer is sent. Its input is still a room turn. Published messages remain available under their original room history permissions.

## Retrieval and learning

The notebook stores source references, version numbers, hashed attribute keys, scope, evidence and expiry. On first use, an existing legacy index, even an empty one, is authoritative. A pre-index host with no such record uses the old bounded bootstrap. There is no bulk re-learning from old transcripts. New facts are not evicted after 40 entries. Reading rechecks the source, owner, role, membership, cleanup state, expiry and revision. Exact identifiers, lexical matches and optional cosine ranks are combined within a byte budget. Scoped tools never get full access to the owner's other chats.

The default `adaptive` mode uses explicit saves, stated preferences, model-selected literal excerpts, and independent repetitions of some style requests. Pending examples expire after 14 days, promoted repetitions and background deductions after 90 days. Short summaries select relevant earlier messages and decisions from bounded, currently authorized history. The work log references user confirmations, delivered file receipts and selected host-observed tool outcomes (including failures) for up to a year. A successful answer alone never establishes a completed task.

In `auto` mode, eligible direct messages can be classified asynchronously by the turn's selected model without tools. The classifier can select an exact excerpt for a private note, cannot replace an existing fact, and is charged against a daily owner limit. The queue stores source IDs and digests. A changed source, permissions or memory generation invalidates the job. Classifier failure leaves the interaction intact. Model-selected facts and keyword rules can miss paraphrases or classify ambiguous wording incorrectly. Review consequential facts against their source.

## Host settings

Optional top-level `roppoMemory` settings use the following shape.

```json
{
  "roppoMemory": {
    "enabled": true,
    "writeMode": "adaptive",
    "workLog": true,
    "maxCallsPerDay": 32,
    "interestThreshold": 3,
    "localModelDirectory": "/absolute/path/to/bert-compatible-safetensors"
  }
}
```

Omit `localModelDirectory` for lexical retrieval without Python. The optional local encoder uses `python3`, PyTorch and Transformers with an existing local CLS embedding model. It downloads nothing and listens on no port. The host preloads local weights on startup and when users subscribe to chats. The worker exits after three idle minutes. A query during loading can fall back to lexical retrieval after 1.8 seconds. Its cache is process-local. Alternatively supply an explicit `embedding` object with `url`, `model` and optional `apiKeyEnv` for an OpenAI-style batch embedding endpoint. This sends eligible queries and public facts to that endpoint. Only configure a trusted destination. Never configure both providers. An error or timeout falls back to authorized lexical results. Disable cross-session retrieval with `enabled: false`. A previously used provider conversation can still have ordinary chat history.

## Roppo 的个人工作经验

在具名助理的私聊中，点侧栏底部的日历按钮「助理工作」，再选「工作经验」。桌面左侧选择条目，右侧查看条件、例外和来源。手机需要先展开侧栏，点一条经验进入详情，点左上角的返回按钮回到原来的位置。

在详情底部可以停用或恢复单条经验。展开「更多详情」可锁定使用中的经验，并按实际内容查看程序、版本差异和使用记录。

点「助理工作」右上角的「助理设置」，可分别控制「学习新经验」和「参考已有经验」。关闭后，点列表上方的提示也可重新开启。已有经验时，设置中会显示「清空工作经验」，点击后还需再次确认。

此功能沿用个人记忆和工作记录设置。系统设置停用个人记忆、禁用工作记录或只允许显式记忆时，私有经验通道关闭。

## 可以怎样使用

- 直接做任务。使用工具、私人长期委托、静默观察和部分后续纠正都可以触发复盘。也可以对助理说「复盘一下刚才的做法，看看什么条件变化时会失效」。是否提炼、提炼哪些方法，由助理决定。
- 想核对影响时，要求助理选一个容易产生不同结论的例子，对比提供与隐藏建议时的答案。两边只看同一份独立问题，都没有工具。助理提出的答案只能用于自测。
- 想复用一个做法时，助理可以保存文字方法，也可以写只接收和返回 JSON 数据的 JavaScript 程序。新程序需通过自己提出的样例。可以从旧版建立分支，在不同条件下分别使用。版本不会自动接管已安排的任务。
- 「学习新经验」控制新增和复盘。「参考已有经验」控制后续任务能否取用经验和方法。两者都关闭后，助理仍可按原有产品能力处理请求。关闭学习期间不累计使用统计。
- 「停用」针对单条建议或版本。「恢复并锁定」可恢复旧版本的可见性，阻止模型自行停用。锁定不强制使用，也无法绕过来源删除、过期或访问权限。
- 在原私聊中发「清空短期上下文」会重置模型会话，保留长期经验。「忘记某主题」沿用个人记忆的匹配规则，按来源、文字和依赖撤回。匹配无法保证涵盖语义相似的所有说法。需要整体移除时可在面板确认清空。清空工作经验仍保留原对话，清空后仍可再次学习。

## 保存和对照

方法工具创建和分支操作只暂存版本。最终提交时再次检查来源、权限、版本依赖与隐私规则。请以同条回复里的保存回执为准。回执记录当次结果，之后撤回或过期，以工作经验列表为准。普通复盘不产生保存提示。

- 用 `roppo_method.fork` 创建可并存的版本。更正时可以另给出 `revises`、`scope` 和 `effectiveFrom`，分别记录修订对象、适用范围和生效条件。可以从较早版本再开分支，在新范围内恢复原做法。由助理结合任务判断适用性，保留历史版本。
- `roppo_experience.compare` 的 `id` 指定建议或方法版本，`againstId` 指定对照对象。填 `case` 表示使用原始请求，省略表示不提供额外经验。两边分别运行，结果中 `with` 表示本条匹配，`without` 表示对照组匹配。
- 语言任务使用 `question`。只有显式选择 `check=exact` 或 `check=json` 并给出 `expected` 才按字面或 JSON 判自测结果。没有依据时只记录差异。
- 两个可执行版本使用相同的 `input`，可选 `expected`，均为 JSON 字符串。也可以把本次用户请求中的完整样例逐字传给 `example`，如 `{"input":[3,-1],"expected":2}`。样例来源标注不意味着用户认可了方法，试验记录只保留对象、摘要和判定。原始对话仍按聊天记录策略保留。

## 实现边界

1. 前台在成功回复或有效的静默检查结算时提交记录。取消、过期、失败和回滚不发布新版本。记录引用原请求、回答或委托核验及工具完成状态，回答声明未经独立验证。模型只收到必要片段，写入和读取时重新校验来源。用户、助理、入口、项目绑定及撤回代次限制复用。项目名仅出现在自然语言中时由模型判断适用性。
2. 不向群、其他助理、委派子任务直接下发私人经验。带群来源的委托及调用过 roppo_manage 的结果不进入这条学习链。托管 Router 只从其已有权限、召回和上下文预算范围内投影验收经验，沿用原有证据版本。两个入口没有互读私库。
3. 私聊按时间从新到旧分别提供经验和方法，每类保留最初三条，在 4,608 字节内继续加入完整条目，每类最多 12 条。前三条即使超出预算也保留。经验保留带来源标记的原话节选，方法的程序和试验详情按需查阅。更早的条目仍可通过工具翻页查看。roppo_experience 支持 list、inspect、reflect、use、reject 和 compare。roppo_method 支持 list、inspect、create、fork 和 run。没有混合检索、业务场景分发表、强制采用或按胜率自动替换。展示、查阅、主动声明采用、实际运行和模拟结果分别计数，均不能代替任务验收。
4. 复盘通常在提交一分钟后具备调度资格。按用户共享 roppoMemory.maxCallsPerDay 日预算，未配置时为 32 次。一次复盘占一次。语言对照占两次。两个现成程序在隔离环境内对照不消耗模型调用。预算不足的复盘延后。发现反证时，助理可停用已提供的假设。原版和例外仍可查看。自动转入正式 SavedSkills、修改模型权重和任意外部执行均不在此功能内。
5. 经验有效期为来源记录后 365 天。常规保留最近 64 个任务和最近 64 条产生建议的任务，另保留版本、锁定项、反证和必要的直接前序来源。过期表示不能再调用，物理清理由保留、删除和历史清理机制负责。统计反映尚可核对的历史。

## 升级与回退

记忆格式标记从 2 升至 3，原事实 ID、状态和学习策略保持不变。旧程序会拒绝读取格式 3，避免忽略临时适用范围等新增语义。升级前停机备份完整状态；回退使用升级前备份与对应旧程序，不手工把格式标记改回 2。升级后的任务进度与外部效果仍按现有备份恢复约束处理。
