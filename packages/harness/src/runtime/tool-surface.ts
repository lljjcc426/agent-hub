import type { RunOriginals } from './result-store.js'
import type { HarnessTool, JsonObject, RunOptions, ToolContext, ToolDefinition } from '../contracts/index.js'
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
  private visible: string[] = []
  private readonly active = new Set<string>()
  private readonly catalog: Set<string>
  readonly readerName: string
  private readonly inline: Set<string>
  private readonly threshold: number
  readonly controls: HarnessTool[] = []
  hasOriginal = false
  constructor(
    readonly definitions: ToolDefinition[],
    private readonly exposure: RunOptions['toolExposure'],
    codeMode: boolean,
    private readonly originals: RunOriginals,
    private readonly canRead: (
      owner: string,
      name: string,
      args: JsonObject,
      context: ToolContext,
      ref: string,
    ) => Promise<boolean>,
    program: HarnessTool['execute'],
  ) {
    this.catalog = new Set(definitions.map((tool) => tool.name))
    let readerName = readToolResult.name
    for (let n = 2; this.catalog.has(readerName); n++) readerName = readToolResult.name + '_' + n
    this.readerName = readerName
    this.inline = new Set(exposure?.inline?.filter(name => this.catalog.has(name)))
    this.threshold = exposure?.threshold ?? 8
    if (exposure && definitions.length > this.threshold) {
      this.controls.push({
        ...searchTools,
        effect: 'read',
        execute: async (args) => ({
          matches: findTools(definitions, String(args.query), Math.min(3, exposure.maxActive ?? 3)).map(
            (t) => ({
              name: t.name,
              description: toolSummary(t.description),
            }),
          ),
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
    if (codeMode && definitions.length)
      this.controls.push({
        ...codeTool,
        description:
          codeTool.description +
          ' Pass {receipt:true} as a second tool argument to get its paged result reference.',
        effect: 'read',
        execute: program,
      })
  }
  prime(prompt: string): string | undefined {
    if (!this.controls.some((tool) => tool.name === searchTools.name)) return
    const candidate = suggestedTool(this.definitions, prompt)
    if (candidate) this.activate([candidate])
    return 'More authorized tools are available through tool_search. When the task needs an action that is not shown, search for its purpose before concluding it is unavailable. Use a matching tool on the following turn.'
  }
  private activate(names: string[]) {
    this.visible = names.filter((name) => this.catalog.has(name)).slice(0, this.exposure?.maxActive ?? 32)
    for (const name of this.visible) {
      if (this.inline.has(name)) continue
      this.active.delete(name)
      this.active.add(name)
    }
    while (this.active.size > (this.exposure?.maxActive ?? 32))
      this.active.delete(this.active.values().next().value!)
  }
  hasDefinition(name: string) {
    return this.catalog.has(name)
  }
  callableNames(withheld?: string): ReadonlySet<string> {
    if (!withheld && (!this.exposure || this.definitions.length <= this.threshold)) return this.catalog
    const names = new Set(!this.exposure || this.definitions.length <= this.threshold ? this.catalog : [...this.inline, ...this.active])
    if (withheld) names.delete(withheld)
    return names
  }
  reader(): HarnessTool {
    return {
      ...readToolResult,
      name: this.readerName,
      effect: 'read',
      execute: async (args, context) => {
        const row = this.originals.manifest(String(args.ref))
        if (
          !row ||
          !(await this.canRead(
            String(row.taskId),
            String(row.name),
            row.args as JsonObject,
            context,
            String(row.operationId ?? args.ref),
          ))
        )
          throw new Error('Original unavailable')
        return this.originals.page(String(args.ref), row, args)
      },
    }
  }
  offered(): ToolDefinition[] {
    const tools = this.exposure
      ? visibleCatalog(this.definitions, this.inline, this.visible, this.threshold).map((tool) => {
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
    if (this.hasOriginal) tools.push({ ...readToolResult, name: this.readerName })
    return tools
  }
  observeHandoff(content: string) {
    // A handle in a handoff only enables the reader. Every page checks both lineage and current resource grants.
    this.hasOriginal ||= (content.match(/\b[a-f0-9]{64}\b/g) ?? []).some(
      (ref) => !!this.originals.manifest(ref),
    )
  }
  observe(name: string, content: string) {
    const discovery = name === searchTools.name && this.controls.some(tool => tool.name === searchTools.name)
    if (!discovery && !content.includes('"retained":true')) return
    let data
    try {
      data = JSON.parse(content)
    } catch {
      return
    }
    if (data?.retained === true && typeof data.ref === 'string' && this.originals.manifest(data.ref))
      this.hasOriginal = true
    if (discovery && Array.isArray(data?.matches)) {
      this.activate(data.matches.map((m: { name: string }) => m.name))
    }
  }
}
