import type { ModelUsage, RunStore } from '../contracts/index.js'

/** Aggregate exact, available receipts across all tasks and attempts. Coverage counts distinguish unknown usage from zero. */
export function runMetrics(store: RunStore, principal: string, runId: string) {
  const run = store.get(principal, runId)
  if (!run) throw new Error('Run not found')
  const tasks = new Set<string>(),
    attempts = new Set<string>()
  const childrenCreated = new Set<string>(), childrenInferred = new Set<string>(), childrenCompleted = new Set<string>()
  const inference = {
    started: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    metered: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReported: 0,
    cachedInputTokens: 0,
    costReported: 0,
    costMicros: 0,
    totalDurationMs: 0,
  }
  const tools = { started: 0, completed: 0, rejected: 0, failed: 0, uncertain: 0, reconciled: 0 }
  let after = 0
  // Read through the last available page in sequence order.
  // A selective retry keeps historical receipts; a new snapshot can observe later events.
  for (;;) {
    const events = store.events(principal, runId, after, 500)
    for (const event of events) {
      after = event.sequence
      if (event.type === 'task.started') tasks.add(event.taskId)
      if (event.taskId !== runId) {
        if (event.type === 'task.started') childrenCreated.add(event.taskId)
        if (event.type === 'model.started') childrenInferred.add(event.taskId)
        if (event.type === 'task.completed') childrenCompleted.add(event.taskId)
      }
      if (typeof event.data.attemptId === 'string') attempts.add(event.data.attemptId)
      if (event.type === 'model.started') {
        inference.started++
        continue
      }
      if (['model.completed', 'model.failed', 'model.cancelled'].includes(event.type)) {
        if (event.type === 'model.completed') inference.completed++
        else if (event.type === 'model.cancelled') inference.cancelled++
        else inference.failed++
        if (typeof event.data.durationMs === 'number') inference.totalDurationMs += event.data.durationMs
        const u = event.data.usage as ModelUsage | undefined
        if (u && typeof u.inputTokens === 'number' && typeof u.outputTokens === 'number') {
          inference.metered++
          inference.inputTokens += u.inputTokens
          inference.outputTokens += u.outputTokens
          if (u.cachedInputTokens !== undefined) {
            inference.cacheReported++
            inference.cachedInputTokens += u.cachedInputTokens
          }
          if (u.costMicros !== undefined) {
            inference.costReported++
            inference.costMicros += u.costMicros
          }
        }
      }
      switch (event.type) {
        case 'tool.started':
          tools.started++
          break
        case 'tool.completed':
          tools.completed++
          break
        case 'tool.rejected':
          tools.rejected++
          break
        case 'tool.failed':
          tools.failed++
          break
        case 'tool.unknown':
          tools.uncertain++
          break
        case 'tool.reconciled':
          tools.reconciled++
          break
      }
    }
    if (events.length < 500) break
  }
  const children = { created: childrenCreated.size, withInference: childrenInferred.size, completed: childrenCompleted.size }
  return { runId, children, eventsThrough: after, tasks: tasks.size, observedAttempts: attempts.size, inference, tools }
}
