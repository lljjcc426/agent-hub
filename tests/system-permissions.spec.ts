import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { SystemPermissionRequests } from '../src/system-permissions.ts'
import { MacPermissions, desktopRequirements, protectedLocation } from '../src/macos-permissions.ts'
import type { DesktopRuntime } from '../src/desktop-runtime.ts'

const noop=()=>{}
const context=(agentId='a',controller=new AbortController())=>({
  agentId,conversationId:'chat',runId:'run',signal:controller.signal,check:noop,
})
afterEach(()=>{ vi.useRealTimers() })

it('opens one guide for a team, rechecks each caller independently and automatically resumes',async()=>{
  vi.useFakeTimers()
  const guide=vi.fn(async()=>{})
  const requests=new SystemPermissionRequests(noop,guide,5000,100)
  const first=requests.wait(context(),'documents',async()=>true)
  let allowed=false
  const second=requests.wait(context('b'),'documents',async()=>allowed)
  const [card]=requests.cards('chat')
  expect(card).toMatchObject({kind:'documents',count:2,opened:false})
  expect(requests.cards('other')).toEqual([])
  const open=()=>requests.respond('chat',card!.id,'open',noop)
  await expect(requests.respond('other',card!.id,'open',noop)).resolves.toEqual({state:'expired'})
  await expect(requests.respond('chat',card!.id,'open',()=>{throw Error('revoked')})).rejects.toThrow('revoked')
  expect(guide).not.toHaveBeenCalled()
  await Promise.all([open(),open()])
  expect(guide).toHaveBeenCalledTimes(1)
  await first
  expect(requests.cards('chat')).toMatchObject([{opened:true,count:1}])
  expect(requests.waiting('run','b')).toBe(true)
  allowed=true
  await vi.advanceTimersByTimeAsync(100)
  await second
  expect(requests.cards('chat')).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
})

it('cancels individual callers, declines once per turn and expires stale cards',async()=>{
  const requests=new SystemPermissionRequests(noop,async()=>{})
  const controller=new AbortController()
  const wait=()=>requests.wait(context('b'),'downloads',async()=>true)
  const aborted=requests.wait(context('a',controller),'downloads',async()=>true)
  const other=wait()
  const id=requests.cards('chat')[0]!.id
  controller.abort()
  await expect(aborted).rejects.toThrow()
  expect(requests.cards('chat')[0]?.count).toBe(1)
  await requests.respond('chat',id,'deny',noop)
  await expect(other).rejects.toThrow(/declined/)
  await expect(wait()).rejects.toThrow(/declined/)
  await expect(requests.respond('chat',id,'open',noop)).resolves.toEqual({state:'expired'})
  const next=requests.wait({...context(),runId:'next'},'downloads',async()=>false)
  requests.close('next')
  await expect(next).rejects.toThrow(/ended/)
})

it('times out a group without restarting the prompt or reviving a late probe',async()=>{
  vi.useFakeTimers()
  const requests=new SystemPermissionRequests(noop,async()=>{},500)
  let finish!:(granted:boolean)=>void
  const probe=new Promise<boolean>(resolve=>{finish=resolve})
  const wait=()=>requests.wait(context(),'accessibility',()=>probe)
  const expired=expect(wait()).rejects.toThrow(/timed out/)
  const click=requests.respond('chat',requests.cards('chat')[0]!.id,'open',noop)
  await vi.advanceTimersByTimeAsync(501)
  await expired
  finish(true)
  await click
  expect(requests.cards('chat')).toEqual([])
  await expect(wait()).rejects.toThrow(/declined/)
  expect(vi.getTimerCount()).toBe(0)
})

it('revalidates the agent grant after an asynchronous check',async()=>{
  const requests=new SystemPermissionRequests(noop,async()=>{})
  let revoked=false
  const wait=requests.wait({...context(),check:()=>{if(revoked)throw Error('scope revoked')}},
    'screenRecording',async()=>{revoked=true;return true})
  await requests.respond('chat',requests.cards('chat')[0]!.id,'check',noop)
  await expect(wait).rejects.toThrow('scope revoked')
})

it('uses only the permissions required by each desktop operation',()=>{
  expect(desktopRequirements('get_window_state',{include_screenshot:true})).toEqual(['accessibility','screenRecording'])
  expect(desktopRequirements('get_window_state')).toEqual(['accessibility'])
  expect(desktopRequirements('start_recording')).toEqual(['screenRecording'])
  expect(desktopRequirements('stop_recording')).toEqual([])
  expect(desktopRequirements('check_permissions')).toEqual([])
})

it('never assumes a driver install or a partial grant allows a desktop action',async()=>{
  const access=vi.fn().mockResolvedValue({state:'missing'})
  const prepare=vi.fn(async()=>{access.mockResolvedValue({state:'permission_required',accessibility:false,screenRecording:true})})
  const mac=new MacPermissions(()=>({access,prepare} as unknown as DesktopRuntime),noop,'darwin')
  const wait=mac.beforeDesktop(context(),'click')
  const card=()=>mac.requests.cards('chat')[0]
  await vi.waitFor(()=>expect(card()?.kind).toBe('desktopDriver'))
  expect(prepare).not.toHaveBeenCalled()
  await mac.requests.respond('chat',card()!.id,'open',noop)
  await vi.waitFor(()=>expect(card()?.kind).toBe('accessibility'))
  expect(prepare).toHaveBeenCalledOnce()
  await mac.requests.respond('chat',card()!.id,'deny',noop)
  await expect(wait).rejects.toThrow(/declined/)
})

it('recognizes only specific protected paths and reopens the actual file before a single retry',async()=>{
  const home=realpathSync(mkdtempSync(join(tmpdir(),'roppo-mac-')))
  try {
    const path=join(home,'Documents','report.txt')
    mkdirSync(join(home,'Documents'))
    writeFileSync(path,'ok')
    const denied={code:'EPERM',path}
    expect(protectedLocation({...denied,path:path+'x/../../../other'},home)).toBeUndefined()
    expect(protectedLocation({...denied,path:join(home,'Documents-backup')},home)).toBeUndefined()
    expect(protectedLocation({...denied,code:'ENOENT'},home)).toBeUndefined()
    const mac=new MacPermissions(()=>{throw Error('no desktop')},noop,'darwin',home)
    const read=vi.fn().mockRejectedValueOnce(denied).mockResolvedValue('ok')
    const result=mac.read(context(),join(home,'state'),home,read)
    await vi.waitFor(()=>expect(mac.requests.cards('chat')[0]?.kind).toBe('documents'))
    expect(read).toHaveBeenCalledOnce()
    await mac.requests.respond('chat',mac.requests.cards('chat')[0]!.id,'check',noop)
    await expect(result).resolves.toBe('ok')
    expect(read).toHaveBeenCalledTimes(2)
    await expect(mac.read(context(),home,home,async()=>{throw Error('EPERM: Documents')})).rejects.toThrow('EPERM')
    expect(mac.requests.cards('chat')).toEqual([])
  } finally {rmSync(home,{recursive:true,force:true})}
})
