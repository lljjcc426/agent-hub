import {defaultStateDirectory} from './product-paths.ts'
import {memoryPolicySchema} from './memory-policy.ts'
import {maxSubagents,maxTurnMs,shellOutputBytes} from './execution-limits.ts'
import {httpDeploymentSchema} from './http-deployment.ts'
import {backendPackageReferences} from './backends/plugin-contract.ts'
import {delegationConfigSchema} from './delegation/contract.ts'
import { readFileSync } from 'node:fs'
import { isAbsolute, resolve, dirname } from 'node:path'
import { z } from 'zod'
import {builtins} from './prompts.ts'
import {backendsSchema,executionSchema,validateBackendSelection} from './backend-config.ts'
import {chatBotSettings,dingtalkBotSettings,sourcePluginsSchema,sourceCapabilitiesSchema,toolConnectionsSchema} from './connector-config.ts'
import {decisionConfigSchema} from './decision-config.ts'
import {browserConfigSchema} from './browser-contract.ts'
import {watchdogConfigSchema} from './watchdog-contract.ts'
import {viewPluginsSchema} from './workspace-view-package.ts'
import {remoteWorkspaceOptions,sshTargetAddress} from '#roppo-harness'

// Installed dependencies are optional execution inputs. They never enter code checkpoints.
const runtimeDirectory=z.string().max(512).refine(value=>
  ['node_modules','.venv'].includes(value.split('/').at(-1)??'') &&
  value.split('/').every(part=>/^[\w.@-]+$/.test(part) && !['.','..','.git'].includes(part)),
  'Expected a project-relative node_modules or .venv directory')
const projectPolicy=z.object({
  testCommand:z.string().trim().min(1).max(16000),
  budget:z.object({
    maxMinutes:z.number().positive().max(43200).optional(),
    cost:z.object({maxUsd:z.number().positive(),inputUsdPerMillion:z.number().nonnegative(),outputUsdPerMillion:z.number().nonnegative()}).strict().optional(),
  }).strict().refine(b=>b.maxMinutes!==undefined||b.cost!==undefined,'Set a time or cost budget').optional(),
}).strict()
export type ProjectPolicy=z.infer<typeof projectPolicy>

const sourceSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_-]*$/),
  label:z.string().min(1).max(100).optional(),
  kind: z.string().regex(/^[a-z][a-z0-9_-]*$/),
  allowedActors: z.array(z.string()).default([]),
  enabled: z.boolean().default(true),
  capabilities:sourceCapabilitiesSchema,
  resourceAccess:z.object({history:z.boolean().optional(),files:z.boolean().optional()}).strict().optional(),
  options:z.record(z.string(),z.unknown()).prefault({}),
  observed:z.boolean().optional(),
  allowedBots: z.array(z.string()).default([]),
  admission: z.record(z.string(),z.object({
    listedUnaddressed: z.enum(['inferred','ignore']).default('inferred'),
    unlistedAddressed: z.enum(['explicit','inferred','ignore']).default('ignore'),
    unlistedUnaddressed: z.enum(['inferred','ignore']).default('ignore'),
  }).strict()).prefault({}),
  memberSync:z.object({scope:z.string().optional(),enabled:z.boolean().default(false)}).strict().optional(),
  listenScopes: z.array(z.string()).optional(),
  replyModel: z.object({
    backend: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
    model: z.string().trim().min(1).max(300).optional(),
  }).strict().optional(),
  pollSeconds: z.number().min(1).default(60),
  github: z.object({ command: z.string().default('/agent'), receiveAll: z.boolean().default(false), gh: z.string().default('gh'),transport:z.enum(['http','gh']).default('http'),tokenEnv:z.string().optional() }).strict().optional(),
  feishu: z.object({ cli: z.string().optional(), appIdEnv: z.string().optional(), appSecretEnv: z.string().optional(), verificationTokenEnv: z.string().optional(), chats: z.array(z.string()), mentionId: z.string().optional(), liveEvents:z.boolean().default(false),lifecycleEvents:z.boolean().default(true),historyCheckSeconds:z.number().int().min(5).max(86400).default(60),historyCheckLimit:z.number().int().min(1).max(100).default(20),otherChats:z.enum(['ignore','mentions']).default('ignore'),directMessages:z.boolean().default(false), command:z.string().default('/agent') }).strict().optional(),
  wecom:z.object({
    botIdEnv:z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),secretEnv:z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
    wsUrl:z.string().url().default('wss://openws.work.weixin.qq.com').refine(s=>{const u=new URL(s);return !u.username&&!u.password&&!u.search&&!u.hash&&(u.protocol==='wss:'||u.protocol==='ws:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname))},'Use WSS or loopback WS with no URL credentials'),
    chats:z.array(z.string().min(1).max(200)).default([]),directMessages:z.boolean().default(true),
    otherChats:z.enum(['ignore','mentions']).default('ignore'),
    downloadHosts:z.array(z.string().regex(/^[a-z0-9.-]+$/)).default(['weixin.qq.com','qpic.cn']),
  }).strict().optional(),
  cwd: z.string(),
  workspace:z.object({mode:z.enum(['source','directory','git-worktree']).default('git-worktree'),project:projectPolicy.optional(),runtimeDirectories:z.array(runtimeDirectory).max(16).optional(),prepare:z.object({command:z.string().min(1),args:z.array(z.string()).default([])}).strict().optional()}).strict().optional(),
  sandbox: z.enum(['read-only', 'workspace-write']).default('read-only'),
  repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional(),
  replyUrl: z.string().url().optional(),
  tokenEnv: z.string().optional(),
}).strict().superRefine((s,ctx)=>{
  if(s.workspace?.project&&(s.workspace.mode!=='directory'||s.sandbox!=='workspace-write'))ctx.addIssue({code:'custom',message:'Code projects require a writable directory workspace'})
  if(s.kind==='local'&&!s.allowedActors.length)ctx.addIssue({code:'custom',message:'Local source requires an operator identity'})
  if(s.replyModel && s.kind!=='qq' && s.kind!=='wechat')ctx.addIssue({code:'custom',message:'Reply model requires a QQ or WeChat connector'})
  if(s.kind==='github'&&!s.repository)ctx.addIssue({code:'custom',message:'GitHub source requires repository'})
  if(s.kind==='feishu'&&(!s.feishu||(!s.feishu.cli&&(!s.feishu.appIdEnv||!s.feishu.appSecretEnv))))ctx.addIssue({code:'custom',message:'Feishu source requires CLI or app credential environment names'})
  if(s.kind==='feishu'&&s.feishu&&!s.feishu.chats.length&&(s.feishu.cli||s.capabilities.events||s.capabilities.replies||!s.capabilities.resources||s.resourceAccess?.files===false))ctx.addIssue({code:'custom',path:['feishu','chats'],message:'Select groups for messaging or enable document-only access'})
  if(s.kind==='dingtalk'&&(!dingtalkBotSettings.safeParse(s.options.dingtalk).success||s.listenScopes===undefined))ctx.addIssue({code:'custom',message:'DingTalk source requires bot credentials and explicit group scopes'})
  if(s.kind==='wecom'&&!s.wecom)ctx.addIssue({code:'custom',message:'WeCom source requires smart-bot configuration'})
  if((s.kind==='wechat'||s.kind==='qq')&&(!chatBotSettings.safeParse(s.options.chatBot).success||!s.listenScopes||!s.options.officeBotPrincipal))
    ctx.addIssue({code:'custom',message:'Chat bot requires an account, credentials and selected conversations'})
})
import {webhookConfigSchema} from './webhook-protocol.ts'
export const deviceProfile = z.strictObject({
  label: z.string().trim().min(1).max(100),
  purpose: z.string().trim().max(240).regex(/^[^\x00-\x1f\x7f]*$/),
  tags: z.array(z.string().trim().min(1).max(32).regex(/^[^,，\x00-\x1f\x7f]+$/)).max(12),
})
export const configSchema = z.object({
  stateDir: z.string().default('.roppo'),
  personalWorkspace: z.boolean().optional(),
  port: z.number().int().min(0).max(65535).default(4319),
  http:httpDeploymentSchema.optional(),
  webhooks:webhookConfigSchema.optional(),
  codex: z.string().default('codex'),
  backends:backendsSchema,
  backendPlugins:backendPackageReferences,
  execution:executionSchema,
  decision:decisionConfigSchema,
  sourcePlugins:sourcePluginsSchema,
  viewPlugins:viewPluginsSchema,
  toolConnections:toolConnectionsSchema,
  sshTargets:z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),sshTargetAddress.extend({
    ...deviceProfile.partial().shape,
    owner:z.string().min(1).max(256),
    workspace:remoteWorkspaceOptions.optional(),
  })).optional(),
  officeCliPath:z.string().min(1).refine(isAbsolute,'Use an absolute path to OfficeCLI').optional(),
  delegation:z.union([z.undefined(),delegationConfigSchema]).optional(),
  browser:browserConfigSchema,
  roppoMemory:memoryPolicySchema.pick({enabled:true,writeMode:true,interestThreshold:true,embedding:true,maxCallsPerDay:true}).extend({
    localModelDirectory:z.string().refine(isAbsolute).optional(),
    workLog:z.boolean().default(true),
    // Internal fallback for deployments that need the original three entries.
    experiencePreview:z.enum(['full','evidence']).optional(),
  }).strict().refine(v=>!v.embedding||!v.localModelDirectory,'Select only one embedding provider').optional(),
  model: z.string().optional(),
  models:z.object({router:z.string().optional(),worker:z.string().optional(),subagent:z.string().optional()}).strict().prefault({}),
  effort: z.enum(['low', 'medium', 'high', 'xhigh']).default('high'),
  concurrency: z.number().int().min(0).default(2),
  turnTimeoutMs: z.number().int().min(1000).default(1_800_000),
  directTurnTimeoutMs: z.union([z.literal(0),z.number().int().min(1000).max(maxTurnMs)]).optional()
    .describe('Direct chat turn deadline in milliseconds. Zero disables the deadline.'),
  // Older installations persisted work.maxAgents up to 128. Normalize those values on load.
  work:z.object({sandboxDriver:z.enum(['codex','seatbelt','bubblewrap','disabled']).default('codex'),backgroundTimeoutMs:z.number().int().min(100).default(7_200_000),maxAgents:z.number().int().min(1).max(128).overwrite(limit=>Math.min(limit,maxSubagents)).default(maxSubagents),maxDepth:z.number().int().min(1).max(16).default(5),maxOutputBytes:z.number().int().min(1024).max(shellOutputBytes.max).default(shellOutputBytes.default),autoRecover:z.boolean().default(true),network:z.boolean().default(true)}).strict().prefault({}),
  delivery:z.object({
    branchPrefix:z.string().regex(/^[a-z][a-z0-9_-]{0,31}\/$/).optional(),
    protectedBranches:z.array(z.string().regex(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*(?:\/\*)?$/).max(100)).max(64).optional(),
    commitStyle:z.enum(['conventional','chinese','plain']).optional(),
    commitName:z.string().min(1).optional(),
    commitEmail:z.string().email().optional(),
    workerPublish:z.boolean().default(false),authorization:z.enum(['per-head','policy']).default('per-head'),maxDraftLines:z.number().int().min(1).default(100000),automatedReviewers:z.array(z.string()).default([]),maxReviewRounds:z.number().int().min(1).max(10).default(3),autoMerge:z.boolean().default(false),mergeGh:z.string().optional(),requiredReviewers:z.array(z.string()).default([]),maxChangedLines:z.number().int().min(1).default(200),requireChecks:z.boolean().default(true),method:z.enum(['squash','merge','rebase']).default('squash')}).strict()
    // Older versions persisted these complete placeholder pairs in settings/current.
    .overwrite(delivery=>{
      const {commitName,commitEmail,...rest}=delivery
      return (commitName==='Super-agent' && commitEmail==='superagent@localhost.invalid') ||
        (commitName==='Roppo' && commitEmail==='roppo@localhost.invalid') ? rest : delivery
    })
    .prefault({}),
  watchdog: watchdogConfigSchema,
  prompts: z.object({ shared:z.string().default(''), router:z.string().default(''), worker:z.string().default(''), delivery:z.string().default(''),
    personality:z.string().max(4000).optional(),
    team:z.object({communication:z.string().default(''),scope:z.string().default(''),delivery:z.string().default('')}).strict().prefault({}),
    skills:z.record(z.string().regex(/^[a-z][a-z0-9-]*$/),z.string()).prefault({}),
    overrides:z.record(z.string().refine(id=>id in builtins,'Unknown prompt part'),z.object({text:z.string(),base:z.string().regex(/^[a-f0-9]{64}$/)}).strict()).prefault({}),
  }).strict().prefault({}).superRefine((value,ctx)=>{
    if(Object.keys(value.skills).some(k=>['roppo','roppo-worker','superagent','superagent-worker','workspace-worker','github','feishu','dsh-superagent-github','dsh-superagent-feishu'].includes(k)))ctx.addIssue({code:'custom',message:'Reserved built-in skill name'})
    if(JSON.stringify(value).length>64000)ctx.addIssue({code:'custom',message:'Prompt configuration exceeds 64000 characters'})
    for(const [part,required] of [['environment',['{variables}']],['runtime/environment',['{variables}']],['policy',['{version}','{mode}','{rules}']],['runtime/policy',['{version}','{mode}','{rules}']],['runtime/policy/none',['{version}','{mode}']]] as const){
      const text=value.overrides[part]?.text
      if(text!==undefined&&required.some(key=>!text.includes(key)))ctx.addIssue({code:'custom',path:['overrides',part],message:'Required template placeholders missing'})
    }
  }),
  acceptMode: z.enum(['off', 'observe', 'auto']).default('observe'),
  rules: z.array(z.object({ id: z.string().min(1).max(80), instruction: z.string().min(1).max(8000) }).strict()).default([]).superRefine((rules,ctx)=>{if(new Set(rules.map(r=>r.id)).size!==rules.length)ctx.addIssue({code:'custom',message:'Duplicate rule id'})}),
  sources: z.array(sourceSchema).min(1),
}).strict()
export type Config = z.infer<typeof configSchema>
export type SourceConfig = Config['sources'][number]
export function loadConfig(path: string): Config {
  const base = dirname(resolve(path))
  const raw = JSON.parse(readFileSync(path, 'utf8'))
  const config = configSchema.parse(raw)
  validateBackendSelection(config)
  config.stateDir = raw.stateDir === undefined ? defaultStateDirectory(base) : resolve(base, config.stateDir)
  for(const plugin of config.viewPlugins)plugin.directory=resolve(base,plugin.directory)
  for(const plugin of config.backendPlugins)plugin.directory=resolve(base,plugin.directory)
  for(const backend of Object.values(config.backends))if(backend.kind==='plugin'){backend.readPaths=backend.readPaths.map(p=>resolve(base,p));backend.writePaths=backend.writePaths.map(p=>resolve(base,p))}
  for(const plugin of config.sourcePlugins){if('module'in plugin)plugin.module=resolve(base,plugin.module);else{plugin.directory=resolve(base,plugin.directory);plugin.readPaths=plugin.readPaths.map(path=>resolve(base,path))}}
  for(const connection of Object.values(config.toolConnections))if(connection.transport.kind==='stdio'&&connection.transport.cwd)connection.transport.cwd=resolve(base,connection.transport.cwd)
  const ids = new Set<string>()
  for (const source of config.sources) {
    if (ids.has(source.id)) throw new Error('Duplicate source id: ' + source.id)
    ids.add(source.id)
    source.cwd = resolve(base, source.cwd)
    if (source.kind === 'github' && !source.repository) throw new Error('GitHub source requires repository')
  }
  return config
}
