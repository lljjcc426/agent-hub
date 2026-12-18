import type {Config} from './config.ts'
import {cliProfileSchema} from './cli-mcp-profile.ts'
import {z} from 'zod'

const envName=z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
const id=z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)
export const dingtalkBotSettings=z.object({appIdEnv:envName,appSecretEnv:envName}).strict()
export const sourcePluginsSchema=z.array(z.union([
  z.object({module:z.string().min(1)}).strict(),
  z.object({directory:z.string().min(1),digest:z.string().regex(/^[a-f0-9]{64}$/),replaceBuiltin:z.boolean().default(false),readPaths:z.array(z.string().min(1)).default([])}).strict(),
])).default([])
export const sourceCapabilitiesSchema=z.object({events:z.boolean().default(true),replies:z.boolean().default(true),resources:z.boolean().default(true)}).strict().prefault({})
export const toolConnectionsSchema=z.record(id,z.object({
  enabled:z.boolean().default(true),label:z.string().min(1).optional(),
  transport:z.discriminatedUnion('kind',[
    cliProfileSchema,
    z.object({kind:z.literal('plugin'),sourceId:id}).strict(),
    z.object({kind:z.literal('stdio'),command:z.string().min(1),args:z.array(z.string()).default([]),cwd:z.string().optional(),env:z.record(envName,envName).prefault({})}).strict(),
    z.object({kind:z.literal('http'),url:z.string().url().refine(value=>{const u=new URL(value);return !u.username&&!u.password&&(u.protocol==='https:'||u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname))},'Use HTTPS or loopback HTTP without credentials'),headerEnv:z.record(z.string().regex(/^[A-Za-z0-9-]+$/),envName).prefault({})}).strict(),
  ]),
  availableTools:z.array(z.string().min(1).max(200)).max(150).optional(),
  allowedTools:z.array(z.string().min(1)).min(1),
  readOnlyTools:z.array(z.string().min(1)).optional(),
  // A host declaration of disjoint write targets. Tool descriptions and model
  // arguments alone never establish independence. Values must be canonical.
  writePartitions:z.array(z.strictObject({
    tool:z.string().min(1).max(200),
    argument:z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/),
    values:z.array(z.string().min(1).max(128).refine(value=>value.trim()===value)).min(2).max(256)
      .refine(values=>new Set(values).size===values.length,'Duplicate write partition'),
  })).max(150).optional(),
  assistantReadTools:z.array(z.string().min(1)).optional(),
  timeoutMs:z.number().int().min(100).max(600_000).default(120_000),
}).strict()
  .refine(c=>c.readOnlyTools?.every(name=>c.allowedTools.includes(name))??true,'readOnlyTools must be allowed on the connection')
  .refine(c=>!c.writePartitions || (new Set(c.writePartitions.map(p=>p.tool)).size===c.writePartitions.length &&
    c.writePartitions.every(p=>c.allowedTools.includes(p.tool) && !c.readOnlyTools?.includes(p.tool))),
    'Use a single partition rule per allowed write tool')
  .refine(c=>c.assistantReadTools?.every(name=>c.readOnlyTools?.includes(name))??true,'assistantReadTools must be declared read-only')).prefault({})
export type ToolConnection=z.infer<typeof toolConnectionsSchema>[string]

export function directConnectionEnabled(config: Pick<Config,'toolConnections'|'execution'>, id: string) {
  const connection=config.toolConnections[id]
  return !!connection?.enabled && (connection.transport.kind==='stdio'||connection.transport.kind==='http') &&
    config.execution.direct?.toolConnections?.includes(id)===true
}

/** Deployment changes need a controlled restart; dynamic admission settings do not. */
export function sourceDeployment(source:Record<string,unknown>){return Object.fromEntries(['id','kind','cwd','workspace','sandbox','repository','feishu','wecom','github','replyUrl','tokenEnv','options','capabilities','observed'].map(k=>[k,source[k]]))}
