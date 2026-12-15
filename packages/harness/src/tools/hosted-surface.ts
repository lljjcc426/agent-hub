import { ToolOutcomeUnknownError } from '../contracts/errors.js'
import type { Json, JsonObject, ToolDefinition } from '../contracts/index.js'
import { schemaCompiler, schemaError } from '../runtime/registry.js'
import { codeTool, runToolProgram } from './code-mode.js'
import { definitionJson, describeTool, findTools, searchTools, toolSummary } from './catalog.js'
import { originalPage } from './results.js'

export interface HostedSurfaceOptions<R> {
  tools: readonly ToolDefinition[]
  inline: readonly string[]
  /** Specialized tools remain searchable without switching existing callers to a compact catalog. */
  discoveryOnly?: readonly string[]
  /** Keep these names callable, but provide their full parameter lists via tool_describe. */
  lazySchemas?: readonly string[]
  /** Per-tool inline limits for frequently used, structured dispatch controls. */
  inlineSchemaBytes?: Readonly<Record<string, number>>
  /** Advertise a simpler contract while keeping discovery and execution on the canonical definition. */
  modelSchemas?: ReadonlyMap<string, JsonObject>
  threshold: number
  maxCalls: number
  codeMode: boolean
  programTools?: readonly string[]
  aliases?: Readonly<Record<string, string>>
  signal?: AbortSignal
  pageBytes: number
  unavailableTool?(name: string): string
  invalidArguments?(name: string, args: unknown, issue: string): string
  read(name: string): boolean
  invoke(name: string, args: JsonObject, id: string, signal?: AbortSignal): Promise<R>
  text(value: string, success: boolean): R
  programInput(result: R, callId: string): Promise<Json>
}

const routes = (['read', 'write'] as const).map((effect) => ({
  name: 'tool_' + effect,
  description: 'Call a discovered ' + effect + ' tool using its exact arguments.',
  inputSchema: {
    type: 'object',
    required: ['name', 'args'],
    additionalProperties: false,
    properties: { name: { type: 'string' }, args: { type: 'object', additionalProperties: true } },
  } as JsonObject,
}))
const fixedSearch = {
  ...searchTools,
  description:
    'Find available tools by purpose. Use tool_describe for exact arguments, then tool_read or tool_write.',
}
const descriptionLimit = 2048

