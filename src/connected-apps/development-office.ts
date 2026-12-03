import { textPage, ToolNotExecutedError, type HarnessTool, type Json, type JsonObject } from '#roppo-harness'
import { z } from 'zod'
import type { AppToolGrant } from '../office-mcp.ts'
import type { Runtime } from '../runtime.ts'
import { linearIssueWrites, notionPageWrites } from './development-office-writes.ts'
import { object, readAction, select, writeAction } from './provider-tool.ts'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const issue = z
  .string()
  .max(128)
  .regex(/^(?:[A-Za-z][A-Za-z0-9_]*-\d+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i)
const cursor = z.string().min(1).max(1000).optional()
const limit = z.number().int().min(1).max(50).default(12)
const offset = z.number().int().min(0).default(0)
const length = z.number().int().min(1).max(6000).default(1800)
const term = z.string().trim().min(1).max(300)

function pageId(input: string) {
  const asUuid = input.trim()
  if (uuid.test(asUuid)) return asUuid.toLowerCase()
  const compact = /^[0-9a-f]{32}$/i
  let id = asUuid
  if (!compact.test(id)) {
    let url: URL
    try {
      url = new URL(input)
    } catch {
      return
    }
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !/(^|\.)(notion\.so|notion\.site|notion\.com)$/.test(url.hostname)
    )
      return
    const tail = url.pathname.split('/').filter(Boolean).at(-1) ?? ''
    id = uuid.test(tail) ? tail.replaceAll('-', '') : (tail.match(/(?:^|-)([0-9a-f]{32})$/i)?.[1] ?? '')
  }
  if (!compact.test(id)) return
  return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)]
    .join('-')
    .toLowerCase()
}

export function officeResource(kind: 'linear' | 'notion', text: string) {
  return kind === 'linear' ? (uuid.test(text) ? text.toLowerCase() : undefined) : pageId(text)
}

