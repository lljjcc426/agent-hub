import {execFileSync} from 'node:child_process'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, expect, it, vi} from 'vitest'
import {configSchema, loadConfig} from '../src/config.ts'
import {clientConfig, installClient} from '../src/clients.ts'
import {personalDirectory} from '../src/product-paths.ts'
import {branchKey, canPublishBranch, isDeliveryBranch, managedBranch, matchesTaskBranch} from '../src/delivery-branch.ts'
import {managedWorkspacePath, prepareWorkspace} from '../src/workspace.ts'
import {Store} from '../src/store.ts'
import {Settings} from '../src/settings.ts'
import {prepareGitHome} from '../src/git-identity.ts'

const roots:string[] = []
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'roppo-naming-'))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, {recursive:true,force:true})
})

it('uses the existing personal installation even when the terminal has its own directory', () => {
  const home=fixture(), current=join(home,'.roppo'), previous=join(home,'.agent-hub')
  expect(personalDirectory(home)).toBe(current)
  mkdirSync(join(current,'terminal'), {recursive:true})
  mkdirSync(previous)
  writeFileSync(join(previous,'config.json'),'{}')
  expect(personalDirectory(home)).toBe(previous)
  writeFileSync(join(current,'config.json'),'{}')
  expect(personalDirectory(home)).toBe(current)
})

it('keeps configuration and MCP credentials in the same installation and respects explicit paths', () => {
  const root=fixture(), file=join(root,'config.json')
  const sources=[{id:'local',kind:'local',allowedActors:['operator'],cwd:root}]
  writeFileSync(file,JSON.stringify({sources}))
  function check(directory:string) {
    expect(loadConfig(file).stateDir).toBe(join(root,directory))
    const client=clientConfig({client:'cursor',root})
    expect(client.name).toBe('roppo')
    expect(client.server.args.at(-1)).toBe(join(root,directory,'access-token'))
  }
  check('.roppo')
  mkdirSync(join(root,'.superagent'))
  check('.superagent')
  mkdirSync(join(root,'.roppo'))
  check('.roppo')
  writeFileSync(file,JSON.stringify({sources,stateDir:'custom'}))
  expect(loadConfig(file).stateDir).toBe(join(root,'custom'))
})

it.each([
  ['config.json','.roppo','.superagent'],
  ['config.backends.json','.roppo-api','.agenthub-api']
])('reopens the original database when updating examples/%s in place', (name,current,previous) => {
  const root=fixture(), file=join(root,'examples',name)
  mkdirSync(join(root,'examples'))
  writeFileSync(file,readFileSync(new URL('../examples/'+name,import.meta.url)))
  expect(loadConfig(file).stateDir).toBe(join(root,current))
  const database=join(root,previous,'state.sqlite')
  const old=new Store(database)
  try {old.put('marker','upgrade',{retained:true})} finally {old.db.close()}
  mkdirSync(join(root,current,'terminal'),{recursive:true})
  const selected=loadConfig(file).stateDir
  expect(selected).toBe(join(root,previous))
  const reopened=new Store(join(selected,'state.sqlite'))
  try {expect(reopened.get('marker','upgrade')).toEqual({retained:true})} finally {reopened.db.close()}
  writeFileSync(join(root,current,'state.sqlite'),'another installation')
  expect(()=>loadConfig(file)).toThrow(/both.*stateDir/)
  const config=JSON.parse(readFileSync(file,'utf8'))
  writeFileSync(file,JSON.stringify({...config,stateDir:'../'+current}))
  expect(loadConfig(file).stateDir).toBe(join(root,current))
})

it('uses the same database for implicit host and client paths even after terminal setup',()=>{
  const root=fixture(), file=join(root,'config.json')
  writeFileSync(file,JSON.stringify({sources:[{id:'local',kind:'local',allowedActors:['operator'],cwd:root}]}))
  mkdirSync(join(root,'.roppo','terminal'),{recursive:true})
  const old=join(root,'.superagent')
  mkdirSync(old)
  writeFileSync(join(old,'state.sqlite'),'database')
  expect(loadConfig(file).stateDir).toBe(old)
  expect(clientConfig({client:'cursor',root}).server.args.at(-1)).toBe(join(old,'access-token'))
  writeFileSync(join(root,'.roppo','state.sqlite'),'other')
  expect(()=>loadConfig(file)).toThrow(/both.*stateDir/)
  expect(()=>clientConfig({client:'cursor',root})).toThrow(/both.*token file/)
})

it.each([
  {commitName:'Super-agent',commitEmail:'superagent@localhost.invalid'},
  {commitName:'Roppo',commitEmail:'roppo@localhost.invalid'}
])('drops only the complete $commitName placeholder on startup and supports restoring Git defaults', defaults => {
  const root=fixture(), store=new Store(join(root,'state.db'))
  const config=configSchema.parse({stateDir:root,sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}]})
  const original={...config.delivery,branchPrefix:'my-team/'}
  try {
    store.put('settings','current',{revision:4,config:{...config,delivery:{...original,...defaults}}})
    const settings=new Settings(store,config)
    expect(settings.current().config.delivery).toEqual(original)
    const custom={...original,...defaults,commitEmail:'author@example.org'}
    expect(settings.save(4,{delivery:custom}).config.delivery).toEqual(custom)
    expect(settings.save(5,{delivery:original}).config.delivery).toEqual(original)
    expect(new Settings(store,config).current().config.delivery).toEqual(original)
  } finally {store.close()}
})

