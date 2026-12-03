import { it, expect } from 'vitest'
import { ConnectorManager, ToolNotExecutedError, type JsonObject } from '#roppo-harness'
import { communicationConnection } from '../src/connected-apps/communications.ts'
import { CommunicationAccounts } from '../src/connected-apps/communications-auth.ts'
import type { AppConnection } from '../src/connected-apps/contract.ts'
import { fixture, ctx, origin, response } from './fixtures/communication-apps.ts'

const read = (app: AppConnection, name: string, args: JsonObject) =>
  app.tools.find((t) => t.name === name)!.execute(args, ctx)
const window = { start: '2026-12-03T09:00:00+08:00', end: '2026-12-03T10:00:00+08:00' }
const etag = 'W/"v1="'
it('upgrades an existing mail account only after successful consent; calendar-only grants and refresh scopes are independent of mail writes', async () => {
  const f = fixture('outlook'),
    old = await f.login(true)
  expect(old.tools.map((t) => t.name)).not.toContain('calendar_view')
  f.returnedScopes('User.Read Mail.ReadWrite Mail.Send')
  expect(
    await f.accounts.callback('outlook', origin, f.start(false, { calendarAccess: 'write' }), f.nonce()),
  ).toBe(false)
  expect(old.isCurrent?.()).toBe(true)
  f.returnedScopes(undefined)
  const upgraded = await f.login(false, { outlookMail: false, calendarAccess: 'write' })
  expect(f.auth().searchParams.get('scope')!.split(' ')).toEqual([
    'offline_access',
    'User.Read',
    'Calendars.ReadWrite',
  ])
  expect(upgraded.tools.map((t) => t.name)).toContain('event_update')
  expect(upgraded.tools.map((t) => t.name)).not.toContain('message_get')
  expect(old.isCurrent?.()).toBe(false)
  const readonly = await f.login(true, { calendarAccess: 'read' })
  expect(readonly.tools.map((t) => t.name)).toContain('message_send')
  expect(readonly.tools.map((t) => t.name)).not.toContain('event_create')
  expect(f.auth().searchParams.get('scope')).toContain('Calendars.Read')
  expect(() => f.start(false, { outlookMail: false })).toThrow()
})
it('coalesces fixed calendar reads; returns compact occurrences and resumes the original owned nextLink after reopening the grant', async () => {
  const f = fixture('outlook'),
    app = await f.login(false, { calendarAccess: 'read' }),
    manager = new ConnectorManager()
  manager.register(app)
  let first = 0,
    second = 0,
    title = 'Check-in'
  const href = 'https://graph.microsoft.com/v1.0/users/u/calendarView?$skiptoken=xy%2B1&extra=preserved'
  f.inject((url) => {
    if (url.href === href) {
      second++
      return response({ value: [] })
    }
    if (url.pathname === '/v1.0/me/calendar/calendarView') {
      expect(url.searchParams.get('startDateTime')).toBe(window.start)
      expect(url.searchParams.get('$select')).not.toContain('body')
      first++
      return response({
        value: [
          {
            id: 'e1',
            type: 'exception',
            subject: title,
            start: { dateTime: '2026-12-03T01:30:00', timeZone: 'UTC' },
            body: { content: 'whole private agenda' },
            attendees: ['ignored'],
          },
        ],
        '@odata.nextLink': href,
      })
    }
  })
  const fixed = manager.bind('alice', [{ connection: 'outlook', tool: 'calendar_view', where: window }])
    .tools[0]!
  const [a, b] = await Promise.all([
    fixed.execute(window, ctx),
    fixed.execute(window, { ...ctx, taskId: 'other', operationId: 'op2' }),
  ])
  expect(first).toBe(1)
  expect(a).toEqual(b)
  const page = a as { items: JsonObject[]; cursor: string }
  expect(page.items[0]).toMatchObject({ id: 'e1', subject: title, type: 'exception' })
  expect(JSON.stringify(a)).not.toContain('private agenda')
  expect(page.cursor).toMatch(/^[a-f\d]{32}$/)
  const bob = await f.login(false, { calendarAccess: 'read' }, 'bob')
  const bobView = bob.tools.find((t) => t.name === 'calendar_view')!
  const requests = f.calls.length
  await expect(
    bobView.execute({ ...window, cursor: page.cursor }, { ...ctx, principal: 'bob' }),
  ).rejects.toThrow('cursor')
  expect(f.calls).toHaveLength(requests)
  const freshAccounts = new CommunicationAccounts(f.dir, f.store)
  try {
    const reopened = communicationConnection(freshAccounts, 'outlook', 'alice')!
    expect(await read(reopened, 'calendar_view', { ...window, cursor: page.cursor })).toEqual({
      items: [],
      cursor: null,
    })
    await expect(
      read(reopened, 'calendar_view', { ...window, start: '2026-12-02T01:00:00Z', cursor: page.cursor }),
    ).rejects.toThrow('cursor')
    await expect(
      read(reopened, 'calendar_view', { ...window, calendarId: 'elsewhere', cursor: page.cursor }),
    ).rejects.toThrow('cursor')
    expect(second).toBe(1)
  } finally {
    freshAccounts.close()
  }
  const proof = app.accessResource!('calendar_view', window, a)!
  title = 'Rescheduled'
  await expect(app.verifyResource!('calendar_view', proof, ctx.signal)).rejects.toThrow('changed')
  for (const next of [
    'https://graph.microsoft.com/v1.0/users/another/calendarView?$skip=10',
    'https://graph.microsoft.com/v1.0/me/calendars/other/calendarView?$skip=10',
  ]) {
    f.inject(() => response({ value: [], '@odata.nextLink': next }))
    await expect(read(app, 'calendar_view', window)).rejects.toThrow(/owner|collection/)
  }
  expect(f.store.get('outlook-calendar-cursor', page.cursor)).toBeTruthy()
  f.accounts.disconnect('outlook', 'alice')
  expect(f.store.get('outlook-calendar-cursor', page.cursor)).toBeUndefined()
})
it('uses read-only POST for free/busy, omits meeting details, and refuses incomplete or different schedules', async () => {
  const f = fixture('outlook'),
    app = await f.login(false, { calendarAccess: 'read' })
  const a = { ...window, addresses: ['Alice@example.net', 'room@example.net'], intervalMinutes: 30 }
  f.inject((url, init) => {
    expect(url.pathname).toBe('/v1.0/me/calendar/getSchedule')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toMatchObject({
      startTime: { dateTime: '2026-12-03T01:00:00.000', timeZone: 'UTC' },
      availabilityViewInterval: 30,
    })
    return response({
      value: [
        {
          scheduleId: 'alice@example.net',
          availabilityView: '02',
          scheduleItems: [{ subject: 'Private meeting' }],
        },
        { scheduleId: 'room@example.net', error: { message: 'unavailable' } },
      ],
    })
  })
  const slots = await read(app, 'free_busy', a)
  expect(slots).toMatchObject({
    items: [
      { address: 'alice@example.net', slots: '02' },
      { address: 'room@example.net', status: 'unavailable' },
    ],
  })
  expect(JSON.stringify(slots)).not.toContain('Private meeting')
  const before = f.calls.length
  await expect(read(app, 'free_busy', { ...a, end: a.start })).rejects.toThrow('range')
  expect(f.calls.length).toBe(before)
  f.inject(() => response({ value: [{ scheduleId: 'unexpected@example.net', availabilityView: '00' }] }))
  await expect(read(app, 'free_busy', a)).rejects.toThrow('unexpected')
})
it('preserves Shanghai all-day dates and weekly wall-clock recurrences, sends a stable creation id, and guards stale or whole-series mutations', async () => {
  const f = fixture('outlook'),
    app = await f.login(false, { calendarAccess: 'write', outlookMail: false })
  const changes: { method: string; body: JsonObject | undefined; headers: Headers }[] = []
  let type = 'singleInstance',
    version = etag,
    deny = false
  f.inject((url, init) => {
    const headers = new Headers(init.headers)
    if (init.method === 'GET') return response({ id: 'event', type, '@odata.etag': version })
    expect(url.pathname).toMatch(/^\/v1.0\/me\/calendar\/events(?:\/event)?$/)
    changes.push({
      method: init.method!,
      headers,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    })
    if (deny) return new Response(null, { status: 412 })
    return init.method === 'DELETE'
      ? new Response(null, { status: 204 })
      : response({ id: 'event' }, init.method === 'POST' ? 201 : 200)
  })
  const input = {
    subject: 'Weekly stand-up',
    when: { start: '2026-03-02T09:00:00', end: '2026-03-02T09:30:00', timeZone: 'America/New_York' },
    recurrence: { pattern: 'weekly', days: ['monday'], end: { count: 4 } },
    attendees: ['organizer@example.net'],
  }
  await read(app, 'event_create', input)
  await read(app, 'event_create', input)
  expect(changes[0]!.body).toMatchObject({
    start: { dateTime: '2026-03-02T09:00:00', timeZone: 'America/New_York' },
    recurrence: {
      pattern: { daysOfWeek: ['monday'] },
      range: { type: 'numbered', numberOfOccurrences: 4, recurrenceTimeZone: 'America/New_York' },
    },
  })
  expect(changes[0]!.body!.transactionId).toBe(changes[1]!.body!.transactionId)
  await read(app, 'event_create', {
    subject: 'Holiday',
    when: { startDate: '2026-12-03', endDate: '2026-12-04', timeZone: 'Asia/Shanghai' },
  })
  expect(changes[2]!.body).toMatchObject({
    start: { dateTime: '2026-12-03T00:00:00', timeZone: 'Asia/Shanghai' },
    isAllDay: true,
  })
  await expect(
    read(app, 'event_create', { ...input, when: { ...input.when, timeZone: 'invalid/zone' } }),
  ).rejects.toThrow('time zone')
  const target = { id: 'event', etag }
  version = 'W/"v2="'
  await expect(read(app, 'event_update', { ...target, subject: 'Moved' })).rejects.toThrow('changed')
  version = etag
  type = 'unknown'
  await expect(read(app, 'event_delete', target)).rejects.toThrow('event type')
  type = 'seriesMaster'
  await expect(read(app, 'event_delete', target)).rejects.toThrow('series')
  expect(changes).toHaveLength(3)
  await read(app, 'event_update', { ...target, scope: 'series', subject: 'Revised' })
  expect(changes[3]).toMatchObject({ method: 'PATCH', body: { subject: 'Revised' } })
  expect(changes[3]!.headers.get('if-match')).toBe(etag)
  deny = true
  await expect(read(app, 'event_delete', { ...target, scope: 'series' })).rejects.toThrow(
    ToolNotExecutedError,
  )
  deny = false
  expect(await read(app, 'event_delete', { ...target, scope: 'series' })).toMatchObject({ status: 'deleted' })
  expect(changes.at(-1)?.body).toBeUndefined()
})
it('reads calendar details on demand and pages agenda and guests without losing the source event identity', async () => {
  const f = fixture('outlook'),
    app = await f.login(false, { calendarAccess: 'read' })
  f.inject((url) => {
    if (url.pathname.endsWith('/calendars'))
      return response({
        value: [{ id: 'team', name: 'Team', canEdit: true, permissions: 'never projected' }],
      })
    expect(url.pathname).toBe('/v1.0/me/calendars/team/events/e1')
    return response({
      id: 'e1',
      subject: 'Review',
      '@odata.etag': etag,
      body: { contentType: 'text', content: 'a'.repeat(3000) },
      attendees: Array.from({ length: 25 }, (_, i) => ({ emailAddress: { address: i + '@example.net' } })),
    })
  })
  expect(await read(app, 'calendars_list', {})).toEqual({
    items: [{ id: 'team', name: 'Team', canEdit: true }],
    cursor: null,
  })
  const input = { calendarId: 'team', id: 'e1' }
  const brief = await read(app, 'event_get', input)
  expect(brief).toMatchObject({ etag })
  expect(brief).not.toHaveProperty('attendees')
  const full = await read(app, 'event_get', { ...input, details: true })
  expect(full).toMatchObject({ nextOffset: 2400, nextAttendeeOffset: 20 })
  expect(
    await read(app, 'event_get', { ...input, details: true, offset: 2400, attendeeOffset: 20 }),
  ).toMatchObject({ text: 'a'.repeat(600), nextOffset: null, nextAttendeeOffset: null })
  f.inject(() => response({ id: 'wrong' }))
  await expect(read(app, 'event_get', input)).rejects.toThrow('different')
})

