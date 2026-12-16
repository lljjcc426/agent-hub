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

// The SDK can reject a proposal before the hosted surface is entered. Use
// the exact advertised contract in both paths, never the raw project policy.
export function delegationRejection(args: unknown, schema: unknown): string | undefined {
  if (!args || typeof args !== 'object' || !('tasks' in args) || !Array.isArray(args.tasks)) return
  const properties = (schema as {properties?:{tasks?:{items?:{properties?:Record<string,unknown>}}}} | undefined)
    ?.properties?.tasks?.items?.properties
  if (!properties) return
  const failure = (status:string, error:string, nextAction:string) =>
    JSON.stringify({ status, error, executed:false, retryable:false, nextAction })
  for (const task of args.tasks) {
    if (!task || typeof task !== 'object') continue
    if ('workspaceTask' in task)
      return failure('unsupported_workspace_mode','workspaceTask is not a delegation parameter.',
        'Remove workspaceTask. Permissions are inherited. Use only the fields in the current tool definition.')
    for (const key of ['commands','inputs','snapshotOnly','startingPaths','localFileAccess','createFiles','proposeEdits','browser','sharedWord','requires','connectorReads']) {
      if (key in task && !Object.hasOwn(properties,key))
        return failure('delegation_grant_unavailable',key+' is unavailable under the current grant.',
          'Do not retry or redelegate for more permissions. Return available work and the missing capability to the parent or user.')
    }
  }
}

export function delegationReceipt(call:{name:string;arguments:string},text:string,schema:unknown) {
  if (call.name!=='direct_delegate' || !text.includes('invalid_arguments')) return text
  try { return delegationRejection(delegationArguments(JSON.parse(call.arguments)),schema) ?? text }
  catch { return text }
}

// Older templates may still use startingPaths/files. Accept the aliases at
// admission only when the advertised tool already grants project inputs.
// Direct still validates the full grant, including mutual exclusion.
export function delegationValidationSchema<T>(schema:T):T {
  const props=(schema as any)?.properties?.tasks?.items?.properties
  if(!props?.inputs || !props.snapshotOnly)return schema
  const copy=structuredClone(schema)
  const fields=(copy as any).properties.tasks.items.properties
  fields.startingPaths??=fields.inputs
  fields.files??=fields.inputs
  return copy
}
