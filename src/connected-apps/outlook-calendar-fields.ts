import { z } from 'zod'
import { ToolNotExecutedError, type JsonObject } from '#roppo-harness'
import { graphId } from './graph-paging.ts'
import { object, select } from './provider-tool.ts'

export const calendar = { calendarId: graphId.optional().describe('Omit for the primary calendar.') }
export const page = {
  limit: z.number().int().min(1).max(50).optional(),
  cursor: z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .optional()
    .describe('Reuse the same query when continuing.'),
}
export const isoInstant = z.iso.datetime({ offset: true })
export const viewRange = { start: isoInstant, end: isoInstant }
export const summaryFields =
  'id,subject,start,end,isAllDay,isCancelled,showAs,type,seriesMasterId,originalStartTimeZone,location,changeKey'
export const graphHeaders = {
  Prefer: 'IdType="ImmutableId", outlook.timezone="UTC", outlook.body-content-type="text"',
}
export const calendarPath = (id?: string) => (id ? '/calendars/' + encodeURIComponent(id) : '/calendar')
export const eventPath = (calendarId?: string, id?: string) =>
  calendarPath(calendarId) + '/events' + (id ? '/' + encodeURIComponent(id) : '')
export const graphRows = (value: unknown) => {
  if (!Array.isArray(value)) throw Error('Graph did not return a collection')
  return value.map(object)
}
export function instantRange(start: string, end: string, maxDays?: number) {
  const length = Date.parse(end) - Date.parse(start)
  if (!(length > 0) || (maxDays && length >= maxDays * 86_400_000))
    throw new ToolNotExecutedError(
      maxDays ? 'Choose a positive range shorter than ' + maxDays + ' days' : 'End must follow start',
    )
  return length
}
export function dateTimeUtc(iso: string) {
  return { dateTime: new Date(iso).toISOString().slice(0, -1), timeZone: 'UTC' }
}
export function exactEvent(row: Record<string, unknown>, id: string) {
  if (row.id !== id) throw new ToolNotExecutedError('Graph returned a different event')
}
export function eventSummary(row: JsonObject) {
  return {
    ...select(row, [
      'id',
      'subject',
      'start',
      'end',
      'isAllDay',
      'isCancelled',
      'showAs',
      'type',
      'seriesMasterId',
      'originalStartTimeZone',
    ]),
    ...(row.location && { location: object(row.location).displayName ?? '' }),
    ...(typeof row['@odata.etag'] === 'string' && { etag: row['@odata.etag'] }),
  }
}
