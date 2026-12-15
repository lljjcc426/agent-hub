// Some providers JSON-encode structured fields twice. Only unwrap the known
// envelope. Nested task grants, arbitrary strings and numeric flags stay strict.
export function delegationArguments(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const input = value as Record<string, unknown>
  let tasks = input.tasks
  if (typeof tasks === 'string') {
    if (!tasks.trimStart().startsWith('[')) return value
    try { tasks = JSON.parse(tasks) } catch { return value }
  }
  if (!Array.isArray(tasks)) return value
  const result: Record<string, unknown> = { ...input, tasks }
  for (const key of ['background', 'wakeOnCompletion'] as const) {
    const flag = input[key]
    if (flag === 'true' || flag === 'false') result[key] = flag === 'true'
  }
  return result
}

// The SDK validates before invoking host tools. Keep the provider's original
// wire history and call ID, normalizing only the copy sent to the dispatcher.
export function delegationWireArguments(raw: string): string {
  try {
    const input = JSON.parse(raw)
    const args = delegationArguments(input)
    return args === input ? raw : JSON.stringify(args)
  } catch {
    return raw
  }
}
