// This reducer implements only a literal, whole-snapshot filename/reference inventory.
const sameSet = (a, b) => Array.isArray(a) && a.length === b.length &&
  new Set(a).size === b.length && b.every(path => a.includes(path))

export function certifiedRow(args, observation, revisions, expectedPaths) {
  if (!sameSet(Object.keys(revisions), expectedPaths) || !Object.values(revisions).every(v => typeof v === 'string')) return null
  if (typeof args.query !== 'string' || !args.query || args.regex === true || (args.offset ?? 0) !== 0 ||
      ![undefined, '', '.', './'].includes(args.directory) ||
      (args.paths !== undefined && (!Array.isArray(args.paths) ||
        (args.paths.length !== 0 && !sameSet(args.paths, expectedPaths))))) return null
  if (!Array.isArray(observation.matches) || observation.nextOffset !== null || observation.unreadableFiles) return null
  const refs = new Set()
  for (const group of observation.matches) {
    if (!Object.hasOwn(revisions, group.path) || group.revision !== revisions[group.path] ||
        !Array.isArray(group.hits) || group.hits.length === 0) return null
    for (const hit of group.hits) {
      if (!Number.isSafeInteger(hit.line) || hit.line < 1 || typeof hit.snippet !== 'string' || !hit.snippet.startsWith(args.query)) return null
      const ref = group.path + ':' + hit.line
      if (refs.has(ref)) return null
      refs.add(ref)
    }
  }
  const names = expectedPaths.filter(path => path.split('/').at(-1) === args.query).sort()
  return { names, refs: [...refs].sort() }
}

export function reduceReports({ reports, read, events, runId, assignments, paths, withheld }) {
  if (!Array.isArray(reports) || reports.length !== Object.keys(assignments).length ||
      new Set(reports.map(r => r.taskId)).size !== reports.length) return null
  const rows = new Map(), seenRoles = new Set()
  let commonVersions
  for (const { taskId, status } of reports) {
    const task = read('task/' + taskId)
    if (status !== 'completed' || task?.phase !== 'done' || task.report?.status !== 'completed' || task.plan.parentId !== runId) return null
    const role = Object.keys(assignments).find(key => task.plan.provider === 'local-qwen/' + key)
    if (!role || seenRoles.has(role)) return null
    seenRoles.add(role)
    const inputs = read('inputs/' + taskId)?.files
    if (!inputs) return null
    const revisions = Object.fromEntries(Object.entries(inputs).map(([path, file]) => [path, file?.revision]))
    if (!sameSet(Object.keys(revisions), paths)) return null
    const versions = paths.map(path => revisions[path])
    if (commonVersions && commonVersions.some((version, i) => version !== versions[i])) return null
    commonVersions = versions
    const argsById = new Map(), ambiguous = new Set()
    const own = events.filter(e => e.taskId === taskId && e.data.attemptId === task.plan.attemptId)
    for (const e of own.filter(e => e.type === 'model.completed')) {
      const reply = read('model/' + taskId + '/' + e.data.round)?.reply
      for (const call of reply?.calls ?? []) {
        if (argsById.has(call.id)) ambiguous.add(call.id)
        if (call.name === 'file_search') argsById.set(call.id, call.arguments)
      }
    }
    for (const e of own.filter(e => e.type === 'tool.completed' && e.data.name === 'file_search')) {
      const receipt = read('tool/' + e.data.operationId)
      if (!receipt || receipt.phase !== 'done' || receipt.taskId !== taskId || receipt.attemptId !== task.plan.attemptId ||
          receipt.operationId !== e.data.operationId || receipt.callId !== e.data.callId ||
          receipt.name !== 'file_search' || receipt.outcome !== 'tool.completed' || ambiguous.has(receipt.callId)) continue
      const raw = argsById.get(receipt.callId)
      if (!raw) continue
      const args = JSON.parse(raw)
      if (!assignments[role].includes(args.query) || args.query === withheld) continue
      const row = certifiedRow(args, JSON.parse(receipt.content), revisions, paths)
      if (!row) continue
      if (rows.has(args.query) && JSON.stringify(rows.get(args.query)) !== JSON.stringify(row)) return null
      rows.set(args.query, row)
    }
  }
  const expected = Object.values(assignments).flat()
  if (rows.size !== expected.length || !expected.every(key => rows.has(key))) return null
  return Object.fromEntries(expected.map(key => [key, rows.get(key)]))
}
