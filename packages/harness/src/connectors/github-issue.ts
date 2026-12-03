import type { ConnectorConnection, ConnectorManager } from './manager.js'
import type { Json, JsonObject, ToolContext } from '../contracts/index.js'
import { openMcpConnection, type McpConnectionOptions } from './mcp.js'

export interface IssueBinding {
  id: string
  principal: string
  revision: string
  account: string
  repository: string
}
const object = (value: Json | undefined): JsonObject | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined

/** One stable contract for native REST and the official GitHub MCP issue_read operation. */
export function githubIssueConnection(
  binding: IssueBinding,
  read: (number: number, context: ToolContext) => Promise<Json>,
): ConnectorConnection {
  if (
    !/^[A-Z\d](?:[A-Z\d-]{0,38})$/i.test(binding.account) ||
    !/^[A-Z\d][A-Z\d-]{0,38}\/[A-Z\d_.-]{1,100}$/i.test(binding.repository) ||
    ['.', '..'].includes(binding.repository.split('/')[1]!)
  )
    throw new Error('Invalid GitHub issue binding')
  const repository = binding.repository.toLowerCase(),
    account = binding.account
  return {
    ...binding,
    shareReads: true,
    tools: [
      {
        name: 'issue_get',
        description: 'Read an issue by number in ' + repository + '.',
        effect: 'read',
        inputSchema: {
          type: 'object',
          required: ['number'],
          additionalProperties: false,
          properties: { number: { type: 'integer', minimum: 1, maximum: 2147483647 } },
        },
        async execute(args, context) {
          const number = args.number
          if (
            typeof number !== 'number' ||
            !Number.isSafeInteger(number) ||
            number < 1 ||
            number > 2147483647 ||
            Object.keys(args).length !== 1
          )
            throw new Error('Invalid issue number')
          const response = object(await read(number, context))
          const issue = object(response?.issue) ?? response
          if (
            !issue ||
            issue.number !== number ||
            typeof issue.title !== 'string' ||
            !['open', 'closed'].includes(String(issue.state))
          )
            throw new Error('GitHub returned an invalid issue')
          const url = 'https://github.com/' + repository + '/issues/' + number
          for (const target of [issue.html_url, issue.url].filter((value) => typeof value === 'string'))
            if (
              String(target).toLowerCase() !== url &&
              String(target).toLowerCase() !==
                'https://api.github.com/repos/' + repository + '/issues/' + number
            )
              throw new Error('GitHub returned another resource')
          return {
            account,
            repository,
            number,
            title: issue.title,
            state: issue.state!,
            url,
            ...(typeof issue.body === 'string' && { body: issue.body }),
          }
        },
      },
    ],
  }
}

function mcpObject(value: Json): JsonObject {
  const result = object(value)
  if (!result || result.isError) throw new Error('GitHub MCP rejected the operation')
  const structured = object(result.structuredContent)
  if (structured) return structured
  const text =
    Array.isArray(result.content) && result.content.map(object).find((block) => block?.type === 'text')?.text
  if (typeof text === 'string') {
    const parsed = object(JSON.parse(text))
    if (parsed) return parsed
  }
  throw new Error('GitHub MCP returned no object')
}

export async function connectGithubIssueMcp(
  manager: ConnectorManager,
  binding: IssueBinding,
  options: Pick<McpConnectionOptions, 'transport' | 'signal' | 'timeoutMs'> & { shareReads?: boolean },
) {
  const connection = await openMcpConnection(
    {
      ...options,
      principal: binding.principal,
      namespace: 'github',
      allowTools: { get_me: 'read', issue_read: 'read' },
    },
    false,
  )
  try {
    const me = connection.tools.find((t) => t.name === 'github__get_me')!
    const issue = connection.tools.find((t) => t.name === 'github__issue_read')!
    const [owner, repo] = binding.repository.split('/')
    const check = async (ctx: ToolContext) => {
      const result = mcpObject(await me.execute({}, ctx))
      const account = result.login ?? object(result.user)?.login
      if (typeof account !== 'string' || account.toLowerCase() !== binding.account.toLowerCase())
        throw new Error('GitHub account binding changed')
    }
    const native = githubIssueConnection(binding, async (number, ctx) => {
      await check(ctx)
      const value = mcpObject(
        await issue.execute({ method: 'get', owner: owner!, repo: repo!, issue_number: number }, ctx),
      )
      await check(ctx)
      return value
    })
    manager.register({
      ...native,
      shareReads: options.shareReads ?? native.shareReads,
      isCurrent: connection.isCurrent,
      close: connection.close,
    })
  } catch (error) {
    await connection.close()
    throw error
  }
}
