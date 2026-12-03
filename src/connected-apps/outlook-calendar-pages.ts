import { ToolNotExecutedError } from '#roppo-harness'
import { stableDigest } from '../sources.ts'
import type { Store } from '../store.ts'

type Account = { id: string; account: string; graphUserId?: string }
type Link = { credential: string; binding: string; href: string; expires: number }
const records = 'outlook-calendar-cursor'
const expired = () =>
  new ToolNotExecutedError('Calendar cursor expired or belongs to another query. Start from the first page.')

export function forgetCalendarPages(store: Store, credential: string) {
  store.db
    .prepare("DELETE FROM records WHERE kind=? AND json_extract(body,'$.credential')=?")
    .run(records, credential)
}

function allowedLink(raw: unknown, path: string, account: Account) {
  if (typeof raw !== 'string' || raw.length > 16000) throw Error('Invalid Graph continuation')
  const link = new URL(raw)
  const parts = link.pathname.split('/').map(decodeURIComponent)
  if (
    link.origin !== 'https://graph.microsoft.com' ||
    link.username ||
    link.password ||
    link.hash ||
    parts[1] !== 'v1.0'
  )
    throw Error('Unexpected Graph continuation')
  let resource: string[]
  if (parts[2]?.toLowerCase() === 'me') resource = parts.slice(3)
  else if (
    parts[2]?.toLowerCase() === 'users' &&
    [account.graphUserId, account.account].some((id) => id && id.toLowerCase() === parts[3]?.toLowerCase())
  )
    resource = parts.slice(4)
  else throw Error('Unexpected Graph calendar owner')
  const expected = path.split('/').slice(1).map(decodeURIComponent)
  // Graph can canonicalize /me/calendar/calendarView to /me/calendarView.
  if (
    expected.join('/') === 'calendar/calendarView' &&
    resource.length === 1 &&
    resource[0]?.toLowerCase() === 'calendarview'
  )
    resource = ['calendar', ...resource]
  if (
    resource.length !== expected.length ||
    expected.some((p, i) =>
      i === 1 && expected[0] === 'calendars'
        ? p !== resource[i]
        : p.toLowerCase() !== resource[i]?.toLowerCase(),
    )
  )
    throw Error('Unexpected Graph calendar collection')
  return link
}

/** Keep Microsoft's complete nextLink in the host. A short handle binds it to this grant, range and collection. */
export async function calendarPage(
  store: Store,
  account: Account,
  path: string,
  query: Record<string, string>,
  cursor: string | undefined,
  read: (next?: URL) => Promise<Record<string, unknown>>,
) {
  const binding = stableDigest([account.id, path, query])
  let next: URL | undefined
  if (cursor) {
    const record = store.get<Link>(records, cursor)
    if (!record || record.binding !== binding || record.expires <= Date.now()) throw expired()
    next = allowedLink(record.href, path, account)
  }
  const result = await read(next)
  const raw = result['@odata.nextLink']
  if (raw == null) return { value: result.value, cursor: null }
  const href = allowedLink(raw, path, account).href
  const handle = stableDigest([binding, href]).slice(0, 32),
    now = Date.now()
  store.atomic(() => {
    store.db
      .prepare("DELETE FROM records WHERE kind=? AND json_extract(body,'$.expires')<=?")
      .run(records, now)
    store.put(records, handle, { credential: account.id, binding, href, expires: now + 3_600_000 })
    store.db
      .prepare(
        'DELETE FROM records WHERE kind=? AND rowid IN (SELECT rowid FROM records WHERE kind=? ORDER BY rowid DESC LIMIT -1 OFFSET 2048)',
      )
      .run(records, records)
  })
  return { value: result.value, cursor: handle }
}