it('cannot replay a higher-privilege optional grant on a legacy host and fails a scoped refresh closed', async () => {
  const f = fixture('outlook')
  const old = await f.login(),
    key = JSON.stringify(['outlook', 'alice'])
  const legacy = f.store.get<{ client: string }>('communication-account', key)!.client
  f.setExpiry(1)
  const upgraded = await f.login(false, { calendarAccess: 'read', outlookMail: false })
  expect(f.store.get<{ client: string }>('communication-account', key)!.client).not.toBe(legacy)
  expect(old.isCurrent?.()).toBe(false)
  f.returnedScopes('User.Read Mail.Read')
  const before = f.calls.length
  await expect(read(upgraded, 'calendar_view', window)).rejects.toThrow('permissions')
  expect(f.calls.slice(before).every((c) => c.url.pathname.endsWith('/token'))).toBe(true)
  expect(f.accounts.status('outlook', 'alice').status).toBe('auth_required')
  f.returnedScopes(undefined)
  f.setExpiry(3600)
  await f.login()
  expect(f.store.get<{ client: string }>('communication-account', key)!.client).toBe(legacy)
})
it('responds to an invitation on the chosen calendar with the reviewed ETag and distinguishes a failed read from an unconfirmed response', async () => {
  const f = fixture('outlook'),
    app = await f.login(false, { calendarAccess: 'write' })
  let organizer = false,
    failedRead = false,
    lostAck = false,
    writes = 0
  f.inject((url, init) => {
    if (init.method === 'GET') {
      if (failedRead) throw Error('unreachable')
      return response({ id: 'e', type: 'singleInstance', isOrganizer: organizer, '@odata.etag': etag })
    }
    writes++
    expect(url.pathname).toBe('/v1.0/me/calendars/team/events/e/tentativelyAccept')
    expect(new Headers(init.headers).get('if-match')).toBe(etag)
    expect(JSON.parse(String(init.body))).toEqual({ sendResponse: false })
    if (lostAck) throw Error('lost response')
    return new Response(null, { status: 202 })
  })
  const args = { calendarId: 'team', id: 'e', etag, response: 'tentativelyAccept', sendResponse: false }
  organizer = true
  await expect(read(app, 'event_respond', args)).rejects.toThrow('invited')
  organizer = false
  failedRead = true
  await expect(read(app, 'event_respond', args)).rejects.toThrow(ToolNotExecutedError)
  expect(writes).toBe(0)
  failedRead = false
  expect(await read(app, 'event_respond', args)).toMatchObject({ status: 'accepted_for_processing' })
  lostAck = true
  await expect(read(app, 'event_respond', args)).rejects.not.toBeInstanceOf(ToolNotExecutedError)
  expect(writes).toBe(2)
})
