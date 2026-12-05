import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store } from '../src/store.ts'
import {
  ChatPermissions,
  actionFacts,
  permissionCard,
  type PermissionActor,
} from '../src/chat-permissions.ts'
import { resultSites } from '../src/tool-sites.ts'
import { toolReceipt, toolTrace } from '../src/tool-trace.ts'

const databases: { root: string; store: Store }[] = []
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'chat-permission-'))
  const store = new Store(join(root, 'state.sqlite'))
  databases.push({ root, store })
  return { store, permissions: new ChatPermissions(store) }
}
afterEach(() => {
  for (const { root, store } of databases.splice(0)) {
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})
const actor: PermissionActor = {
  mode: 'ask',
  conversationId: 'chat',
  runId: 'turn',
  triggerId: 'trigger',
  workerId: 'router',
}
const receipt = { success: true, contentItems: [{ type: 'inputText' as const, text: 'saved' }] }

it('retries a confirmed GitHub 403 once per explicit resume and preserves the original receipt',async()=>{
  const {permissions,store}=fixture()
  const worker={...actor,mode:'full' as const,ticketId:'original'}
  const refused={success:false,contentItems:[{type:'inputText' as const,text:JSON.stringify({source:'github',status:'access_denied',httpStatus:403})}]}
  let executions=0
  const push=()=>permissions.run(worker,'github_git',{action:'push',branch:'fix'},{sha:'abc'},async()=>++executions<3?refused:receipt)
  await push()
  const original=permissions.forChat('chat')[0]!
  permissions.retryRejectedGitHubEffects('other','resume-1')
  expect(await push()).toEqual(refused)
  permissions.retryRejectedGitHubEffects('original','resume-1')
  await Promise.all([push(),push()])
  permissions.retryRejectedGitHubEffects('original','resume-1')
  expect(await push()).toEqual(refused)
  expect(executions).toBe(2)
  permissions.retryRejectedGitHubEffects('original','resume-2')
  expect(await push()).toEqual(receipt)
  permissions.retryRejectedGitHubEffects('original','resume-3')
  expect(await push()).toEqual(receipt)
  expect(executions).toBe(3)
  expect(store.get('chat-permission',original.id)).toEqual(original)
})

it('expires an unsubmitted proposal after a correction while retaining committed effects and Worker approvals',async()=>{
  const {permissions}=fixture()
  let executions=0
  const perform=async()=>{executions++;return receipt}
  const call=(target:string,who=actor,expected?:string)=>permissions.run(who,'router_knowledge',{action:'delete',target},{target},perform,expected)
  await call('done',{...actor,mode:'full'})
  await call('worker',{...actor,ticketId:'worker-task'})
  await call('planned')
  const old=permissions.forChat('chat').find(a=>a.facts.target==='planned')!
  permissions.decide(old.id,true,()=>{})
  permissions.supersedeRouterProposals('chat','turn','changed')
  expect((await call('planned',actor,old.id)).permission).toBe('cancelled')
  expect((await call('planned')).permission).toBe('pending')
  const next=permissions.forChat('chat').find(a=>a.facts.target==='planned'&&a.phase==='pending')!
  expect(next.id).not.toBe(old.id)
  expect(permissions.forChat('chat').find(a=>a.facts.target==='worker')?.phase).toBe('pending')
  expect(await call('done',{...actor,mode:'full'})).toEqual(receipt)
  expect(executions).toBe(1)
  permissions.decide(next.id,true,()=>{})
  expect(await call('planned',actor,next.id)).toEqual(receipt)
  expect(executions).toBe(2)
})

it('claims an approved operation once across concurrent retries, including reordered arguments', async () => {
  const { permissions } = fixture()
  let count = 0,
    wakes = 0
  const args = { action: 'update', id: 'item', requestId: 'request-1' }
  let done!: () => void
  const wait = new Promise<void>((resolve) => {
    done = resolve
  })
  const write = async () => {
    count++
    await wait
    return receipt
  }
  const perform = (value: Record<string, unknown>) =>
    permissions.run(actor, 'change', value, actionFacts('change', value), write)
  await perform(args)
  const [saved] = permissions.forChat('chat')
  permissions.decide(saved!.id, true, () => wakes++)
  permissions.decide(saved!.id, true, () => wakes++)
  const initial = perform(args),
    retry = perform({ id: 'item', requestId: 'request-2', action: 'update' })
  expect(count).toBe(1)
  done()
  await Promise.all([initial, retry])
  expect(await perform(args)).toEqual(receipt)
  expect(wakes).toBe(1)
  expect(permissions.forChat('chat')).toHaveLength(1)
})

it('retains an uncertain effect after interruption and never replays it on approval or retry', async () => {
  const { permissions, store } = fixture()
  const full = { ...actor, mode: 'full' as const }
  let count = 0
  const started = () => {
    count++
    return new Promise<typeof receipt>(() => {})
  }
  void permissions.run(full, 'publish', { target: 'report' }, { target: 'report' }, started)
  const recovered = new ChatPermissions(store),
    saved = recovered.forChat('chat')[0]!
  expect(permissionCard(saved).executionState).toBe('uncertain')
  recovered.decide(saved.id, true, () => {
    throw Error('unexpected resume')
  })
  const outcome = await recovered.run(
    full,
    'publish',
    { target: 'report' },
    { target: 'report' },
    started,
    saved.id
  )
  expect(outcome.permission).toBe('uncertain')
  expect(count).toBe(1)
})

it('invalidates consent when a bound destination revision changes', async () => {
  const { permissions } = fixture()
  let writes = 0
  const call = (version: string, id?: string) =>
    permissions.run(
      actor,
      'publish',
      { target: 'draft' },
      { target: 'draft', version },
      async () => {
        writes++
        return receipt
      },
      id
    )
  await call('A')
  const first = permissions.forChat('chat')[0]!
  permissions.decide(first.id, true, () => {})
  expect((await call('B', first.id)).permission).toBe('cancelled')
  await call('B')
  expect(permissions.forChat('chat').map((a) => a.phase)).toEqual(['cancelled', 'pending'])
  expect(writes).toBe(0)
})

it('keeps file and command labels useful without persisting queries, shell arguments or tool output', () => {
  expect(toolTrace('direct_read', {path:'src/readme.md'})).toEqual({kind:'read',label:'readme.md'})
  expect(toolTrace('direct_edit', {path:'src/input.ts',newText:'secret contents'})).toEqual({kind:'resource',label:'input.ts'})
  expect(toolTrace('direct_search', {directory:'src/views',query:'private query'})).toEqual({kind:'search',label:'views'})
  expect(toolTrace('resource_read', { resource: 'files/src/test.ts' })).toEqual({
    kind: 'read',
    label: 'test.ts',
  })
  expect(toolTrace('workspace_shell', { command: "sed -n '4,6p' src/file.ts" })).toEqual({
    kind: 'read',
    label: 'file.ts',
  })
  expect(toolTrace('workspace_shell', { command: 'git status --short' })).toEqual({
    kind: 'command',
    label: 'git status --short',
  })
  expect(toolTrace('workspace_shell', {command: 'rg -n "private value" src/store.ts'})).toEqual({
    kind: 'search',
    label: 'store.ts',
  })
  expect(toolTrace('workspace_shell', {command: 'npm run build'})).toEqual({kind: 'command', label: 'npm run build'})
  for (const [name, args] of [
    ['workspace_shell', { command: 'rg private-value' }],
    ['workspace_shell', { command: 'node -e private-value' }],
    ['router_read', { resource: 'model-tool-receipt/private-value' }],
  ] as const)
    expect(JSON.stringify(toolTrace(name, args))).not.toContain('private-value')
})

it('retains only explicit public site names for single and batched web calls',()=>{
  const urls=['https://docs.docker.com/private?q=secret','https://github.com/example','https://docs.docker.com/other',
    'https://user:password@example.com','http://127.0.0.1','https://app.internal/ignored']
  expect(toolTrace('connector_tool_call',{connection:'browser',tool:'webfetch_batch',arguments:{urls}}))
    .toEqual({kind:'website',sites:['docs.docker.com','github.com']})
  expect(toolTrace('web_search',{queries:['site:docs.gitlab.com plan','private phrase']})).toEqual({kind:'website',sites:['docs.gitlab.com']})
  expect(toolTrace('browser_control',{action:'fill',text:urls[0]})).toBeUndefined()
  expect(toolTrace('web_search',{query:'ordinary private query'})).toEqual({kind:'website'})
  expect(toolTrace('web.run',{search_query:[{q:'one',domains:['github.com']},{q:'site:docs.gitlab.com two'}]}))
    .toEqual({kind:'website',sites:['github.com','docs.gitlab.com']})
  expect(resultSites([{type:'inputText',text:JSON.stringify({results:urls.map(url=>({url,body:'secret'}))})}]))
    .toEqual(['docs.docker.com','github.com'])
})
it('summarizes direct tool pages without recording their contents', () => {
  const page = (value: unknown) => [{type:'inputText',text:JSON.stringify(value)}]
  expect(toolReceipt('direct_list',page({files:['private.txt','other.txt']}))).toEqual({kind:'files',count:2})
  expect(toolReceipt('direct_search',page({matches:[{text:'secret'}]}))).toEqual({kind:'matches',count:1})
  expect(toolReceipt('direct_read',page({text:'测试'}))).toEqual({kind:'bytes',count:6})
  expect(toolReceipt('direct_read',[{type:'inputText',text:'Private error'}])).toBeUndefined()
  expect(toolReceipt('external_tool',page({files:['private.txt']}))).toBeUndefined()
})

it('shows the classified clone result and keeps legacy approvals readable', async()=>{
  const {permissions}=fixture()
  const worker={...actor,ticketId:'ticket',mode:'full' as const}
  const failed={status:'git_tls_interrupted',attempts:6,message:'private diagnostic'}
  await permissions.run(worker,'github_git',{action:'clone'},{},async()=>({
    success:false,contentItems:[{type:'inputText',text:JSON.stringify(failed)}],
  }))
  const action=permissions.forChat(actor.conversationId)[0]!
  expect(permissionCard(action)).toMatchObject({executionState:'failed',clone:{status:'git_tls_interrupted',attempts:6}})
  expect(JSON.stringify(permissionCard(action))).not.toContain('private diagnostic')
  expect(permissionCard({...action,receipt:undefined}).clone).toBeUndefined()
})

it('reads the exit status of historical shell approvals and follows their background job', async () => {
  const { store, permissions } = fixture()
  const worker = { ...actor, ticketId: 'ticket', mode: 'full' as const }
  const original = { id: 'job-1', ticketId: 'ticket', state: 'failed', exitCode: 2 }
  await permissions.run(worker, 'workspace_shell', { command: 'check' }, {}, async () => ({
    success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(original) }],
  }))
  const action = permissions.forChat('chat')[0]!
  expect(permissionCard({ ...action, jobId: undefined }, store).executionState).toBe('failed')
  store.put('work', 'job-1', { ...original, ticketId: 'other', state: 'completed', exitCode: 0 })
  expect(permissionCard(action, store).executionState).toBe('failed')
  store.put('work', 'job-1', { ...original, state: 'running', exitCode: null })
  expect(permissionCard(action, store).executionState).toBe('executing')
  store.put('work', 'job-1', { ...original, state: 'cancelled' })
  expect(permissionCard(action, store).executionState).toBe('cancelled')
  store.put('work', 'job-1', { ...original, state: 'completed', exitCode: 0 })
  expect(permissionCard(action, store).executionState).toBe('complete')
})

it('keeps the first authored notice without changing the approval identity on retry', async () => {
  const { permissions } = fixture()
  const args = {command:'check'}
  for (const notice of ['This check needs approval.', 'Please approve the same check.'])
    await permissions.run(actor, 'workspace_shell', args, {}, async () => receipt, undefined, notice)
  const actions = permissions.forChat('chat')
  expect(actions).toHaveLength(1)
  expect(permissionCard(actions[0]!).notice).toBe('This check needs approval.')
})
