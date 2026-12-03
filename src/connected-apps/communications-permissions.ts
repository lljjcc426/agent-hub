import { z } from 'zod'
import type { CommunicationApp } from './communications-auth.ts'

export const accessOptions = z.strictObject({
  outlookMail: z.boolean().optional(),
  calendarAccess: z.enum(['none', 'read', 'write']).optional(),
  searchAccess: z.enum(['none', 'public', 'private']).optional(),
  searchFiles: z.boolean().optional(),
  searchPeople: z.boolean().optional(),
})
export type AccessOptions = z.infer<typeof accessOptions>

export function validateAccess(kind: CommunicationApp, options: AccessOptions, allowWrite: boolean) {
  if (
    (options.outlookMail === false &&
      (kind !== 'outlook' || allowWrite || !options.calendarAccess || options.calendarAccess === 'none')) ||
    (kind !== 'outlook' && options.calendarAccess && options.calendarAccess !== 'none') ||
    (kind !== 'slack' && options.searchAccess && options.searchAccess !== 'none') ||
    ((options.searchFiles || options.searchPeople) &&
      (kind !== 'slack' || !options.searchAccess || options.searchAccess === 'none'))
  )
    throw Error('Unsupported permissions for this application')
}

export function extraScopes(kind: CommunicationApp, options: AccessOptions): string[] {
  if (kind === 'outlook') {
    if (options.calendarAccess === 'write') return ['Calendars.ReadWrite']
    if (options.calendarAccess === 'read') return ['Calendars.Read']
  }
  if (kind !== 'slack' || !options.searchAccess || options.searchAccess === 'none') return []
  return [
    'search:read.public',
    ...(options.searchAccess === 'private'
      ? ['search:read.private', 'search:read.im', 'search:read.mpim']
      : []),
    ...(options.searchFiles ? ['search:read.files'] : []),
    ...(options.searchPeople ? ['search:read.users'] : []),
  ]
}
