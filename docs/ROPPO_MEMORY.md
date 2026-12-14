# Personal Roppo memory

A direct conversation is the stable identity of a personal Roppo. Each delivery uses the owner's bot ID, the original sender, the receiving room and the specific message. A room thread is never a personal identity. The separate managed [agent memory](AGENT_MEMORY.md) authority remains in force for managed workspaces. When that authority is unavailable, managed rooms receive no saved facts.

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

See [Private working methods and evidence (Chinese)](ROPPO_EXPERIENCE.zh-CN.md) for the separate learning and application controls, trial limits, and schema 29 restore requirements.

## Upgrades and verification

Creating or retracting a durable notebook fences older hosts with SQLite schema 28. Before upgrading, back up the database and `memory-revocations.jsonl` together. Never lower the schema manually. To roll back functionality use the switches on a compatible release. A restored host reconciles the latest ledger before serving. Historical backups cannot recreate later grants or private content. The existing room/session restore checks still apply.

Run `npx vitest run tests/roppo-memory.spec.ts tests/direct-harness.spec.ts` and the managed memory, backup and history suites. For a live check use separate test Bots and an empty room. Inspect `roppo-recall` records by run ID for source IDs, visibility, versions, retrieval method and bytes. Check actual answers separately. Do not treat a value repeated from an accessible group transcript as a hit from another Bot's notebook.
