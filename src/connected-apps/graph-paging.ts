import { z } from 'zod'
import { ToolNotExecutedError } from '#roppo-harness'

export const graphId = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9_+=/-]+$/)

export function graphCursor(next: unknown, path: string) {
  if (typeof next !== 'string') return null
  const link = new URL(next)
  if (
    link.origin !== 'https://graph.microsoft.com' ||
    link.username ||
    link.password ||
    link.hash ||
    decodeURIComponent(link.pathname) !== decodeURIComponent('/v1.0/me' + path)
  )
    throw Error('Unexpected Graph continuation')
  for (const key of ['$skiptoken', '$skip']) {
    const value = link.searchParams.get(key)
    if (value) return key + '=' + value
  }
  throw Error('Unsupported Graph continuation')
}

export function continuation(cursor?: string): Record<string, string> {
  if (!cursor) return {}
  const match = /^(\$skip|\$skiptoken)=(.+)$/s.exec(cursor)
  if (!match || (match[1] === '$skip' && !/^\d+$/.test(match[2]!)))
    throw new ToolNotExecutedError('Invalid Outlook cursor')
  return { [match[1]!]: match[2]! }
}
