import type { JsonObject } from '#roppo-harness'
import { githubRepository } from '../github-read.ts'
import { officeResource } from './development-office.ts'
import { chinaResourceKey } from './china.ts'

type Target = { connection: string; resource: string; actions: ReadonlyMap<string, unknown> }
type Hint = { connection: string; tool: string; arguments: JsonObject }

/** A reference in the user's message may identify one fixed read without a catalog round trip. */
export function suggestedAppRead(text: string, targets: Target[]): Hint | undefined {
  const prompt = text.slice(0, 8000)
  const urls = [...prompt.matchAll(/https:\/\/[^\s<>"'）】，。)]+/gi)].flatMap((match) => {
    try {
      return [new URL(match[0].replace(/[.,;:]+$/, ''))]
    } catch {
      return []
    }
  })
  const candidates: Hint[] = []
  const add = (t: Target, tool: string, args: JsonObject) => {
    if (t.actions.has(tool)) candidates.push({ connection: t.connection, tool, arguments: args })
  }
  for (const t of targets) {
    const kind = t.connection.split(':')[1]
    if (kind === 'github') {
      const links = urls
        .filter((u) => u.hostname === 'github.com')
        .map((u) => /^\/([^/]+\/[^/]+)\/(pull|issues)\/(\d+)(?:\/|$)/.exec(u.pathname))
        .filter((m) => m !== null)
      if (links.length) {
        for (const m of links) {
          const repository = githubRepository(m[1]!)
          if (repository && (!t.resource || repository === t.resource))
            add(t, m[2] === 'pull' ? 'pull_get' : 'issue_get', { number: Number(m[3]), ...(!t.resource && {repository}) })
        }
        continue
      }
      const mentioned = [
        ...prompt.matchAll(/(?:^|[^\w.\/-])([A-Z0-9][A-Z0-9_.-]*\/[A-Z0-9_.-]+)(?=$|[^A-Z0-9_.\/-])/gi),
      ].map((m) => m[1]!.toLowerCase().replace(/\.$/, ''))
      const repositories = [...new Set(mentioned.map(name => githubRepository(name)).filter(Boolean))]
      if (t.resource ? mentioned.length && !mentioned.includes(t.resource) : repositories.length !== 1) continue
      for (const m of prompt.matchAll(
        /(?:\b(pull\s+request|PR|issue)\b|(合并请求|拉取请求|议题))\s*#\s*(\d+)\b/gi,
      )) {
        const n = Number(m[3])
        if (n > 0 && n <= 2147483647)
          add(t, /issue|议题/i.test(m[1] ?? m[2]!) ? 'issue_get' : 'pull_get', { number: n, ...(!t.resource && {repository:repositories[0]!}) })
      }
    } else if (kind === 'linear') {
      for (const m of prompt.matchAll(/\b[A-Z][A-Z0-9_]{1,30}-[1-9]\d{0,9}\b/g))
        add(t, 'issue_get', { id: m[0] })
    } else if (kind === 'notion') {
      for (const url of urls) {
        const id = officeResource('notion', url.href)
        if (id && (!t.resource || t.resource === id)) add(t, 'page_get', t.resource ? {} : { id })
      }
    } else if (kind === 'slack') {
      for (const u of urls) {
        const m = /(?:^|\/)archives\/([CG][A-Z0-9]{2,30})\/p(\d{1,15})(\d{6})\/?$/.exec(u.pathname)
        if (m && /(?:^|\.)slack\.com$/.test(u.hostname))
          add(t, 'message_get', { channel: m[1]!, ts: m[2] + '.' + m[3] })
      }
    } else if (kind === 'feishu') {
      const source = t.resource.split('/')[0]
      for (const u of urls)
        if (chinaResourceKey('feishu', source + '/' + u.href) === t.resource)
          add(t, t.actions.has('document_info') ? 'document_info' : 'table_fields', {})
    }
  }
  const unique = new Map(candidates.map((h) => [JSON.stringify(h), h]))
  return unique.size === 1 ? unique.values().next().value : undefined
}
