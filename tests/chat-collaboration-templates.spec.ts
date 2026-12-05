import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { collaborationTemplateSchema } from '#roppo-harness'
import { listCollaborationTemplates } from '../src/chat-collaboration.ts'
import { configSchema } from '../src/config.ts'
import { reasoningEfforts } from '../src/reasoning-effort.ts'
import { Runtime } from '../src/runtime.ts'
import { serve } from '../src/server.ts'

it('keeps explicit library saves separate from account and chat snapshots; validates all writes at the HTTP boundary', async () => {
  const root = mkdtempSync(join(tmpdir(),'roppo-template-http-'))
  const h = new Runtime(configSchema.parse({port:0,stateDir:join(root,'state'), execution:{router:{mode:'host'},workers:[]},
    sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}]}))
  const server = await serve(h)
  try {
    const url = server.url+'/api/chat/'
    const headers = { authorization:'Bearer '+readFileSync(server.tokenPath,'utf8').trim(), 'content-type':'application/json', origin:server.url }
    const path = 'conversations/'+h.chat.create('local-operator',undefined,'direct').id+'/collaboration-template'
    const request = (target:string, method:string, data?:unknown, origin=server.url) =>
      fetch(url+target,{method,headers:{...headers,origin},body:data===undefined?undefined:JSON.stringify(data)})
    const original = listCollaborationTemplates(h.store,'local-operator')[0]!
    const edited = {...original,name:'Only this account',mainInstructions:'Private to this version'}
    expect((await request(path,'PUT',{template:original},'https://other.test')).status).toBe(403)
    expect((await (await request(path,'GET')).json()).template).toBe(null)
    for(const invalid of [{...original,roles:[original.roles[0],original.roles[0]]},
      {...original,todoMaintainer:'missing'},{...original,allowShell:true}]) {
      expect((await request(path,'PUT',{template:invalid})).status).toBe(400)
    }
    const other=h.chat.create('another-owner',undefined,'direct')
    const before=h.store.revisions.chat(other.id)
    expect((await request(path,'PUT',{template:original})).status).toBe(200)
    expect(h.store.revisions.chat(other.id)).toBe(before)
    expect((await request('collaboration-templates','POST',{template:edited})).status).toBe(200)
    expect((await (await request('collaboration-templates','GET')).json()).templates[0]).toEqual(edited)
    expect((await (await request(path,'GET')).json()).template).toEqual(original)
    expect(listCollaborationTemplates(h.store,'another-owner')[0]).toEqual(original)
    expect(h.store.revisions.chat(other.id)).toBe(before)
    expect((await request('conversations/'+other.id+'/collaboration-template','GET')).status).toBe(404)
    const team=h.chat.create('local-operator')
    expect((await request('conversations/'+team.id+'/collaboration-template','PUT',{template:original})).status).toBe(400)
    expect((await request(path,'DELETE')).status).toBe(200)
    expect(h.store.list('chat-run')).toHaveLength(0)
    const {todoMaintainer:unused,...optional}=original
    for(const effort of reasoningEfforts) expect(collaborationTemplateSchema.parse({...optional,roles:[{...original.roles[0],effort}]}).todoMaintainer).toBe('main')
  } finally { await server.shutdown(); rmSync(root,{recursive:true,force:true}) }
})