function parseContent(text: string): Json {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export type HostedCall = (
  tool: string,
  args: JsonObject,
  signal: AbortSignal,
  requiredFilters?: string[],
  alternatives?: JsonObject[],
) => Promise<Json>
function hostedCall(host: Runtime, grant: AppToolGrant): HostedCall {
  return async (name, args, signal, requiredFilters = [], alternatives = []) => {
    const current = () => {
      signal.throwIfAborted()
      if (!host.config.work.network || host.officeMcp.access(grant.kind)?.id !== grant.id)
        throw new ToolNotExecutedError('Application authorization changed')
    }
    current()
    const catalog = await host.connectorMcp
      .open('@office:' + grant.id, grant.config, signal, grant)
      .catch(() => {
        throw new ToolNotExecutedError('The hosted application catalog is unavailable')
      })
    const action = catalog.actions.get(name)
    const chosen =
      action &&
      [args, ...alternatives].find(
        (candidate) =>
          action.accepts(candidate) &&
          Object.keys(candidate).every((key) =>
            Object.hasOwn(object(action.inputSchema.properties ?? {}), key),
          ),
      )
    if (
      !action ||
      !chosen ||
      !catalog.isCurrent() ||
      requiredFilters.some((key) => !Object.hasOwn(object(action.inputSchema.properties ?? {}), key))
    )
      throw new ToolNotExecutedError(
        'The hosted application does not support this request or resource filter',
      )
    current()
    const result = await action.invoke(chosen, signal, grant.config.timeoutMs)
    if (!host.config.work.network || host.officeMcp.access(grant.kind)?.id !== grant.id)
      throw Error('Application authorization changed after dispatch')
    if (result.isError || !catalog.isCurrent())
      throw Error('The hosted application could not complete this action')
    if (result.structuredContent) return result.structuredContent as JsonObject
    const text = result.content
      .filter((block) => block.type === 'text')
      .map((block) => parseContent(block.text))
    if (!text.length) throw Error('The hosted application returned no readable data')
    return text.length === 1 ? text[0]! : text
  }
}

function list(value: Json, names: string[], fields: string[], validate?: (row: JsonObject) => void) {
  const result: JsonObject = Array.isArray(value) ? { items: value } : object(value)
  const rows = [result.items, ...names.map((name) => result[name])].find(Array.isArray)
  if (!rows) throw Error('Unexpected provider list format')
  return {
    ...select(result, [
      'next_cursor',
      'has_more',
      'nextCursor',
      'pageInfo',
      'hasNextPage',
      'cursor',
      'pagination',
    ]),
    items: rows.map((value) => {
      const row = object(value)
      validate?.(row)
      return select(row, fields)
    }),
  }
}

function linearReads(grant: AppToolGrant, team: string, call: HostedCall) {
  const allows = (name: string) => grant.config.allowedTools.includes(name)
  const tools: HarnessTool[] = []
  const checkTeam = (row: JsonObject) => {
    if (!team) return
    const teamId =
      row.teamId ??
      (row.team && typeof row.team === 'object' && !Array.isArray(row.team) ? row.team.id : undefined)
    if (String(teamId).toLowerCase() !== team)
      throw new ToolNotExecutedError('Issue outside the selected Linear team')
  }
  const issueRow = async (id: string, signal: AbortSignal) => {
    const row = object(
      await call('get_issue', { id }, signal).catch(() => {
        throw new ToolNotExecutedError('Could not verify the Linear issue')
      }),
    )
    if (uuid.test(id) && String(row.id).toLowerCase() !== id.toLowerCase())
      throw new ToolNotExecutedError('Linear returned another issue')
    checkTeam(row)
    return row
  }
  const fields = ['id', 'identifier', 'title', 'status', 'priority', 'assignee', 'team', 'updatedAt', 'url']
  if (allows('get_issue'))
    tools.push(
      readAction(
        'issue_get',
        'Read one Linear issue. Page its description by character offset.',
        z.object({ id: issue, offset, limit: length }).strict(),
        async (input, signal) => {
          const row = await issueRow(input.id, signal)
          return {
            ...select(row, fields),
            description: textPage(String(row.description ?? ''), input.offset, input.limit),
          }
        },
      ),
    )
  if (allows('list_issues'))
    tools.push(
      readAction(
        'issues_list',
        'List or search issues visible in the selected Linear scope, with a cursor.',
        z.object({ query: term.optional(), cursor, limit }).strict(),
        async (input, signal) => {
          const result = await call(
            'list_issues',
            {
              ...(team && { team }),
              ...(input.query && { query: input.query }),
              ...(input.cursor && { cursor: input.cursor }),
              limit: input.limit,
            },
            signal,
            [...(team ? ['team'] : []), ...(input.query ? ['query'] : [])],
          )
          return list(result, ['issues', 'results', 'nodes'], fields, checkTeam)
        },
      ),
    )
  if (allows('list_comments') && (!team || allows('get_issue')))
    tools.push(
      readAction(
        'issue_comments',
        'Read comments on a Linear issue, in a bounded text page.',
        z.object({ issueId: z.string().uuid(), offset, limit: length }).strict(),
        async (input, signal) => {
          if (team) await issueRow(input.issueId, signal)
          const result = await call('list_comments', { issueId: input.issueId }, signal, ['issueId'])
          if (team) await issueRow(input.issueId, signal)
          return textPage(JSON.stringify(result), input.offset, input.limit)
        },
      ),
    )
  const commentTool = ['create_comment', 'save_comment'].find(allows)
  if (commentTool && allows('get_issue'))
    tools.push(
      writeAction(
        'comment_create',
        'Add one approved comment to a Linear issue.',
        z
          .object({
            issueId: z.string().uuid(),
            body: z.string().trim().min(1).max(16000),
          })
          .strict(),
        async (input, signal) => {
          if (team) await issueRow(input.issueId, signal)
          const result = await call(commentTool, { issueId: input.issueId, body: input.body }, signal, [
            'issueId',
            'body',
          ])
          const row = object(result)
          if (!row.id) throw Error('Linear did not acknowledge the comment')
          return select(row, ['id', 'url', 'createdAt'])
        },
      ),
    )
  tools.push(...linearIssueWrites(grant, team, call, issueRow))
  if (!team && allows('list_teams'))
    tools.push(
      readAction(
        'teams_list',
        'List Linear teams visible to the connected account.',
        z.object({ cursor, limit }).strict(),
        async (input, signal) => {
          const result = await call(
            'list_teams',
            { ...(input.cursor && { cursor: input.cursor }), limit: input.limit },
            signal,
          )
          return list(result, ['teams', 'results', 'nodes'], ['id', 'key', 'name', 'url'])
        },
      ),
    )
  return tools
}

function notionReads(grant: AppToolGrant, page: string, call: HostedCall) {
  const allows = (name: string) => grant.config.allowedTools.includes(name)
  const tools: HarnessTool[] = []
  const target = (specified?: string) => {
    const id = specified ? pageId(specified) : page
    if (!id || (page && page !== id))
      throw new ToolNotExecutedError('Choose a page inside the selected Notion scope')
    return id
  }
  tools.push(...notionPageWrites(grant, target, call))
  if (allows('notion-fetch'))
    tools.push(
      readAction(
        'page_get',
        'Read a Notion page by ID or link, in bounded character pages. A fixed page binding supplies its own ID.',
        z
          .object({
            id: z.string().min(1).max(2000).optional(),
            offset,
            limit: length,
          })
          .strict(),
        async (input, signal) => {
          const id = target(input.id)
          const result = await call('notion-fetch', { id }, signal, ['id'])
          const row = typeof result === 'object' && result && !Array.isArray(result) ? result : undefined
          const content =
            typeof result === 'string'
              ? result
              : typeof row?.text === 'string'
                ? row.text
                : JSON.stringify(result)
          return {
            id,
            ...(row && select(row, ['title', 'url'])),
            ...textPage(content, input.offset, input.limit),
          }
        },
      ),
    )
  if (allows('notion-create-comment') && allows('notion-fetch'))
    tools.push(
      writeAction(
        'comment_create',
        'Add one approved comment to the selected Notion page.',
        z
          .object({
            id: z.string().min(1).max(2000).optional(),
            body: z.string().trim().min(1).max(2000),
          })
          .strict(),
        async (input, signal) => {
          const id = target(input.id)
          const content = [{ type: 'text', text: { content: input.body } }]
          const result = await call(
            'notion-create-comment',
            { page_id: id, markdown: input.body },
            signal,
            [],
            [
              { parent: { page_id: id }, rich_text: content },
              { page_id: id, rich_text: content },
              { page_id: id, comment: input.body },
            ],
          )
          const row = object(result)
          if (!row.id && !row.comment_id && !row.commentId)
            throw Error('Notion did not acknowledge the comment')
          return select(row, ['id', 'comment_id', 'commentId', 'url', 'created_time'])
        },
      ),
    )
  if (allows('notion-get-comments'))
    tools.push(
      readAction(
        'comments_list',
        'Read discussions on one Notion page, in bounded text pages.',
        z
          .object({
            id: z.string().min(1).max(2000).optional(),
            offset,
            limit: length,
          })
          .strict(),
        async (input, signal) => {
          const id = target(input.id)
          const result = await call('notion-get-comments', { page_id: id }, signal, ['page_id'])
          return {
            id,
            ...textPage(
              typeof result === 'string' ? result : JSON.stringify(result),
              input.offset,
              input.limit,
            ),
          }
        },
      ),
    )
  // The legacy notion-ai-search can also return external connected sources.
  if (!page && allows('notion-search'))
    tools.push(
      readAction(
        'search',
        'Search for Notion pages by title or keyword in the connected workspace.',
        z.object({ query: term, cursor }).strict(),
        async (input, signal) => {
          const base = { query: input.query, query_type: 'internal' }
          const result = await call(
            'notion-search',
            { ...base, ...(input.cursor && { cursor: input.cursor }) },
            signal,
            ['query'],
            input.cursor ? [{ ...base, start_cursor: input.cursor }] : [],
          )
          return list(
            result,
            ['results', 'pages'],
            ['id', 'title', 'url', 'object', 'timestamp', 'last_edited_time', 'highlight'],
          )
        },
      ),
    )
  return tools
}

export function officeReads(host: Runtime, grant: AppToolGrant, resource: string) {
  const call = hostedCall(host, grant)
  return grant.kind === 'linear' ? linearReads(grant, resource, call) : notionReads(grant, resource, call)
}
