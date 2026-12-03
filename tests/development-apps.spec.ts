import { expect, it, vi } from 'vitest'
import { ConnectorManager, type Json, type JsonObject, type ToolContext } from '#roppo-harness'
import type { Runtime } from '../src/runtime.ts'
import { developmentConnection, visibleLinearTeams } from '../src/connected-apps/development.ts'
import type { AppConnection } from '../src/connected-apps/contract.ts'

const team = '12345678-1234-4234-8234-123456789abc',
  issue = '12345678-4321-4234-8234-123456789abc'
const page = 'abcdef01-1234-4234-8234-123456789abc'
const ctx: ToolContext = {
  principal: 'alice',
  runId: 'run',
  taskId: 'root',
  callId: 'call',
  operationId: 'op',
  signal: new AbortController().signal,
}
function bind(app: AppConnection) {
  const manager = new ConnectorManager()
  manager.register(app)
  return manager.bind(
    'alice',
    app.tools.map((tool) => ({ connection: app.id, tool: tool.name })),
  )
}
function invoke(app: AppConnection, name: string, args: JsonObject) {
  const tool = bind(app).tools.find((t) => t.name === app.id + '__' + name)
  if (!tool) throw Error('Missing ' + name)
  return tool.execute(args, ctx)
}
type Method = {
  fields: string[]
  valid?: (input: JsonObject) => boolean
  response: (input: JsonObject) => Json
}
function office(kind: 'linear' | 'notion', resource: string, methods: Record<string, Method>) {
  let id = 'connected'
  const requests: { name: string; args: JsonObject }[] = []
  const actions = new Map(
    Object.entries(methods).map(([name, method]) => [
      name,
      {
        inputSchema: {
          type: 'object',
          properties: Object.fromEntries(method.fields.map((key) => [key, {}])),
        },
        accepts: (args: JsonObject) =>
          Object.keys(args).every((key) => method.fields.includes(key)) && (method.valid?.(args) ?? true),
        invoke: async (args: JsonObject) => {
          requests.push({ name, args })
          return { content: [{ type: 'text', text: JSON.stringify(method.response(args)) }] }
        },
      },
    ]),
  )
  const grant = () => ({ id, kind, config: { allowedTools: Object.keys(methods), timeoutMs: 1000 } })
  const host = {
    config: { work: { network: true } },
    officeMcp: { access: grant },
    connectorMcp: { open: async () => ({ isCurrent: () => true, actions }) },
  } as unknown as Runtime
  return {
    app: developmentConnection(host, kind, 'alice', resource)!,
    requests,
    reconnect: () => {
      id = 'replaced'
    },
    host,
  }
}

