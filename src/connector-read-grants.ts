import { z } from 'zod'
export const delegatedRead = z
  .object({
    connection: z.string().min(1),
    tool: z.string().min(1),
    arguments: z.record(z.string(), z.json()),
  })
  .strict()
export type AssignedRead = z.infer<typeof delegatedRead>
export type PinnedRead = AssignedRead & { revision: string }
