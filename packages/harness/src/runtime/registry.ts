import { ModelProviderError } from '../providers/errors.js'
import { fileOperation, type FileOperation } from '../contracts/file-operation.js'
import { Ajv, type ValidateFunction } from 'ajv'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { maxResultBytes, type HarnessTool, type Json, type JsonObject, type ToolCall, type ToolDefinition } from '../contracts/index.js'
export { maxResultBytes }
export function requiredText(name: string, value: string, limit: number): void {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > limit) {
    throw new Error(`Invalid ${name}`)
  }
}

// Preserve the byte limit and keep the cut on a complete Unicode code point.
export function excerpt(text: string, limit = maxResultBytes): string {
  const bytes = Buffer.from(text)
  if (bytes.length <= limit) return text
  const suffix = `\n[truncated: ${bytes.length} bytes total]`
  let end = limit - Buffer.byteLength(suffix)
  while ((bytes[end]! & 0xc0) === 0x80) end--
  return bytes.toString('utf8', 0, end) + suffix
}

export function errorMessage(error: unknown): string {
  return excerpt(error instanceof Error ? error.message : String(error), 2048)
}

export function taskErrorMessage(error: unknown): string {
  if (!(error instanceof ModelProviderError)) return errorMessage(error)
  return excerpt(error.message + ' [' + error.category +
    (error.details.requestId ? ', request ' + error.details.requestId : '') + ']', 2048)
}

export function canonical(value: Json): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  return (
    '{' +
    Object.keys(value)
      .sort()
      .map((key) => JSON.stringify(key) + ':' + canonical(value[key]!))
      .join(',') +
    '}'
  )
}

export interface Registered {
  spec: ToolDefinition
  fileOperation?: FileOperation
  effect: HarnessTool['effect']
  execute: HarnessTool['execute']
  validate: ValidateFunction
}

/** A single field and reason are enough for the next call to correct its arguments. */
export function schemaError(validate: ValidateFunction) {
  const issue = validate.errors?.[0]
  const field = issue?.instancePath || issue?.params.additionalProperty || 'arguments'
  const choices = issue?.keyword === 'enum' && issue.params.allowedValues
  const reason = Array.isArray(choices) && choices.length <= 6 && choices.every(value => typeof value === 'string')
    ? 'must be one of ' + choices.join(', ') : issue?.message
  const detail = issue ? excerpt(String(field) + ' ' + reason, 160) : 'Check the tool schema.'
  return new Error('invalid_arguments: ' + detail)
}

// Schema formats are annotations. A tool enforces domain-specific constraints at use time.
export function schemaCompiler() {
  const config = { ownProperties: true, addUsedSchema: false, strictTypes: false, validateFormats: false }
  const draft7 = new Ajv(config)
  let modern: Ajv2020 | undefined
  const compiled = new Map<string, ValidateFunction>()
  return (schema: JsonObject) => {
    const key = canonical(schema)
    let validate = compiled.get(key)
    if (!validate) {
      const compiler =
        schema.$schema === 'https://json-schema.org/draft/2020-12/schema'
          ? (modern ??= new Ajv2020(config))
          : draft7
      validate = compiler.compile(schema)
      if ('$async' in validate && validate.$async) throw new Error('Async tool schemas are unsupported')
      compiled.set(key, validate)
    }
    return validate
  }
}

export function register(
  tools: readonly HarnessTool[],
  compile: ReturnType<typeof schemaCompiler>,
): Map<string, Registered> {
  const result = new Map<string, Registered>()
  for (const tool of tools) {
    if (
      !/^[A-Za-z0-9_-]{1,64}$/.test(tool.name) ||
      [
        'delegate',
        'context_recall',
        'apply_artifact',
        'read_artifact',
        'spawn_tasks',
        'wait_tasks',
        'task_result',
        'message_task',
        'message_peer',
        'team_board',
        'stop_task',
      ].includes(tool.name) ||
      result.has(tool.name)
    ) {
      throw new Error(`Invalid or duplicated tool name: ${tool.name}`)
    }
    if (tool.effect !== 'read' && tool.effect !== 'write') throw new Error(`Invalid effect: ${tool.name}`)
    const spec = {
      name: tool.name,
      description: tool.description,
      inputSchema: structuredClone(tool.inputSchema),
    }
    result.set(tool.name, {
      spec,
      fileOperation: fileOperation(tool),
      effect: tool.effect,
      execute: tool.execute.bind(tool),
      validate: compile(spec.inputSchema),
    })
  }
  return result
}

export function checkCalls(calls: ToolCall[], seen: Set<string>, maxInputBytes: number) {
  for (const call of calls) {
    requiredText('tool call ID', call?.id, 256)
    requiredText('tool name', call.name, 256)
    requiredText('tool arguments', call.arguments, maxInputBytes)
    if (seen.has(call.id)) throw new Error('Repeated tool call ID in this task')
    seen.add(call.id)
  }
}

export function parseArgs(call: ToolCall): JsonObject {
  const args: Json = JSON.parse(call.arguments)
  if (args === null || Array.isArray(args) || typeof args !== 'object') throw new Error('Expected an object')
  return args
}