it('binds GitHub PRs, files, CI and comments to one repository and coalesces two reads with independent grants', async () => {
  const head = 'a'.repeat(40),
    base = 'b'.repeat(40)
  const read = vi.fn(async (_account: string, _id: string, repo: string, path: string) => {
    expect(repo).toBe('owner/repo')
    if (path === '/pulls/2')
      return { number: 2, title: 'PR', head: { sha: head }, base: { sha: base }, body: 'large body' }
    if (path.startsWith('/pulls/2/files?'))
      return [{ filename: 'file.ts', patch: 'abcdef', additions: 1, deletions: 0 }]
    if (path.startsWith('/commits/' + head + '/status?'))
      return { state: 'failure', total_count: 1, statuses: [{ context: 'ci/external', state: 'failure' }] }
    if (path.startsWith('/commits/' + head + '/check-runs?'))
      return {
        total_count: 2,
        check_runs: [
          {
            id: 1,
            status: 'completed',
            conclusion: 'failure',
            name: 'typecheck',
            output: { text: 'large log' },
          },
          { id: 2, status: 'completed', conclusion: 'success' },
        ],
      }
    throw Error('Unexpected path ' + path)
  })
  const comment = vi.fn(async () => ({ id: 3 }))
  const host = {
    config: { work: { network: true } },
    github: {
      snapshot: () => ({ account: 'owner' }),
      chatBinding: (principal:string) => principal==='alice' ? 'cred' : undefined,
      boundRepositoryRead: read,
      boundComment: comment,
    },
  } as unknown as Runtime
  const app = developmentConnection(host, 'github', 'alice', 'https://github.com/owner/Repo')!
  const scope = bind(app)
  const grants = [{ connection: 'github', tool: 'pull_get', where: { number: 2 } }]
  const [first, second] = await Promise.all(
    ['a', 'b'].map((taskId) => scope.narrow(grants).tools[0]!.execute({ number: 2 }, { ...ctx, taskId })),
  )
  expect(first).toEqual(second)
  expect(first).not.toHaveProperty('body')
  expect(read).toHaveBeenCalledTimes(1)
  expect(await invoke(app, 'pull_get', { number: 2, includeBody: true, offset: 6 })).toMatchObject({
    body: { text: 'body' },
  })
  expect(await invoke(app, 'commit_statuses', { sha: head })).toMatchObject({
    state: 'failure',
    items: [{ context: 'ci/external' }],
  })
  expect(
    await invoke(app, 'pull_files', {
      number: 2,
      path: 'file.ts',
      expectedHead: head,
      expectedBase: base,
      offset: 2,
    }),
  ).toMatchObject({ files: [{ patch: { text: 'cdef' } }] })
  await expect(invoke(app, 'pull_files', { number: 2, expectedHead: base })).rejects.toThrow('changed')
  expect(await invoke(app, 'commit_checks', { sha: head, failuresOnly: true })).toMatchObject({
    items: [{ id: 1, name: 'typecheck' }],
  })
  await invoke(app, 'comment_create', { number: 2, body: 'Reviewed' })
  expect(comment).toHaveBeenCalledTimes(1)
  expect(() => scope.narrow([{ connection: 'github', tool: 'comment_create' }])).toThrow()
  expect(developmentConnection(host, 'github', 'alice', '../outside')).toBeUndefined()
})

it('uses the bound Linear team in searches and validates membership before reading or writing a comment', async () => {
  let teamId = team
  const row = () => ({
    id: issue,
    teamId,
    description: 'long description',
    identifier: 'ENG-1',
    title: 'Spec',
  })
  const { app, requests, reconnect } = office('linear', team, {
    get_issue: { fields: ['id'], response: row },
    list_issues: {
      fields: ['team', 'query', 'limit', 'cursor'],
      response: () => ({ issues: [row()], hasNextPage: false }),
    },
    create_comment: { fields: ['issueId', 'body'], response: () => ({ id: 'created' }) },
    list_comments: { fields: ['issueId'], response: () => [{ id: 'comment', body: 'existing' }] },
  })
  const args = { query: 'urgent' }
  const result = await invoke(app, 'issues_list', args)
  expect(requests[0]).toEqual({ name: 'list_issues', args: { query: 'urgent', limit: 12, team } })
  expect(result).toMatchObject({ items: [{ title: 'Spec' }], hasNextPage: false })
  const read = await invoke(app, 'issue_get', { id: 'ENG-1', offset: 5, limit: 4 })
  expect(read).toMatchObject({ description: { text: 'desc', nextOffset: 9 } })
  const proof = app.accessResource!('issue_get', { id: 'ENG-1', offset: 5, limit: 4 }, read)!
  expect(await invoke(app, 'comment_create', { issueId: issue, body: 'Reviewed' })).toEqual({ id: 'created' })
  teamId = page
  await expect(invoke(app, 'issues_list', args)).rejects.toThrow('outside')
  await expect(app.verifyResource!('issue_get', proof, ctx.signal)).rejects.toThrow('outside')
  await expect(invoke(app, 'issue_comments', { issueId: issue })).rejects.toThrow('outside')
  await expect(invoke(app, 'comment_create', { issueId: issue, body: 'No' })).rejects.toThrow('outside')
  expect(requests.filter((r) => r.name === 'create_comment')).toHaveLength(1)
  reconnect()
  expect(app.isCurrent!()).toBe(false)
})