it('keeps Git defaults separate from the application checkout, and carries only identity fields into a temporary HOME',()=>{
  const root=fixture(), file=join(root,'global-config'), home=fixture(), custom=fixture()
  vi.stubEnv('GIT_CONFIG_GLOBAL',file)
  try {
    prepareGitHome(root,{})
    expect(existsSync(join(root,'.gitconfig'))).toBe(false)
    const raw='[user]\nname = Global Owner\nemail = owner@example.test\n[credential]\nhelper = private-helper\n'
    writeFileSync(file,raw)
    prepareGitHome(home,{})
    prepareGitHome(custom,{commitEmail:'override@example.test'})
    const read=(dir:string)=>execFileSync('git',['config','--file',join(dir,'.gitconfig'),'--list'],{encoding:'utf8'}).trim()
    expect(read(home)).toBe('user.name=Global Owner\nuser.email=owner@example.test')
    expect(read(custom)).toBe('user.name=Global Owner\nuser.email=override@example.test')
    expect(readFileSync(file,'utf8')).toBe(raw)
  } finally {vi.unstubAllEnvs()}
})

it('does not add a duplicate MCP server for a client with an earlier installation', () => {
  const root=fixture(), file=join(root,'mcp.json'), options={client:'cursor' as const,root,file}
  writeFileSync(file,JSON.stringify({mcpServers:{'agent-hub':clientConfig(options).definition}}))
  expect(installClient(options).changed).toBe(false)
  expect(()=>installClient({...options,tokenFile:join(root,'different')})).toThrow('earlier Roppo')
})

it('does not run a user preparation command twice when opening a pre-upgrade workspace', async() => {
  const root=fixture(), config=configSchema.parse({stateDir:root,sources:[{id:'local',kind:'local',allowedActors:['operator'],cwd:root,
    sandbox:'workspace-write', workspace:{mode:'directory',prepare:{command:'never-run-this-command',args:[]}}}]})
  const cwd=managedWorkspacePath(root,'task')
  mkdirSync(cwd,{recursive:true})
  writeFileSync(join(cwd,'.superagent-prepared'),'prepared\n')
  expect(await prepareWorkspace(config,config.sources[0]!,'task')).toBe(cwd)
})

it('creates real worktrees under the active prefix and keeps old and pinned branches scoped to their task', async() => {
  const root=fixture(), stateDir=join(root,'state'), cwd=join(root,'repo')
  mkdirSync(cwd)
  const git=(repo:string,...args:string[])=>execFileSync('git',args,{cwd:repo,encoding:'utf8',stdio:'pipe'}).trim()
  git(cwd,'init','-b','main')
  git(cwd,'-c','user.name=Test','-c','user.email=test@localhost.invalid','-c','commit.gpgsign=false','commit','--allow-empty','-m','Test')
  const config=configSchema.parse({stateDir,sources:[{id:'repo',kind:'github',repository:'org/repo',cwd,sandbox:'workspace-write'}]})
  const store=new Store(join(root,'state.db'))
  try {
    const branch=managedBranch('a')
    expect(branch).toMatch(/^roppo\/[a-f0-9]{20}$/)
    expect(config.delivery).not.toHaveProperty('commitName')
    expect(config.delivery).not.toHaveProperty('commitEmail')
    expect(git(await prepareWorkspace(config,config.sources[0]!,'a'),'branch','--show-current')).toBe(branch)
    config.delivery.branchPrefix='feature_2/'
    const next=managedBranch('b',config.delivery.branchPrefix)
    expect(git(await prepareWorkspace(config,config.sources[0]!,'b'),'branch','--show-current')).toBe(next)
    expect(isDeliveryBranch(next)).toBe(true)
    expect(git(cwd,'branch','--show-current')).toBe('main')
    const old=managedBranch('a','superagent/')
    expect(canPublishBranch(store,'a',old,config.delivery)).toBe(true)
    expect(matchesTaskBranch(store,'b',old)).toBe(false)
    expect(canPublishBranch(store,'b',branch,config.delivery)).toBe(false)
    expect(canPublishBranch(store,'b',next,config.delivery)).toBe(false)
    store.put(branchKey,'b',next)
    config.delivery.branchPrefix='different/'
    expect(matchesTaskBranch(store,'b',next)).toBe(true)
    expect(canPublishBranch(store,'b',next,config.delivery)).toBe(true)
    expect(matchesTaskBranch(store,'b',managedBranch('b','superagent/'))).toBe(false)
    expect(matchesTaskBranch(store,'b',managedBranch('b'))).toBe(false)
    for(const ref of ['main','--force','feature_2/topic','../'+next,branch+'/suffix'])expect(isDeliveryBranch(ref)).toBe(false)
  } finally { store.close() }
})
