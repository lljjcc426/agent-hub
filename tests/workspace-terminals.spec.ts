import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { configSchema } from '../src/config.ts'
import { WorkspaceTerminals } from '../src/workspace-terminals.ts'

const realPty = it.skipIf(process.platform !== 'darwin' && process.env.ROPPO_TEST_BUBBLEWRAP !== '1')
realPty('reconnects to a real PTY and scopes input, rendered output and process lifetime to its chat', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'roppo-pty-test-')))
  const cwd = join(root, 'project')
  mkdirSync(cwd)
  const config = configSchema.parse({ stateDir: join(root, 'state'), sources: [{id:'local',kind:'local',cwd,allowedActors:['operator']}], work: {
    sandboxDriver: process.platform === 'darwin' ? 'seatbelt' : 'bubblewrap', network: false } })
  const scope = { conversation: randomUUID(), owner: 'operator', source: 'local', cwd, sandbox: 'workspace-write' } as const
  const host = new WorkspaceTerminals(config, s => s, true)
  const sleep = (ms: number) => new Promise(r => setTimeout(r,ms))
  async function screen(id: string, expected: string) {
    let text = ''
    for (let i=0; i<50; i++) {
      const result = await host.agent(scope,{action:'read',sessionId:id})
      if ('text' in result && typeof result.text === 'string') text = result.text
      if (text.includes(expected)) break
      await sleep(40)
    }
    expect(text).toContain(expected)
    return text
  }
  try {
    const request = randomUUID(), user = host.open(scope,'user',request)
    expect(host.open(scope,'user',request).id).toBe(user.id)
    host.resize(scope,user.id,93,31)
    // Seeing COUNT must mean the preceding file write has finished.
    const op = randomUUID(), command = "tty; stty size; echo ok >> counted; printf '\\033[32mCOUNT=%d\\033[0m\\n' $((12*7))\r"
    host.write(scope,user.id,command,op); host.write(scope,user.id,command,op)
    const rendered = await screen(user.id,'COUNT=84')
    expect(rendered).toMatch(/\/dev\/(?:ttys|pts\/)/); expect(rendered).toContain('31 93')
    expect(rendered.match(/stty size/g)).toHaveLength(1)
    expect(rendered).not.toContain('\x1b'); expect(readFileSync(join(cwd,'counted'),'utf8')).toBe('ok\n')
    host.write(scope,user.id,"printf '\\344\\270\\255\\346\\226\\207\\n' | less -FRX\r",randomUUID())
    await screen(user.id,'中文')
    const replay = await host.output(scope,user.id,undefined,new AbortController().signal)
    expect(replay.reset).toBe(true); expect(replay.data).toContain('COUNT=84')
    await expect(host.agent({...scope,conversation:randomUUID()},{action:'read',sessionId:user.id})).rejects.toThrow('no longer available')
    await expect(host.agent(scope,{action:'run',sessionId:user.id,command:'false'})).rejects.toThrow('your own')
    const agent = await host.agent(scope,{action:'open',label:'tests'})
    if (!('id' in agent)) throw Error('missing terminal')
    expect(host.list(scope).selectedId).toBe(user.id)
    await host.agent(scope,{action:'run',sessionId:agent.id,command:'cat counted; sleep 30'})
    await screen(agent.id,'ok')
    await host.agent(scope,{action:'interrupt',sessionId:agent.id})
    await host.agent(scope,{action:'run',sessionId:agent.id,command:'echo DONE=$((2+3))'})
    await screen(agent.id,'DONE=5')
    host.select(scope,agent.id)
    expect(await host.agent(scope,{action:'read'})).toMatchObject({id:agent.id})
    await expect(host.agent(scope,{action:'close',sessionId:agent.id},undefined,'worker:other')).rejects.toThrow()
    await host.agent(scope,{action:'run',sessionId:agent.id,command:'sleep 45 & echo $! > child.pid'})
    await expect.poll(()=>{try{return Number(readFileSync(join(cwd,'child.pid'),'utf8'))}catch{return 0}}).toBeGreaterThan(1)
    const child=Number(readFileSync(join(cwd,'child.pid'),'utf8'))
    host.closeConversation(scope.conversation,scope.owner)
    expect(host.list(scope).sessions).toEqual([])
    await expect.poll(()=>{try{process.kill(child,0);return true}catch{return false}}).toBe(false)
  } finally { host.close(); rmSync(root,{recursive:true,force:true}) }
})