it('limits a fixed Notion grant to one page, pages text, uses the advertised comment shape and refuses stale projections', async () => {
  let content = 'hello world'
  const methods = {
    'notion-fetch': { fields: ['id'], response: () => ({ title: 'Spec', text: content }) },
    'notion-search': {
      fields: ['query', 'query_type'],
      response: () => ({ results: [{ id: page, title: 'Spec' }] }),
    },
    'notion-create-comment': { fields: ['page_id', 'markdown'], response: () => ({ id: 'note' }) },
  }
  const { app, requests } = office(
    'notion',
    'https://www.notion.so/Spec-' + page.replaceAll('-', ''),
    methods,
  )
  expect(app.tools.map((t) => t.name)).not.toContain('search')
  const args = { offset: 2, limit: 4 }
  const result = await invoke(app, 'page_get', args)
  expect(result).toMatchObject({ id: page, text: 'llo ', nextOffset: 6 })
  const key = app.accessResource!('page_get', args, result)!
  await expect(app.verifyResource!('page_get', key, ctx.signal)).resolves.toBeUndefined()
  content = 'revised text'
  await expect(app.verifyResource!('page_get', key, ctx.signal)).rejects.toThrow('changed')
  await expect(invoke(app, 'page_get', { id: team })).rejects.toThrow('scope')
  expect(await invoke(app, 'comment_create', { body: 'Reviewed' })).toEqual({ id: 'note' })
  expect(requests.at(-1)).toEqual({
    name: 'notion-create-comment',
    args: { page_id: page, markdown: 'Reviewed' },
  })
  const workspace = office('notion', '', methods)
  expect(await invoke(workspace.app, 'search', { query: 'Spec' })).toMatchObject({
    items: [{ id: page, title: 'Spec' }],
  })
})

it('pages GitHub text from an exact blob, rejects unsafe paths and verifies handoff contents against current GitHub access', async () => {
  const sha = '7'.repeat(40)
  let content = 'line 1\nline 2'
  const file = vi.fn(async () => ({
    path: 'lib/a b.ts',
    sha,
    size: Buffer.byteLength(content),
    encoding: 'base64',
    type: 'file',
    content: Buffer.from(content).toString('base64'),
  }))
  const host = {
    config: { work: { network: true } },
    github: { snapshot: () => ({ account: 'owner' }), chatBinding: (principal:string) => principal==='alice' ? 'cred' : undefined, boundRepositoryFile: file },
  } as unknown as Runtime
  const app = developmentConnection(host, 'github', 'alice', 'owner/repo')!
  const args = { path: 'lib/a b.ts', ref: 'fix/ticket', expectedSha: sha, offset: 7, limit: 4 }
  const result = await invoke(app, 'file_get', args)
  expect(result).toMatchObject({ sha, text: 'line', textAvailable: true, nextOffset: 11 })
  const proof = app.accessResource!('file_get', args, result)!
  await expect(app.verifyResource!('file_get', proof, ctx.signal)).resolves.toBeUndefined()
  content = 'changed text'
  await expect(app.verifyResource!('file_get', proof, ctx.signal)).rejects.toThrow('changed')
  await expect(invoke(app, 'file_get', { path: '../outside' })).rejects.toThrow()
  await expect(invoke(app, 'file_get', { path: 'lib/%2e%2e/x' })).rejects.toThrow()
  await expect(invoke(app, 'file_get', { path: 'lib/a b.ts', expectedSha: 'b'.repeat(40) })).rejects.toThrow(
    'changed',
  )
})

it('pins Linear creation to the selected team and updates only permitted fields on a verified issue', async () => {
  const { app, requests } = office('linear', team, {
    get_issue: { fields: ['id'], response: () => ({ id: issue, teamId: team }) },
    save_issue: {
      fields: ['id', 'team', 'title', 'description', 'priority'],
      response: () => ({ id: issue, identifier: 'ENG-1' }),
    },
  })
  const args = { title: 'New issue' }
  const created = await invoke(app, 'issue_create', args)
  expect(requests[0]).toEqual({ name: 'save_issue', args: { team, title: 'New issue' } })
  await app.verifyResource!('issue_create', app.accessResource!('issue_create', args, created)!, ctx.signal)
  expect(requests.at(-1)).toEqual({ name: 'get_issue', args: { id: issue } })
  await expect(invoke(app, 'issue_create', { ...args, teamId: page })).rejects.toThrow('team')
  await expect(invoke(app, 'issue_update', { issueId: issue })).rejects.toThrow('field')
  await expect(invoke(app, 'issue_update', { issueId: issue, team: page })).rejects.toThrow()
  expect(await invoke(app, 'issue_update', { issueId: issue, priority: 1 })).toMatchObject({ id: issue })
  expect(requests.at(-1)).toEqual({ name: 'save_issue', args: { id: issue, priority: 1 } })
})