/** Provider protocols that fix their function list for a turn use dispatch controls for discoveries. */
export function createHostedToolSurface<R>(options: HostedSurfaceOptions<R>) {
  const { text } = options
  const byName = new Map(options.tools.map((t) => [t.name, t]))
  const programTools = options.programTools?.filter((name) => byName.has(name)) ?? [...byName.keys()]
  const resolveName = (name: string) =>
    byName.has(name) || !options.aliases || !Object.hasOwn(options.aliases, name)
      ? name
      : options.aliases[name]!
  const reserved = [fixedSearch, describeTool, codeTool, ...routes].map((t) => t.name)
  if (reserved.some((name) => byName.has(name))) throw new Error('A tool conflicts with a harness control')
  const compile = schemaCompiler()
  const inline = new Set(options.inline)
  const deferred = new Set(options.discoveryOnly?.filter(name=>byName.has(name)))
  const compact = byName.size - deferred.size > options.threshold
  const hiddenTool = (tool: ToolDefinition) => deferred.has(tool.name) || (compact && !inline.has(tool.name))
  const discover = compact || deferred.size > 0
  const compactSchema = (tool: ToolDefinition) =>
    options.lazySchemas?.includes(tool.name) || Buffer.byteLength(JSON.stringify(tool)) > (options.inlineSchemaBytes?.[tool.name] ?? descriptionLimit)
  const describe = discover || !!options.modelSchemas?.size || options.tools.some(compactSchema)
  const hidden = options.tools.filter(hiddenTool)
  const definitions = options.tools
    .filter(t => !hiddenTool(t))
    .map(tool => {
      const inputSchema = options.modelSchemas?.get(tool.name)
      return inputSchema ? { ...tool, inputSchema } : tool
    })
    .map((tool) =>
      compactSchema(tool)
        ? {
            name: tool.name,
            description: toolSummary(tool.description) + ' Use tool_describe for parameters.',
            inputSchema: { type: 'object', additionalProperties: true } as JsonObject,
          }
        : tool,
    )
  const controls = [
    ...(discover
      ? [
          fixedSearch,
          ...routes.filter((t) => hidden.some((h) => options.read(h.name) === (t.name === 'tool_read'))),
        ]
      : []),
    ...(describe ? [describeTool] : []),
    ...(options.codeMode && byName.size ? [codeTool] : []),
  ]
  const control = new Map(controls.map((t) => [t.name, t]))
  const offered = new Set(definitions.map((t) => t.name))
  const invalid = (message: string) => text(message, false)
  let calls = 0
  function validate(spec: ToolDefinition, args: unknown) {
    const valid = compile(spec.inputSchema)
    return valid(args) ? undefined : schemaError(valid).message
  }
  function describeResult(name: string, offset?: number) {
    const tool = byName.get(name) ?? control.get(name)
    if (!tool) return invalid(options.unavailableTool?.(name) ?? 'Tool unavailable')
    const raw = JSON.stringify(definitionJson(tool))
    const render = (body: string) => text(body, true)
    const full = render(raw)
    if (offset === undefined && Buffer.byteLength(JSON.stringify(full)) <= options.pageBytes) return full
    const start = offset ?? 0
    if (start >= [...raw].length) return invalid('Offset outside the tool definition')
    let count = Math.max(1, Math.min(2048, options.pageBytes))
    while (true) {
      const page = render(JSON.stringify({ name, ...originalPage(raw, { offset: start, limit: count }) }))
      if (Buffer.byteLength(JSON.stringify(page)) <= options.pageBytes) return page
      if (count === 1) return invalid('Tool page exceeds the inline budget')
      count = Math.max(1, Math.floor(count / 2))
    }
  }
  const invoke = async (name: string, args: unknown, id: string, signal?: AbortSignal) => {
    const spec = byName.get(name)
    if (!spec) return invalid('Tool unavailable in this task')
    const issue = validate(spec, args)
    if (issue) return invalid(options.invalidArguments?.(name, args, issue) ?? issue)
    return options.invoke(name, args as JsonObject, id, signal)
  }
  return {
    tools: [...definitions, ...controls],
    guidance: discover
      ? fixedSearch.description
      : describe
        ? 'Use tool_describe for full parameters when needed.'
        : '',
    async call(name: string, args: unknown, id: string): Promise<R> {
      options.signal?.throwIfAborted()
      if (++calls > options.maxCalls) return invalid('Tool-call budget exhausted')
      const spec = control.get(name)
      if (!spec)
        return offered.has(name)
          ? invoke(name, args, id)
          : invalid(options.unavailableTool?.(name) ?? 'Tool unavailable. Search the current catalog.')
      const issue = validate(spec, args)
      if (issue) return invalid(issue)
      const input = args as JsonObject
      if (name === fixedSearch.name)
        return text(
          JSON.stringify(
            findTools(hidden, String(input.query)).map((t) => ({
              name: t.name,
              effect: options.read(t.name) ? 'read' : 'write',
              description: toolSummary(t.description),
            })),
          ),
          true,
        )
      if (name === describeTool.name)
        return describeResult(resolveName(String(input.name)), input.offset as number | undefined)
      if (name !== codeTool.name) {
        const target = resolveName(String(input.name))
        if (offered.has(target) || !byName.has(target) || options.read(target) !== (name === 'tool_read'))
          return invalid('Tool unavailable for this operation')
        return invoke(target, input.args, id)
      }
      try {
        const result = await runToolProgram(String(input.source), {
          signal: options.signal,
          names: programTools,
          aliases: options.aliases,
          outputBytes: 128 * 1024,
          invoke: async (target, parameters, index, signal) => {
            if (++calls > options.maxCalls) throw new Error('Tool-call budget exhausted')
            const childId = id + ':code:' + index
            const result = await invoke(target, parameters, childId, signal)
            return options.programInput(result, childId)
          },
        })
        return text(JSON.stringify(result), true)
      } catch (error) {
        options.signal?.throwIfAborted()
        if (error instanceof ToolOutcomeUnknownError) return invalid(error.message)
        return invalid('Tool program stopped. Inspect its recorded calls before retrying.')
      }
    },
  }
}
