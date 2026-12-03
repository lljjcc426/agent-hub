/**
 * node --import tsx tools/benchmarks/connected-apps/calendar-context.ts --tokenizer http://127.0.0.1:19272
 * Counts JSON tool definitions and one result page. The Graph data is synthetic.
 */
import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'
import { ConnectorManager } from '#roppo-harness'
import type { CommunicationBinding } from '../../../src/connected-apps/communications-auth.ts'
import { graphRows } from '../../../src/connected-apps/outlook-calendar-fields.ts'
import { object } from '../../../src/connected-apps/provider-tool.ts'
import { outlookCalendar } from '../../../src/connected-apps/outlook-calendar.ts'
import { openTokenizer } from './measure.ts'

const { values } = parseArgs({
  options: { tokenizer: { type: 'string', default: 'http://127.0.0.1:19272' } },
})
const { tokenizer, count } = await openTokenizer(values.tokenizer!)
const time = (hour: number) => ({
  dateTime: '2026-12-04T' + String(hour).padStart(2, '0') + ':00:00.0000000',
  timeZone: 'UTC',
})
const raw = {
  value: [
    ['Review release checklist', 'Check support coverage, rollout dates and open decisions.'],
    ['Campus project handoff', 'Discuss milestones, room bookings and the next review.'],
  ].map(([subject, agenda], i) => ({
    id: 'fixture' + i,
    subject,
    type: 'singleInstance',
    start: time(i + 9),
    end: time(i + 10),
    isAllDay: false,
    isCancelled: false,
    location: { displayName: 'Room ' + (i + 1) },
    showAs: 'busy',
    originalStartTimeZone: 'UTC',
    changeKey: 'revision' + i,
    '@odata.etag': 'W/"v1"',
    body: { contentType: 'text', content: agenda },
    attendees: ['mira', 'alex'].map((name) => ({
      emailAddress: { name, address: name + '@example.test' },
      type: 'required',
      status: { response: 'accepted' },
    })),
    organizer: { emailAddress: { name: 'Jo', address: 'jo@example.test' } },
    isOrganizer: true,
  })),
}
const unused = async (): Promise<never> => {
  throw Error('Unexpected operation in read-only fixture')
}
let reads = 0
const api: CommunicationBinding = {
  revision: 'fixture',
  writeAccess: false,
  options: { calendarAccess: 'write', outlookMail: false },
  isCurrent: () => true,
  get: unused,
  post: unused,
  gmailHeaders: unused,
  searchSlack: unused,
  schedule: unused,
  changeEvent: unused,
  async calendarPage(path, query) {
    reads++
    assert.equal(path, '/calendar/calendarView')
    const fields = (query.$select ?? '').split(',')
    assert(fields.includes('id') && fields.includes('start'))
    assert(!fields.includes('body') && !fields.includes('attendees'))
    await new Promise((resolve) => setImmediate(resolve))
    return { value: raw.value, cursor: null }
  },
}
const tools = outlookCalendar(api)
const manager = new ConnectorManager()
manager.register({ id: 'outlook', revision: api.revision, principal: 'fixture', tools, shareReads: true })
const args = { start: '2026-12-04T00:00:00Z', end: '2026-12-05T00:00:00Z' }
const fixed = manager.bind('fixture', [{ connection: 'outlook', tool: 'calendar_view', where: args }])
  .tools[0]!
const replies = await Promise.all(
  ['reader-a', 'reader-b'].map((taskId) =>
    fixed.execute(args, {
      principal: 'fixture',
      runId: 'bench',
      taskId,
      operationId: taskId,
      signal: new AbortController().signal,
    }),
  ),
)
assert.equal(reads, 1)
assert.deepEqual(replies[0], replies[1])
const projectedEvents = graphRows(object(replies[0]).items)
assert.equal(projectedEvents.length, raw.value.length)
for (const [i, event] of projectedEvents.entries()) {
  for (const field of ['id', 'subject', 'start', 'end', 'isCancelled'] as const)
    assert.deepEqual(event[field], raw.value[i]![field])
}
const schema = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }))
const [all, selected, rawTokens, projected] = await Promise.all([
  count(JSON.stringify(schema)),
  count(JSON.stringify(schema.filter((t) => t.name === 'calendar_view'))),
  count(JSON.stringify(raw)),
  count(JSON.stringify(replies[0])),
])
console.log(
  JSON.stringify(
    {
      fixture:
        'Two synthetic appointments, with an agenda and two attendees each. Task: list their IDs, subjects, start/end times and cancellation states.',
      tokenizer,
      actions: schema.length,
      simultaneousReaders: replies.length,
      upstreamFixtureReads: reads,
      sameTaskFields: true,
      jsonTokens: {
        allCalendarToolSchemas: all,
        rangeToolSchema: selected,
        fullFixturePage: rawTokens,
        projectedPage: projected,
      },
    },
    null,
    2,
  ),
)
