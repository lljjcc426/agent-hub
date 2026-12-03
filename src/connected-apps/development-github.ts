import { githubIssueConnection, textPage, type HarnessTool, type JsonObject } from '#roppo-harness'
import { z } from 'zod'
import { githubFilePathSchema, githubRefSchema, githubRepository, githubRepositorySchema } from '../github-read.ts'
import type { Runtime } from '../runtime.ts'
import { readAction, writeAction, object, select } from './provider-tool.ts'

const number = z.number().int().positive().max(2147483647)
const sha = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i)
const paging = {
  page: z.number().int().min(1).max(10000).default(1),
  limit: z.number().int().min(1).max(50).default(20),
}
const pageParams = (page: number, limit: number) =>
  new URLSearchParams({ page: String(page), per_page: String(limit) })

function array(value: unknown): JsonObject[] {
  if (!Array.isArray(value)) throw Error('GitHub returned an unexpected collection')
  return value.map(object)
}

export function githubReads(
  host: Runtime,
  principal: string,
  account: string,
  revision: string,
  repository: string,
): HarnessTool[] {
  const target = repository ? {} : {repository: githubRepositorySchema.describe('GitHub owner/repo')}
  const repo = (input: {repository?: unknown}) => repository || githubRepository(String(input.repository))!
  const get = (input: {repository?: unknown}, suffix: string, signal: AbortSignal) =>
    host.github.boundRepositoryRead(account, revision, repo(input), suffix, signal)
  const issueTool = (name: string) => githubIssueConnection(
    {id:'github', principal, account, repository:name, revision},
    (n, ctx) => host.github.boundRepositoryRead(account, revision, name, '/issues/' + n, ctx.signal),
  ).tools[0]!
  const pull = async (input: {number: number; repository?: unknown}, signal: AbortSignal) => {
    const row = object(await get(input, '/pulls/' + input.number, signal))
    if (row.number !== input.number) throw Error('GitHub returned another pull request')
    return row
  }
  return [
    ...(repository ? [issueTool(repository)] : [
      readAction('repositories_list', 'List a page of GitHub repositories this account can access, including private and organization repositories.',
        z.object(paging).strict(), async (input, signal) => {
          const rows = array(await host.github.boundRepositories(account, revision, input.page, input.limit, signal))
          return {items:rows.map(row => select(row, ['full_name','private','default_branch','permissions'])),
            nextPage:rows.length === input.limit ? input.page + 1 : null}
        }),
      readAction('issue_get', 'Read a GitHub issue by repository and number.',
        z.object({repository:githubRepositorySchema, number}).strict(),
        (input, _signal, ctx) => issueTool(repo(input)).execute({number:input.number}, ctx)),
    ]),
    readAction(
      'file_get',
      'Read a UTF-8 repository file by exact path and optional Git ref. Use offset for subsequent pages and expectedSha to pin the blob.',
      z
        .object({
          ...target,
          path: githubFilePathSchema,
          ref: githubRefSchema.optional(),
          expectedSha: sha.optional(),
          offset: z.number().int().min(0).default(0),
          limit: z.number().int().min(1).max(6000).default(1800),
        })
        .strict(),
      async (input, signal) => {
        const row = object(
          await host.github.boundRepositoryFile(account, revision, repo(input), input.path, input.ref, signal),
        )
        if (
          row.path !== input.path ||
          row.type !== 'file' ||
          typeof row.sha !== 'string' ||
          !sha.safeParse(row.sha).success
        )
          throw Error('GitHub did not return the requested file')
        if (input.expectedSha && row.sha !== input.expectedSha) throw Error('The Git blob changed')
        const identity = select(row, ['path', 'sha', 'size', 'html_url'])
        // GitHub returns metadata without base64 for files larger than its contents endpoint limit.
        if (row.encoding !== 'base64' || typeof row.content !== 'string')
          return { ...identity, textAvailable: false }
        const bytes = Buffer.from(row.content, 'base64')
        if (bytes.byteLength !== row.size || bytes.toString('base64') !== row.content.replace(/[\r\n]/g, ''))
          throw Error('Invalid or incomplete GitHub file content')
        if (bytes.includes(0)) return { ...identity, textAvailable: false }
        let text: string
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        } catch {
          return { ...identity, textAvailable: false }
        }
        return { ...identity, textAvailable: true, ...textPage(text, input.offset, input.limit) }
      },
    ),
    writeAction(
      'comment_create',
      'Post an approved comment on one issue or PR in the selected repository.',
      z
        .object({
          ...target,
          number,
          body: z.string().trim().min(1).max(16000),
        })
        .strict(),
      (input, signal) =>
        host.github.boundComment(account, revision, repo(input), input.number, input.body, signal),
    ),
    readAction(
      'pull_get',
      'Read PR status, base/head, change size and optionally a page of its description.',
      z
        .object({
          ...target,
          number,
          includeBody: z.boolean().default(false),
          offset: z.number().int().min(0).default(0),
          limit: z.number().int().min(1).max(6000).default(1800),
        })
        .strict(),
      async (input, signal) => {
        const row = await pull(input, signal)
        return {
          ...select(row, [
            'number',
            'title',
            'state',
            'draft',
            'merged',
            'mergeable_state',
            'changed_files',
            'additions',
            'deletions',
            'html_url',
            'updated_at',
          ]),
          ...(input.includeBody && { body: textPage(String(row.body ?? ''), input.offset, input.limit) }),
          base: select(object(row.base), ['ref', 'sha']),
          head: select(object(row.head), ['ref', 'sha']),
        }
      },
    ),
    readAction(
      'pull_files',
      'Page through changed file names and counts. Supply path to inspect its patch on that page. Optional SHAs reject a moving PR.',
      z
        .object({
          ...target,
          number,
          ...paging,
          path: z.string().min(1).max(1024).optional(),
          offset: z.number().int().min(0).default(0),
          expectedHead: sha.optional(),
          expectedBase: sha.optional(),
        })
        .strict(),
      async (input, signal) => {
        const verify = async () => {
          if (!input.expectedHead && !input.expectedBase) return
          const row = await pull(input, signal)
          if (
            (input.expectedHead && object(row.head).sha !== input.expectedHead) ||
            (input.expectedBase && object(row.base).sha !== input.expectedBase)
          )
            throw Error('PR changed. Read its current base and head.')
        }
        await verify()
        const rows = array(
          await get(input, '/pulls/' + input.number + '/files?' + pageParams(input.page, input.limit), signal),
        )
        await verify()
        const files = rows
          .filter((row) => !input.path || row.filename === input.path)
          .map((row) => {
            const file = select(row, ['filename', 'previous_filename', 'status', 'additions', 'deletions'])
            return !input.path
              ? file
              : {
                  ...file,
                  patch: typeof row.patch === 'string' ? textPage(row.patch, input.offset, 3000) : null,
                }
          })
        return {
          files,
          nextPage: rows.length === input.limit && input.page * input.limit < 3000 ? input.page + 1 : null,
          ...(rows.length === input.limit && input.page * input.limit >= 3000 && { providerFileLimit: 3000 }),
        }
      },
    ),
    readAction(
      'commit_checks',
      'List CI checks for one exact commit. Read only failed conclusions with failuresOnly.',
      z.object({ ...target, sha, ...paging, failuresOnly: z.boolean().default(false) }).strict(),
      async (input, signal) => {
        const result = object(
          await get(input, '/commits/' + input.sha + '/check-runs?' + pageParams(input.page, input.limit), signal),
        )
        const rows = array(result.check_runs)
        const items = rows
          .filter(
            (row) =>
              !input.failuresOnly ||
              ['failure', 'timed_out', 'action_required', 'cancelled', 'stale', 'startup_failure'].includes(
                String(row.conclusion),
              ),
          )
          .map((row) => select(row, ['id', 'name', 'status', 'conclusion', 'details_url', 'completed_at']))
        return {
          sha: input.sha,
          items,
          total: result.total_count ?? null,
          nextPage: rows.length === input.limit ? input.page + 1 : null,
        }
      },
    ),
    readAction(
      'commit_statuses',
      'Read external CI status contexts and their combined state for one exact commit.',
      z.object({ ...target, sha, ...paging }).strict(),
      async (input, signal) => {
        const result = object(
          await get(input, '/commits/' + input.sha + '/status?' + pageParams(input.page, input.limit), signal),
        )
        const rows = array(result.statuses)
        return {
          sha: input.sha,
          state: result.state ?? null,
          total: result.total_count ?? null,
          items: rows.map((row) =>
            select(row, ['context', 'state', 'description', 'target_url', 'updated_at']),
          ),
          nextPage: rows.length === input.limit ? input.page + 1 : null,
        }
      },
    ),
    readAction(
      'issue_comments',
      'Read a page of issue or PR discussion with authors and timestamps.',
      z.object({ ...target, number, ...paging }).strict(),
      async (input, signal) => {
        const rows = array(
          await get(input, '/issues/' + input.number + '/comments?' + pageParams(input.page, input.limit), signal),
        )
        return {
          items: rows.map((row) => ({
            ...select(row, ['id', 'html_url', 'created_at', 'updated_at', 'body']),
            author: row.user ? (object(row.user).login ?? null) : null,
          })),
          nextPage: rows.length === input.limit ? input.page + 1 : null,
        }
      },
    ),
    readAction(
      'pull_list',
      'List open, closed or all pull requests in the connected repository.',
      z.object({ ...target, state: z.enum(['open', 'closed', 'all']).default('open'), ...paging }).strict(),
      async (input, signal) => {
        const params = pageParams(input.page, input.limit)
        params.set('state', input.state)
        const rows = array(await get(input, '/pulls?' + params, signal))
        return {
          items: rows.map((row) =>
            select(row, ['number', 'title', 'state', 'draft', 'updated_at', 'html_url']),
          ),
          nextPage: rows.length === input.limit ? input.page + 1 : null,
        }
      },
    ),
  ]
}
