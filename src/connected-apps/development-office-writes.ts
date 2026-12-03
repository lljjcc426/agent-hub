import { setTimeout as delay } from 'node:timers/promises'
import { ToolNotExecutedError, type HarnessTool, type Json, type JsonObject } from '#roppo-harness'
import { z } from 'zod'
import type { AppToolGrant } from '../office-mcp.ts'
import type { HostedCall } from './development-office.ts'
import { object, select, writeAction } from './provider-tool.ts'

const title = z.string().trim().min(1).max(240)
const description = z.string().max(16_000)
const priority = z.number().int().min(0).max(4)
const uuid = z.string().uuid()

export function linearIssueWrites(
  grant: AppToolGrant,
  team: string,
  call: HostedCall,
  issueRow: (id: string, signal: AbortSignal) => Promise<JsonObject>,
): HarnessTool[] {
  const allows = (name: string) => grant.config.allowedTools.includes(name)
  const tools: HarnessTool[] = []
  if (!allows('get_issue')) return tools
  const create = ['save_issue', 'create_issue'].find(allows)
  const update = ['save_issue', 'update_issue'].find(allows)
  const receipt = (result: Json, expectedId?: string) => {
    const row = object(result)
    if (!uuid.safeParse(row.id).success || (expectedId && row.id !== expectedId))
      throw Error('Linear did not acknowledge the requested issue')
    return select(row, ['id', 'identifier', 'url', 'updatedAt'])
  }
  if (create)
    tools.push(
      writeAction(
        'issue_create',
        'Create an approved issue in the selected team. A workspace binding requires teamId.',
        z
          .object({
            teamId: uuid.optional(),
            title,
            description: description.optional(),
            priority: priority.optional(),
          })
          .strict(),
        async (input, signal) => {
          const destination = input.teamId?.toLowerCase() ?? team
          if (!destination || (team && destination !== team))
            throw new ToolNotExecutedError('Choose the bound Linear team')
          const { teamId: _, ...fields } = input
          return receipt(await call(create, { team: destination, ...fields }, signal, ['team', 'title']))
        },
      ),
    )
  if (update)
    tools.push(
      writeAction(
        'issue_update',
        'Update the title, description or priority of one approved issue without moving it.',
        z
          .object({
            issueId: uuid,
            title: title.optional(),
            description: description.optional(),
            priority: priority.optional(),
          })
          .strict(),
        async (input, signal) => {
          const { issueId, ...fields } = input
          if (!Object.keys(fields).length) throw new ToolNotExecutedError('Specify an issue field to update')
          const row = await issueRow(issueId, signal)
          if (row.id !== issueId) throw new ToolNotExecutedError('Issue changed before the update')
          return receipt(await call(update, { id: issueId, ...fields }, signal, ['id']), issueId)
        },
      ),
    )
  return tools
}

const pageId = z.string().min(1).max(2000).optional()
// Notion's HTML-like page/database tags have special semantics. These actions
// only accept ordinary prose/Markdown, never embedded or moved workspace objects.
const markdown = z
  .string()
  .trim()
  .min(1)
  .max(12_000)
  .refine(
    (value) => !/<\/?[a-z][^>]*>|!\[/i.test(value),
    'Page content may contain text and Markdown without embedded objects',
  )

function warnings(result: JsonObject): JsonObject {
  return Array.isArray(result.warnings)
    ? { warnings: result.warnings.slice(0, 8).map((value) => select(object(value), ['code', 'message'])) }
    : {}
}

export function notionPageWrites(
  grant: AppToolGrant,
  target: (specified?: string) => string,
  call: HostedCall,
): HarnessTool[] {
  const allows = (name: string) => grant.config.allowedTools.includes(name)
  if (!allows('notion-fetch')) return []
  const tools: HarnessTool[] = []
  const settle = async (
    value: Json,
    signal: AbortSignal,
  ): Promise<{ pending: JsonObject } | { done: JsonObject }> => {
    const initial = object(value)
    if (initial.object !== 'async_task') return { done: initial }
    if (typeof initial.id !== 'string' || !initial.id) throw Error('Missing Notion task acknowledgement')
    let row = initial
    const deadline = Date.now() + 15_000
    while (true) {
      if (row.status === 'succeeded') return { done: object(row.result) }
      if (row.status === 'failed') throw Error('Notion reported that the submitted task failed')
      const wait = Math.max(1000, Number(row.poll_after_seconds ?? 2) * 1000)
      if (!allows('notion-get-async-task') || !Number.isFinite(wait) || Date.now() + wait > deadline)
        return { pending: { status: 'submitted', taskId: initial.id } }
      try {
        await delay(wait, undefined, { signal })
        row = object(await call('notion-get-async-task', { task_id: initial.id }, signal, ['task_id']))
      } catch {
        // The write has already been accepted. A failed status read must never authorize resubmission.
        return { pending: { status: 'submitted', taskId: initial.id } }
      }
      if (row.id !== initial.id) throw Error('Unexpected Notion task acknowledgement')
    }
  }
  if (allows('notion-create-pages'))
    tools.push(
      writeAction(
        'page_create_child',
        'Create exactly one approved child page under the selected parent.',
        z
          .object({
            id: pageId,
            title,
            content: markdown.optional(),
          })
          .strict(),
        async (input, signal) => {
          const parentId = target(input.id)
          const child = {
            properties: { title: input.title },
            ...(input.content && { content: input.content }),
          }
          const reply = await settle(
            await call('notion-create-pages', { parent: { page_id: parentId }, pages: [child] }, signal, [
              'parent',
              'pages',
            ]),
            signal,
          )
          if ('pending' in reply) return { ...reply.pending, parentId }
          const pages = reply.done.pages
          if (!Array.isArray(pages) || pages.length !== 1)
            throw Error('Notion did not acknowledge the new child')
          const created = object(pages[0])
          if (!uuid.safeParse(created.id).success) throw Error('Missing Notion child page ID')
          return { parentId, ...select(created, ['id', 'url']), ...warnings(reply.done) }
        },
      ),
    )
  if (allows('notion-update-page'))
    tools.push(
      writeAction(
        'page_append',
        'Append approved Markdown at the end of one page. Existing page content is preserved.',
        z
          .object({
            id: pageId,
            content: markdown,
          })
          .strict(),
        async (input, signal) => {
          const id = target(input.id)
          const base = { page_id: id, command: 'insert_content', new_str: input.content }
          // Only a native append form is eligible. A provider without one fails before dispatch.
          const reply = await settle(
            await call(
              'notion-update-page',
              { ...base, position: { type: 'end' } },
              signal,
              ['page_id', 'command'],
              [base, { page_id: id, command: 'append_content', new_str: input.content }],
            ),
            signal,
          )
          if ('pending' in reply) return { ...reply.pending, id }
          if (reply.done.page_id !== id) throw Error('Notion did not acknowledge the requested page')
          return { id, ...warnings(reply.done) }
        },
      ),
    )
  return tools
}
