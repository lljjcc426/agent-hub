import {afterEach,it,expect} from 'vitest'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Store} from '../src/store.ts'
import {ApiUsage,retentionDay,interfacePath} from '../src/api-usage.ts'
const roots:string[]=[],stores:Store[]=[]
afterEach(()=>{for(const s of stores.splice(0))s.close();for(const r of roots.splice(0))rmSync(r,{recursive:true,force:true})})
it.each([
 ['2026-04-30T16:00:00Z','2026-03-01'],
 ['2026-04-30T15:59:59Z','2026-02-28'],
 ['2024-04-30T00:00:00Z','2024-02-29'],
 ['2026-01-31T00:00:00Z','2025-11-30'],
])('uses two calendar months at Beijing month boundaries %s',(date,expected)=>expect(retentionDay(Date.parse(date))).toBe(expected))
it('persists separate interface and source totals and prunes only expired telemetry',()=>{
 const root=mkdtempSync(join(tmpdir(),'api-usage-'));roots.push(root);const store=new Store(join(root,'state.sqlite'));stores.push(store)
 let now=Date.parse('2026-09-16T01:00:00Z');let usage=new ApiUsage(store,()=>now)
 const sample={method:'GET',path:'im/v1/messages/om_private?token=secret',measurement:'cli-operation' as const,ok:true,durationMs:40}
 usage.record('f',sample);usage.record('f',{...sample,ok:false,durationMs:60});usage.record('second',sample)
 store.put('api-usage','expired',{day:'2026-09-15'});store.put('trigger','keep',{text:'original'})
 now=Date.parse('2026-11-16T01:00:00Z');usage=new ApiUsage(store,()=>now)
 const result=usage.snapshot();expect(result.interfaces).toHaveLength(2)
 expect(result.interfaces.find(r=>r.source==='f')).toMatchObject({count:2,successes:1,failures:1,averageMs:50,maxMs:60})
 expect(JSON.stringify(result)).not.toMatch(/om_private|token=|secret/);expect(store.get('api-usage','expired')).toBeUndefined();expect(store.get('trigger','keep')).toEqual({text:'original'})
 now=Date.parse('2026-11-17T01:00:00Z');expect(usage.snapshot().interfaces).toEqual([])
})
it('normalizes resource IDs before storing statistics',()=>{
 expect(interfacePath('im/v1/messages/om_x/resources/img_secret?type=image')).toBe('/open-apis/im/v1/messages/:message_id/resources/:file_key')
 expect(interfacePath('unknown/secret?secret=yes')).toBe('other')
})
it('keeps the authenticated statistics API without an HTML report',async()=>{
 const {Runtime}=await import('../src/runtime.ts'),{configSchema}=await import('../src/config.ts'),{serve}=await import('../src/server.ts'),{readFileSync}=await import('node:fs')
 const root=mkdtempSync(join(tmpdir(),'api-usage-http-'));roots.push(root)
 const config=configSchema.parse({stateDir:root,port:0,sources:[{id:'local',kind:'local',allowedActors:['operator'],cwd:root}]})
 const runtime=new Runtime(config,{model:{async run(){throw Error('No model use in API statistics test')}}}),host=await serve(runtime)
 try{
  const headers={authorization:'Bearer '+readFileSync(host.tokenPath,'utf8').trim()}
  runtime.apiUsage.record('f',{method:'GET',path:'im/v1/messages',measurement:'cli-operation',ok:true,durationMs:2})
  expect((await fetch(host.url+'/api-usage/view',{headers})).status).toBe(404)
  const url=host.url+'/api-usage'
  expect((await fetch(url)).status).toBe(401)
  expect((await fetch(url,{headers:{authorization:'Bearer invalid-token'}})).status).toBe(401)
  const response=await fetch(url,{headers});expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('application/json')
  expect((await response.json() as any).interfaces[0]).toMatchObject({source:'f',count:1})
  expect(runtime.store.tickets.list()).toHaveLength(0)
 }finally{host.server.closeAllConnections();await new Promise<void>(r=>host.server.close(()=>r()));await host.closeRuntime()}
})
