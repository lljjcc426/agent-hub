import { ToolNotExecutedError, type Json, type JsonObject } from '#roppo-harness'
import { z } from 'zod'
import { object, readAction } from './provider-tool.ts'

type FeishuTarget = { kind: 'docx' | 'wiki'; token: string } | { kind: 'base'; token: string; table: string }
type Api = (method: string, path: string, body?: unknown, signal?: AbortSignal) => Promise<unknown>
export type FeishuWorkspaceRequest = (
  target: FeishuTarget,
  action: DocumentAction,
  args: JsonObject,
  signal: AbortSignal,
) => Promise<Json>

/** Extract only resource identifiers. Every request below uses the configured, first-party API origin. */
export function feishuTarget(value: string): FeishuTarget | undefined {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !/(^|\.)(feishu\.cn|larksuite\.com)$/.test(url.hostname)
  )
    return
  const path = /^\/(docx|wiki|base)\/([A-Za-z0-9_-]{1,200})\/?$/.exec(url.pathname)
  if (!path) return
  if (path[1] === 'base') {
    const table = url.searchParams.get('table')
    if (!table || !/^tbl[A-Za-z0-9]{1,100}$/.test(table)) return
    return { kind: 'base', token: path[2]!, table }
  }
  return { kind: path[1] as 'wiki' | 'docx', token: path[2]! }
}
const cursor = z.string().min(1).max(2048).optional()
const paging = { cursor, limit: z.number().int().min(1).max(30).optional() }
const empty = z.object({}).strict()
const blocks = z.object(paging).strict()
const records = z
  .object({
    ...paging,
    fields: z.array(z.string().min(1).max(160)).min(1).max(16),
    equals: z
      .object({ field: z.string().min(1).max(160), value: z.string().min(1).max(500) })
      .strict()
      .optional(),
  })
  .strict()
type DocumentAction = 'document_info' | 'document_read' | 'table_fields' | 'table_records'
function pageParameters(args: JsonObject) {
  const params = new URLSearchParams({ page_size: String(args.limit ?? 15) })
  if (typeof args.cursor === 'string') params.set('page_token', args.cursor)
  return params
}

export async function readFeishuWorkspace(
  target: FeishuTarget,
  action: DocumentAction,
  args: JsonObject,
  signal: AbortSignal,
  api: Api,
): Promise<Json> {
  signal.throwIfAborted()
  if (target.kind === 'base') {
    const base = 'bitable/v1/apps/' + target.token + '/tables/' + target.table
    if (action === 'table_fields') {
      const page = object(await api('GET', base + '/fields?' + pageParameters(args), undefined, signal))
      if (!Array.isArray(page.items)) throw Error('Feishu field list unavailable')
      return {
        items: page.items.map((item) => {
          const f = object(item)
          return { name: f.field_name ?? null, type: f.type ?? null }
        }),
        next: page.has_more ? (page.page_token ?? null) : null,
      }
    }
    if (action !== 'table_records') throw new ToolNotExecutedError('Action is outside this table')
    const { fields, equals } = records.parse(args)
    const filter = equals && {
      conjunction: 'and',
      conditions: [{ field_name: equals.field, operator: 'is', value: [equals.value] }],
    }
    const data = object(
      await api(
        'POST',
        base + '/records/search?' + pageParameters(args),
        { field_names: fields, ...(filter && { filter }) },
        signal,
      ),
    )
    if (!Array.isArray(data.items)) throw Error('Feishu records unavailable')
    return {
      items: data.items.map((item) => {
        const row = object(item),
          values = object(row.fields)
        return {
          id: row.record_id ?? null,
          fields: Object.fromEntries(
            fields.filter((key) => Object.hasOwn(values, key)).map((key) => [key, values[key]!]),
          ),
        }
      }),
      next: data.has_more ? (data.page_token ?? null) : null,
    }
  }
  let token = target.token
  if (target.kind === 'wiki') {
    const data = object(await api('GET', 'wiki/v2/spaces/get_node?token=' + token, undefined, signal))
    const node = object(data.node)
    if (
      node.obj_type !== 'docx' ||
      typeof node.obj_token !== 'string' ||
      !/^[A-Za-z0-9_-]{1,200}$/.test(node.obj_token)
    )
      throw Error('Select a Wiki node containing a document')
    token = node.obj_token
  }
  const path = 'docx/v1/documents/' + token
  if (action === 'document_info') {
    const doc = object(object(await api('GET', path, undefined, signal)).document)
    return { id: doc.document_id ?? token, title: doc.title ?? null, revision: doc.revision_id ?? null }
  }
  if (action !== 'document_read') throw new ToolNotExecutedError('Action is outside this document')
  const data = object(await api('GET', path + '/blocks?' + pageParameters(args), undefined, signal))
  if (!Array.isArray(data.items)) throw Error('Feishu document blocks unavailable')
  return {
    items: data.items.map((item) => {
      const row = object(item)
      const content = Object.values(row).find(
        (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Array.isArray(v.elements),
      ) as JsonObject | undefined
      const elements = (content?.elements ?? []) as JsonObject[]
      const text = elements
        .map((e) => {
          const run = e.text_run ?? e.mention_user ?? e.mention_doc ?? e.equation
          if (!run || typeof run !== 'object' || Array.isArray(run)) return ''
          return String(run.content ?? run.title ?? run.user_id ?? '')
        })
        .join('')
      return { id: row.block_id ?? null, kind: row.block_type ?? null, text }
    }),
    next: data.has_more ? (data.page_token ?? null) : null,
  }
}

export function feishuWorkspaceActions(target: FeishuTarget, read: FeishuWorkspaceRequest) {
  return target.kind === 'base'
    ? [
        readAction('table_fields', 'List columns in the connected Feishu table.', blocks, (args, s) =>
          read(target, 'table_fields', args, s),
        ),
        readAction(
          'table_records',
          'Read selected columns in the connected Feishu table, optionally filtering rows.',
          records,
          (args, s) => read(target, 'table_records', args, s),
        ),
      ]
    : [
        readAction(
          'document_info',
          'Read the selected Feishu document title and revision.',
          empty,
          (args, s) => read(target, 'document_info', args, s),
        ),
        readAction(
          'document_read',
          'Read one page of blocks in the selected Feishu document.',
          blocks,
          (args, s) => read(target, 'document_read', args, s),
        ),
      ]
}
