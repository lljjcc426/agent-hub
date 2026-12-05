import { z } from 'zod'

export const readArguments = z.record(z.string(), z.json())
export const delegatedRead = z
  .object({
    connection: z.string().min(1),
    tool: z.string().min(1),
    arguments: readArguments,
  })
  .strict()
export const directDelegatedRead = delegatedRead.extend({
  arguments: z.union([readArguments, z.literal('assistant')]),
})

export type AssignedRead = z.infer<typeof delegatedRead>
export type DirectAssignedRead = z.infer<typeof directDelegatedRead>
export type PinnedRead = DirectAssignedRead & { revision: string }
