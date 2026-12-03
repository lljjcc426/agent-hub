import {
  toolSummary,
  findTools,
  createToolSchemaCompiler,
  toolSchemaError,
  type JsonObject,
} from '#roppo-harness'
import { isParallelRead } from './tool-dispatch.ts'
import { z } from 'zod'
import { fitResourcePage, protocolBytes, textPage } from './context-budget.ts'
import type { ModelRequest, ToolSpec } from './model.ts'
import { toolDescriptionName } from './tool-dispatch.ts'

const descriptionInput = z
  .object({ name: z.string().min(1).max(128), offset: z.number().int().nonnegative().optional() })
  .strict()
const describeTool: ToolSpec = {
  type: 'function',
  name: toolDescriptionName,
  description:
    'Read one available Roppo tool’s full instructions and argument schema by name. If paginated, read the nextOffset with this tool until it is null.',
  inputSchema: z.toJSONSchema(descriptionInput, { target: 'draft-7', io: 'input' }),
}

// These tools start a Chat turn or read a retained receipt, including after compaction.
const inlineTools = new Set(['chat_opening', 'router_read', 'superagent_read'])
// Frequent Worker calls have small, stable schemas. Keep validating them on the host
// even when the current provider also receives their full definitions.
const workerInlineTools = new Set(['superagent_shell', 'superagent_status'])
const deferredInput = { type: 'object', properties: {}, additionalProperties: true }
const instructions =
  '\nUse the current inline tool definitions directly. For tools with only a summary, call tool_describe when you need their full parameters or instructions. Reuse definitions already read in this activation.'

const textResult = (text: string, success = true) => ({
  success,
  contentItems: [{ type: 'inputText' as const, text }],
})

/** Keep the dispatch names and full validators on the host. Only the model-facing definitions are shortened. */
export function withProgressiveTools(request: ModelRequest): ModelRequest {
  const { tools, onTool, onActive, signal } = request
  if (!onTool || !tools?.some((tool) => !inlineTools.has(tool.name))) return request
  const available = new Map(tools.map((tool) => [tool.name, tool]))
  const resultBudget = Math.min(24 * 1024, request.contextBudget?.toolReserveBytes ?? Infinity)
  const inline = new Set(inlineTools)
  if (request.managed && request.role === 'worker' && !request.ephemeral) {
    // Keep optional definitions together within the space allowed for one lookup.
    let remaining = resultBudget
    for (const tool of tools) {
      if (!workerInlineTools.has(tool.name)) continue
      const bytes = protocolBytes(tool)
      if (bytes > remaining) continue
      inline.add(tool.name)
      remaining -= bytes
    }
  }
  const compact =
    tools.length > 32 &&
    !tools.some((t) => ['tool_search', 'tool_read', 'tool_write', toolDescriptionName].includes(t.name))
  const meta = (
    name: string,
    description: string,
    properties: Record<string, unknown>,
    required: string[],
  ): ToolSpec => ({
    type: 'function',
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
  })
  const search = meta(
    'tool_search',
    'Find allowed tools by name or purpose. Use tool_describe for complete parameters, then tool_read or tool_write.',
    { query: { type: 'string', minLength: 1, maxLength: 256 } },
    ['query'],
  )
  const callSpec = (effect: 'read' | 'write') =>
    meta(
      'tool_' + effect,
      'Call a discovered ' + effect + ' tool with its exact validated arguments.',
      { name: { type: 'string' }, args: { type: 'object', additionalProperties: true } },
      ['name', 'args'],
    )
  const routed = compact
    ? [
        ...tools.filter((t) => inline.has(t.name)),
        search,
        describeTool,
        ...(tools.some((t) => !inline.has(t.name) && isParallelRead(t.name)) ? [callSpec('read')] : []),
        ...(tools.some((t) => !inline.has(t.name) && !isParallelRead(t.name)) ? [callSpec('write')] : []),
      ]
    : undefined
  const guidance = compact
    ? '\nFind task tools with tool_search. Use tool_describe for exact arguments, then call tool_read or tool_write. Use inline tools directly.'
    : instructions
  let compile: ReturnType<typeof createToolSchemaCompiler> | undefined
  return {
    ...request,
    instructions: request.instructions + guidance,
    tools: routed ?? [
      ...tools.map((tool) =>
        inline.has(tool.name)
          ? tool
          : { ...tool, description: toolSummary(tool.description), inputSchema: deferredInput },
      ),
      describeTool,
    ],
    onActive: onActive
      ? (control) =>
          onActive({
            ...control,
            ...(control.refresh ? { refresh: (text) => control.refresh!(text + guidance) } : {}),
          })
      : undefined,
    onTool: async (name, args, id) => {
      signal?.throwIfAborted()
      if (compact && name === 'tool_search') {
        const query = (args as { query?: unknown } | null)?.query
        if (typeof query !== 'string' || !query.trim() || query.length > 256)
          return textResult('Supply a search query', false)
        const matches = findTools(
          tools.filter((t) => !inline.has(t.name)),
          query,
        ).map((t) => ({
          name: t.name,
          effect: isParallelRead(t.name) ? 'read' : 'write',
          description: toolSummary(t.description),
        }))
        return textResult(JSON.stringify(matches))
      }
      if (compact && (name === 'tool_read' || name === 'tool_write')) {
        const input = args as { name?: unknown; args?: unknown } | null
        if (
          typeof input?.name !== 'string' ||
          !available.has(input.name) ||
          inline.has(input.name) ||
          isParallelRead(input.name) !== (name === 'tool_read')
        )
          return textResult('Tool unavailable for this operation', false)
        name = input.name
        args = input.args
      } else if (compact && name !== toolDescriptionName && !inline.has(name))
        return textResult('Find this tool with tool_search', false)
      if (name === toolDescriptionName) {
        const parsed = descriptionInput.safeParse(args)
        if (!parsed.success)
          return textResult('Provide an available tool name and, for a later page, its nextOffset.', false)
        const query = parsed.data
        const spec = available.get(query.name) ?? available.get(query.name.replace(/^roppo_/, ''))
        if (!spec) return textResult('Tool is unavailable in this activation.', false)
        const encoded = JSON.stringify({
          name: spec.name,
          description: spec.description,
          inputSchema: spec.inputSchema,
        })
        const full = textResult(encoded)
        if (query.offset === undefined && protocolBytes(full) <= resultBudget) return full
        const offset = query.offset ?? 0
        if (offset >= encoded.length) return textResult('The offset is outside this tool definition.', false)
        return fitResourcePage(
          textResult(JSON.stringify({ name: spec.name, ...textPage(encoded, offset, encoded.length) })),
          resultBudget,
        )
      }
      const spec = available.get(name)
      if (!spec) return textResult('Tool is unavailable in this activation.', false)
      if (!inlineTools.has(name)) {
        compile ??= createToolSchemaCompiler()
        const validate = compile(spec.inputSchema as JsonObject)
        if (!validate(args)) {
          const hint = inline.has(name)
            ? 'Use the supplied argument schema.'
            : 'Read its schema with tool_describe and correct the arguments.'
          return textResult(
            'Invalid tool arguments for ' + name + ': ' + toolSchemaError(validate).message + '. ' + hint,
            false,
          )
        }
      }
      return onTool(name, args, id)
    },
  }
}
