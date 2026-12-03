import { retainedPage } from './result-store.js'
import type { HarnessTool, JsonObject, RunOptions, ToolContext, ToolDefinition } from '../contracts/index.js'
import type { ExecutionLog } from './journal.js'
import {
  definitionJson,
  describeTool,
  findTools,
  searchTools,
  suggestedTool,
  toolSummary,
  visibleCatalog,
} from '../tools/catalog.js'
import { originalPage, readToolResult } from '../tools/results.js'
import { codeTool } from '../tools/code-mode.js'

const largeDefinition = (tool: ToolDefinition) => Buffer.byteLength(JSON.stringify(tool)) > 2048

/** One activation, owned by a task. Replay observes the same recorded search receipts. */
export class TaskToolSurface {
  private active: string[] = []
  private readonly inline: Set<string>
  private readonly threshold: number
  readonly controls: HarnessTool[] = []
  hasOriginal = false
  constructor(
    readonly definitions: ToolDefinition[],
    private readonly exposure: RunOptions['toolExposure'],
    codeMode: boolean,
    private readonly log: ExecutionLog,
    private readonly canRead: (
      owner: string,
      name: string,
      args: JsonObject,
      context: ToolContext,
      ref: string,
    ) => Promise<boolean>,
    program: HarnessTool['execute'],
  ) {
    this.inline = new Set(exposure?.inline)
    this.threshold = exposure?.threshold ?? 8
    if (exposure && definitions.length > this.threshold) {
      this.controls.push({
        ...searchTools,
        effect: 'read',
        execute: async (args) => ({
          matches: findTools(definitions, String(args.query)).map((t) => ({
            name: t.name,
            description: toolSummary(t.description),
          })),
        }),
      })
    }
    if (exposure && (definitions.length > this.threshold || definitions.some(largeDefinition))) {
      this.controls.push({
        ...describeTool,
        effect: 'read',
        execute: async (args) => {
          const tool = definitions.find((t) => t.name === args.name)
          if (!tool) throw new Error('Tool unavailable')
          return originalPage(JSON.stringify(definitionJson(tool)), args)
        },
      })
    }
    if (codeMode && definitions.length) this.controls.push({ ...codeTool, effect: 'read', execute: program })
  }
  prime(prompt: string): string | undefined {
    if (!this.controls.some((tool) => tool.name === searchTools.name)) return
    const candidate = suggestedTool(this.definitions, prompt)
    if (candidate) this.active = [candidate]
    return 'More authorized tools are available through tool_search. When the task needs an action that is not shown, search for its purpose before concluding it is unavailable. Use a matching tool on the following turn.'
  }
  reader(): HarnessTool {
    return {
      ...readToolResult,
      effect: 'read',
      execute: async (args, context) => {
        const row = this.log.read('original/' + args.ref)
        if (
          !row ||
          !(await this.canRead(
            String(row.taskId),
            String(row.name),
            row.args as JsonObject,
            context,
            String(args.ref),
          ))
        )
          throw new Error('Original unavailable')
        return retainedPage(this.log, String(args.ref), row, args)
      },
    }
  }
  offered(): ToolDefinition[] {
    const tools = this.exposure
      ? visibleCatalog(this.definitions, this.inline, this.active, this.threshold).map((tool) => {
          if (!largeDefinition(tool))
            return this.definitions.length <= this.threshold
              ? tool
              : { ...tool, description: toolSummary(tool.description) }
          return {
            name: tool.name,
            description: toolSummary(tool.description) + ' Use tool_describe for exact parameters.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: true } as JsonObject,
          }
        })
      : [...this.definitions]
    for (const tool of this.controls)
      if (tool.name !== searchTools.name)
        tools.push({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })
    if (this.hasOriginal) tools.push(readToolResult)
    return tools
  }
  observeHandoff(content: string) {
    // A handle in a handoff only enables the reader. Every page checks both lineage and current resource grants.
    this.hasOriginal ||= (content.match(/\b[a-f0-9]{64}\b/g) ?? []).some(
      (ref) => !!this.log.read('original/' + ref),
    )
  }
  observe(name: string, content: string) {
    if (name !== searchTools.name && !content.includes('"retained":true')) return
    let data
    try {
      data = JSON.parse(content)
    } catch {
      return
    }
    if (data?.retained === true && typeof data.ref === 'string' && this.log.read('original/' + data.ref))
      this.hasOriginal = true
    if (name === searchTools.name && Array.isArray(data?.matches)) {
      this.active = data.matches
        .map((m: { name: string }) => m.name)
        .filter((n: string) => this.definitions.some((t) => t.name === n))
    }
  }
}
