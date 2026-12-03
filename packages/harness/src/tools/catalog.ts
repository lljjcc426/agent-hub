import type { JsonObject, ToolDefinition } from '../contracts/index.js'

export const searchTools: ToolDefinition = {
  name: 'tool_search',
  description: 'Find allowed actions by name or purpose. Matches show their schemas next turn. Earlier discoveries remain callable until evicted.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['query'],
    properties: {
      query: { type: 'string', minLength: 1, maxLength: 256 },
    },
  },
}
export const describeTool: ToolDefinition = {
  name: 'tool_describe',
  description: 'Read the full definition of one available tool. Use offset to continue a long definition.',
  inputSchema: {
    type: 'object',
    required: ['name'],
    additionalProperties: false,
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 128 },
      offset: { type: 'integer', minimum: 0 },
    },
  },
}
function words(value: string) {
  return [
    ...new Set(
      value
        .normalize('NFKC')
        .toLowerCase()
        .match(/[a-z0-9]+|[\p{Script=Han}]|[\p{L}\p{M}]+/gu) ?? [],
    ),
  ]
}
export function toolSummary(description: string) {
  const first = description.trim().split(/(?<=[.!?。！？])\s*/u, 1)[0] ?? ''
  return first.length <= 140 ? first : first.slice(0, 137) + '…'
}

/** Search only the caller's catalog. Deterministic ordering also stabilizes provider prefix caches. */
export function findTools<T extends { name: string; description?: string }>(
  tools: readonly T[],
  query: string,
  limit = 3,
): T[] {
  const terms = words(query)
  if (!terms.length) return []
  return tools
    .map((tool) => {
      const name = tool.name.toLowerCase(),
        label = new Set(words(name)),
        body = new Set(words(tool.description ?? ''))
      let score = name === query.trim().toLowerCase() ? 10000 : 0
      for (const term of terms) score += label.has(term) ? 8 : body.has(term) ? 2 : 0
      return { tool, score }
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name))
    .slice(0, limit)
    .map((item) => item.tool)
}
// Seed at most one unambiguous action. Generic verbs also occur in ordinary prompts and should not activate tools.
export function suggestedTool(tools: readonly ToolDefinition[], prompt: string): string | undefined {
  const query = new Set(
    words(prompt.slice(0, 2048)).filter((word) => word.length > 1 || /[\p{Script=Han}]/u.test(word)),
  )
  const common = new Set([
    'get',
    'read',
    'find',
    'list',
    'use',
    'the',
    'and',
    'for',
    'from',
    'with',
    'tool',
    'to',
    'a',
    'of',
    'is',
    'an',
    '查',
    '读',
    '的',
    '我',
    '用',
  ])
  const scores = tools
    .map((tool) => {
      const label = words(tool.name),
        description = words(tool.description)
      // Provider names may contain a shared connection prefix. It gives every candidate in that connection the same score.
      const score = (field: string[]) => field.filter((term) => query.has(term) && !common.has(term)).length
      return { name: tool.name, score: score(label) * 3 + score(description) }
    })
    .sort((a, b) => b.score - a.score)
  const best = scores[0]
  return best && best.score >= 3 && best.score >= (scores[1]?.score ?? 0) + 2 ? best.name : undefined
}
export function visibleCatalog(
  tools: readonly ToolDefinition[],
  inline: ReadonlySet<string>,
  active: readonly string[],
  threshold: number,
) {
  if (tools.length <= threshold) return [...tools]
  return [...tools.filter((t) => inline.has(t.name) || active.includes(t.name)), searchTools]
}
export function definitionJson(tool: ToolDefinition): JsonObject {
  return { name: tool.name, description: tool.description, inputSchema: tool.inputSchema }
}
