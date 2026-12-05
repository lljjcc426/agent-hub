import { z } from 'zod'
import { visibleWorkbenchPath } from './chat-workbench-files.ts'

export const delegationGrant = z.discriminatedUnion('scope', [
  z.object({scope:z.literal('project')}).strict(),
  z.object({scope:z.literal('files'), paths:z.array(z.string().refine(visibleWorkbenchPath)).max(24)}).strict()
])
export type DelegationGrant = z.infer<typeof delegationGrant>
