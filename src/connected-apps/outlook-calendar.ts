import { z } from 'zod'
import { ToolNotExecutedError, type HarnessTool, type JsonObject } from '#roppo-harness'
import type { CommunicationBinding } from './communications-auth.ts'
import { graphId } from './graph-paging.ts'
import {
  calendar,
  page,
  viewRange,
  summaryFields,
  graphHeaders,
  calendarPath,
  eventPath,
  graphRows,
  instantRange,
  dateTimeUtc,
  exactEvent,
  eventSummary,
} from './outlook-calendar-fields.ts'
import { object, readAction, select } from './provider-tool.ts'
import { eventWrites } from './outlook-event-writes.ts'

export function outlookCalendar(api: CommunicationBinding): HarnessTool[] {
  if (!api.options.calendarAccess || api.options.calendarAccess === 'none') return []
  const get = (path: string, query: Record<string, string>, signal: AbortSignal) =>
    api.get(path, new URLSearchParams(query), signal, graphHeaders)
  const tools = [
    readAction(
      'calendars_list',
      'List calendars in the connected Outlook account.',
      z.strictObject(page),
      async (a, signal) => {
        const path = '/calendars'
        const result = await api.calendarPage(
          path,
          { $select: 'id,name,canEdit,isDefaultCalendar', $top: String(a.limit ?? 15) },
          a.cursor,
          signal,
          graphHeaders,
        )
        return {
          items: graphRows(result.value).map((item) =>
            select(item, ['id', 'name', 'canEdit', 'isDefaultCalendar']),
          ),
          cursor: result.cursor,
        }
      },
    ),
    readAction(
      'calendar_view',
      'List occurrences and exceptions in a time range. Supply ISO timestamps with offsets. Results are in UTC.',
      z.strictObject({ ...calendar, ...viewRange, ...page }),
      async (a, signal) => {
        instantRange(a.start, a.end)
        const path = calendarPath(a.calendarId) + '/calendarView'
        const result = await api.calendarPage(
          path,
          { startDateTime: a.start, endDateTime: a.end, $select: summaryFields, $top: String(a.limit ?? 10) },
          a.cursor,
          signal,
          graphHeaders,
        )
        return { items: graphRows(result.value).map(eventSummary), cursor: result.cursor }
      },
    ),
    readAction(
      'event_get',
      'Read one Outlook event, its version and recurrence. Request agenda text and attendees only when needed.',
      z.strictObject({
        ...calendar,
        id: graphId,
        details: z.boolean().optional(),
        offset: z.number().int().min(0).max(8_000_000).optional(),
        attendeeOffset: z.number().int().nonnegative().optional(),
      }),
      async (a, signal) => {
        const fields =
          summaryFields +
          ',isOrganizer,organizer,webLink,recurrence,responseStatus' +
          (a.details ? ',attendees,body' : '')
        const row = object(await get(eventPath(a.calendarId, a.id), { $select: fields }, signal))
        exactEvent(row, a.id)
        const brief = {
          ...eventSummary(row),
          ...select(row, ['isOrganizer', 'organizer', 'webLink', 'recurrence', 'responseStatus']),
        }
        if (!a.details) return brief
        const body = row.body ? object(row.body) : {},
          text = String(body.content ?? '')
        const offset = a.offset ?? 0,
          attendeeOffset = a.attendeeOffset ?? 0,
          attendees = graphRows(row.attendees ?? [])
        return {
          ...brief,
          bodyType: body.contentType ?? 'text',
          text: text.slice(offset, offset + 2400),
          nextOffset: text.length > offset + 2400 ? offset + 2400 : null,
          attendees: attendees
            .slice(attendeeOffset, attendeeOffset + 20)
            .map((person) => select(person, ['emailAddress', 'type', 'status'])),
          nextAttendeeOffset: attendees.length > attendeeOffset + 20 ? attendeeOffset + 20 : null,
        }
      },
    ),
    readAction(
      'free_busy',
      'Get compact free/busy slots for people or rooms in a Microsoft work or school account (0 free, 1 tentative, 2 busy, 3 out of office, 4 elsewhere).',
      z.strictObject({
        ...viewRange,
        addresses: z.array(z.email().max(254)).min(1).max(20),
        intervalMinutes: z.number().int().min(5).max(1440).optional(),
      }),
      async (a, signal) => {
        const duration = instantRange(a.start, a.end, 62),
          interval = a.intervalMinutes ?? 30
        const slots = Math.ceil(duration / (interval * 60_000))
        if (slots * a.addresses.length > 12000)
          throw new ToolNotExecutedError('Narrow the range or use a longer slot interval')
        const requested = new Set(a.addresses.map((address) => address.toLowerCase()))
        if (requested.size !== a.addresses.length)
          throw new ToolNotExecutedError('Use distinct schedule addresses')
        const result = await api.schedule(
          {
            schedules: a.addresses,
            startTime: dateTimeUtc(a.start),
            endTime: dateTimeUtc(a.end),
            availabilityViewInterval: interval,
          },
          signal,
        )
        const items = graphRows(result.value).map((row): JsonObject => {
          const address = String(row.scheduleId)
          if (!requested.delete(address.toLowerCase())) throw Error('Graph returned an unexpected schedule')
          if (row.error) return { address, status: 'unavailable' }
          if (
            typeof row.availabilityView !== 'string' ||
            !/^[0-4]+$/.test(row.availabilityView) ||
            row.availabilityView.length !== slots
          )
            throw Error('Graph returned incomplete availability')
          return { address, slots: row.availabilityView }
        })
        if (requested.size) throw Error('Graph omitted a schedule')
        return { start: a.start, end: a.end, intervalMinutes: interval, items }
      },
    ),
  ]
  return api.options.calendarAccess === 'write' ? [...tools, ...eventWrites(api)] : tools
}