it('confines Notion page changes to the selected parent, returns server warnings and preserves pending task IDs', async () => {
  let pending = false
  const { app, requests } = office('notion', page, {
    'notion-fetch': { fields: ['id'], response: () => ({ text: 'page' }) },
    'notion-create-pages': {
      fields: ['parent', 'pages'],
      response: () => ({ pages: [{ id: issue }], warnings: [{ code: 'repair', message: 'Changed field' }] }),
    },
    'notion-update-page': {
      fields: ['page_id', 'command', 'new_str', 'position'],
      response: (): Json =>
        pending ? { object: 'async_task', id: 'task-1', status: 'queued' } : { page_id: page },
    },
    'notion-get-comments': { fields: ['page_id'], response: () => [{ id: 'discussion' }] },
  })
  await expect(invoke(app, 'page_create_child', { id: team, title: 'No' })).rejects.toThrow('scope')
  await expect(invoke(app, 'page_append', { content: '<page url="outside">Move</page>' })).rejects.toThrow()
  expect(await invoke(app, 'page_create_child', { title: 'Report', content: 'Result' })).toMatchObject({
    id: issue,
    parentId: page,
    warnings: [{ code: 'repair' }],
  })
  expect(requests.at(-1)).toEqual({
    name: 'notion-create-pages',
    args: { parent: { page_id: page }, pages: [{ properties: { title: 'Report' }, content: 'Result' }] },
  })
  expect(await invoke(app, 'page_append', { content: 'More' })).toEqual({ id: page })
  expect(requests.at(-1)?.args).toEqual({
    page_id: page,
    command: 'insert_content',
    new_str: 'More',
    position: { type: 'end' },
  })
  pending = true
  expect(await invoke(app, 'page_append', { content: 'Next' })).toEqual({
    status: 'submitted',
    taskId: 'task-1',
    id: page,
  })
  expect(await invoke(app, 'comments_list', {})).toMatchObject({ id: page })
})

it('refuses Notion overwrite-only schemas and external search aliases before dispatch', async () => {
  const { app, requests } = office('notion', '', {
    'notion-fetch': { fields: ['id'], response: () => ({ text: 'page' }) },
    'notion-update-page': {
      fields: ['page_id', 'command', 'new_str'],
      valid: (args) => args.command === 'replace_content',
      response: () => ({ page_id: page }),
    },
    'notion-ai-search': { fields: ['query', 'query_type'], response: () => ({ results: [] }) },
  })
  expect(app.tools.map((t) => t.name)).not.toContain('search')
  await expect(invoke(app, 'page_append', { id: page, content: 'more' })).rejects.toMatchObject({
    name: 'ToolNotExecutedError',
  })
  expect(requests).toEqual([])
})


it('withholds Linear team choices when the operator session ends or OAuth changes during the lookup', async () => {
  const {host, reconnect} = office('linear', '', {
    list_teams: {fields:['limit'],response:()=>({teams:[{id:team,name:'Engineering',key:'ENG'}]})},
  })
  const authorized = vi.fn().mockImplementationOnce(()=>{}).mockImplementationOnce(()=>{throw Error('Session ended')})
  await expect(visibleLinearTeams(host, 'alice', authorized, ctx.signal)).rejects.toThrow('Session ended')
  const changed = vi.fn().mockImplementationOnce(()=>{}).mockImplementationOnce(reconnect)
  await expect(visibleLinearTeams(host, 'alice', changed, ctx.signal)).rejects.toThrow()
})
