import { createHash } from 'node:crypto'
import { z } from 'zod'
import { ToolNotExecutedError, type JsonObject } from '#roppo-harness'
import type { CommunicationBinding } from './communications-auth.ts'
import { graphId } from './graph-paging.ts'
import {
  calendar,
  eventPath,
  exactEvent,
  graphHeaders,
  dateTimeUtc,
  isoInstant,
  instantRange,
} from './outlook-calendar-fields.ts'
import { writeAction } from './provider-tool.ts'

const local = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?$/)
const zone = z.string().min(1).max(80).describe('IANA time zone, e.g. Asia/Shanghai, or UTC.')
const when = z.union([
  z.strictObject({ start: isoInstant, end: isoInstant }),
  z.strictObject({ start: local, end: local, timeZone: zone }),
  z.strictObject({
    startDate: z.iso.date(),
    endDate: z.iso.date().describe('Exclusive end date.'),
    timeZone: zone,
  }),
])
const attendees = z.array(z.email().max(254)).max(50)
const subject = z.string().trim().min(1).max(255)
const location = z.string().trim().max(300)
const etag = z
  .string()
  .max(512)
  .regex(/^(?:W\/)?"[\x21\x23-\x7E]+"$/)
  .describe('Exact etag returned by event_get.')
const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const
const recurrence = z.strictObject({
  pattern: z.enum(['daily', 'weekly']),
  interval: z.number().int().min(1).max(99).optional(),
  days: z.array(z.enum(weekdays)).min(1).max(7).optional(),
  end: z.union([
    z.strictObject({ count: z.number().int().positive().max(999) }),
    z.strictObject({ until: z.iso.date() }),
  ]),
})
function times(w: z.infer<typeof when>) {
  if (!('timeZone' in w)) {
    instantRange(w.start, w.end)
    return { start: dateTimeUtc(w.start), end: dateTimeUtc(w.end), isAllDay: false }
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: w.timeZone })
  } catch {
    throw new ToolNotExecutedError('Choose a supported IANA time zone')
  }
  const allDay = 'startDate' in w
  const start = allDay ? w.startDate + 'T00:00:00' : w.start
  const end = allDay ? w.endDate + 'T00:00:00' : w.end
  if (![start, end].every((value) => isoInstant.safeParse(value + 'Z').success))
    throw new ToolNotExecutedError('Invalid local event time')
  instantRange(start + 'Z', end + 'Z')
  return {
    start: { dateTime: start, timeZone: w.timeZone },
    end: { dateTime: end, timeZone: w.timeZone },
    isAllDay: allDay,
  }
}
function series(input: z.infer<typeof recurrence>, start: { dateTime: string; timeZone: string }) {
  const startDate = start.dateTime.slice(0, 10)
  if ('until' in input.end && input.end.until < startDate)
    throw new ToolNotExecutedError('Recurrence ends before the event')
  if (input.pattern === 'daily' && input.days)
    throw new ToolNotExecutedError('Weekdays apply only to a weekly series')
  const days = input.days ?? [weekdays[new Date(startDate + 'T12:00:00Z').getUTCDay()]!]
  return {
    pattern: {
      type: input.pattern,
      interval: input.interval ?? 1,
      ...(input.pattern === 'weekly' && { daysOfWeek: [...new Set(days)], firstDayOfWeek: 'monday' }),
    },
    range: {
      startDate,
      recurrenceTimeZone: start.timeZone,
      ...('count' in input.end
        ? { type: 'numbered', numberOfOccurrences: input.end.count }
        : { type: 'endDate', endDate: input.end.until }),
    },
  }
}
function people(addresses: string[]) {
  if (new Set(addresses.map((a) => a.toLowerCase())).size !== addresses.length)
    throw new ToolNotExecutedError('Use distinct attendee addresses')
  return addresses.map((address) => ({ emailAddress: { address }, type: 'required' }))
}
export function eventWrites(api: CommunicationBinding) {
  async function precondition(
    path: string,
    id: string,
    expected: string,
    scope: 'event' | 'series',
    signal: AbortSignal,
    attendeeOnly = false,
  ) {
    let row: Record<string, unknown>
    try {
      row = await api.get(
        path,
        new URLSearchParams({ $select: 'id,type,changeKey,isOrganizer' }),
        signal,
        graphHeaders,
      )
    } catch (error) {
      if (error instanceof ToolNotExecutedError) throw error
      throw new ToolNotExecutedError('Could not verify the current event. No change was sent.')
    }
    if (attendeeOnly && row.isOrganizer !== false)
      throw new ToolNotExecutedError('Only an invited attendee can respond to this meeting')
    exactEvent(row, id)
    if (row['@odata.etag'] !== expected)
      throw new ToolNotExecutedError('Event changed. Read the event and review the change again.')
    if (!['singleInstance', 'occurrence', 'exception', 'seriesMaster'].includes(String(row.type)))
      throw new ToolNotExecutedError('Graph did not confirm the event type. Read the event again.')
    if ((row.type === 'seriesMaster') !== (scope === 'series'))
      throw new ToolNotExecutedError('Select the intended occurrence or explicitly choose the whole series')
    return { ...graphHeaders, 'If-Match': expected }
  }
  const target = {
    ...calendar,
    id: graphId,
    etag,
    scope: z
      .enum(['event', 'series'])
      .optional()
      .describe('Use series only to change the whole recurring series.'),
  }
  return [
    writeAction(
      'event_create',
      'Create an appointment or recurring meeting. Adding attendees sends invitations. Use local timeZone for recurring events across daylight-saving changes.',
      z.strictObject({
        ...calendar,
        subject,
        when,
        location: location.optional(),
        attendees: attendees.optional(),
        text: z.string().max(16000).optional(),
        recurrence: recurrence.optional(),
      }),
      async (a, s, ctx) => {
        const timing = times(a.when)
        const transactionId = createHash('sha256')
          .update(JSON.stringify([ctx.principal, ctx.runId, ctx.taskId, ctx.operationId]))
          .digest('hex')
        const row = await api.changeEvent(
          'POST',
          eventPath(a.calendarId),
          {
            subject: a.subject,
            ...timing,
            transactionId,
            ...(a.location && { location: { displayName: a.location } }),
            ...(a.text && { body: { contentType: 'Text', content: a.text } }),
            ...(a.attendees && { attendees: people(a.attendees) }),
            ...(a.recurrence && { recurrence: series(a.recurrence, timing.start) }),
          },
          s,
          graphHeaders,
        )
        if (typeof row.id !== 'string' || !row.id) throw Error('Graph did not confirm event creation')
        return { id: row.id, status: 'created' }
      },
    ),
    writeAction(
      'event_update',
      'Update selected event fields. Graph may notify attendees. attendees replaces the full invitee list. Get its current etag first.',
      z.strictObject({
        ...target,
        subject: subject.optional(),
        when: when.optional(),
        location: location.optional(),
        attendees: attendees.optional(),
      }),
      async (a, s) => {
        const changes: JsonObject = {
          ...(a.subject && { subject: a.subject }),
          ...(a.when && times(a.when)),
          ...(a.location !== undefined && { location: { displayName: a.location } }),
          ...(a.attendees && { attendees: people(a.attendees) }),
        }
        if (!Object.keys(changes).length)
          throw new ToolNotExecutedError('Specify at least one event field to update')
        const path = eventPath(a.calendarId, a.id),
          headers = await precondition(path, a.id, a.etag, a.scope ?? 'event', s)
        const row = await api.changeEvent('PATCH', path, changes, s, headers)
        if (row.id !== a.id) throw Error('Graph did not confirm the event update')
        return { id: a.id, status: 'updated' }
      },
    ),
    writeAction(
      'event_respond',
      'Accept, tentatively accept or decline an invitation. By default Graph notifies the organizer. Get the current etag first.',
      z.strictObject({
        ...target,
        response: z.enum(['accept', 'tentativelyAccept', 'decline']),
        sendResponse: z.boolean().optional(),
        comment: z.string().max(2000).optional(),
      }),
      async (a, s) => {
        const path = eventPath(a.calendarId, a.id),
          headers = await precondition(path, a.id, a.etag, a.scope ?? 'event', s, true)
        const result = await api.changeEvent(
          'POST',
          path + '/' + a.response,
          { sendResponse: a.sendResponse ?? true, ...(a.comment && { comment: a.comment }) },
          s,
          headers,
        )
        if (result.accepted !== true) throw Error('Graph did not confirm submission of the response')
        return { id: a.id, response: a.response, status: 'accepted_for_processing' }
      },
    ),
    writeAction(
      'event_delete',
      'Delete the selected appointment or occurrence. Deleting an organizer’s meeting sends a cancellation to attendees.',
      z.strictObject(target),
      async (a, s) => {
        const path = eventPath(a.calendarId, a.id),
          headers = await precondition(path, a.id, a.etag, a.scope ?? 'event', s)
        const result = await api.changeEvent('DELETE', path, undefined, s, headers)
        if (result.accepted !== true) throw Error('Graph did not confirm event deletion')
        return { id: a.id, status: 'deleted' }
      },
    ),
  ]
}
