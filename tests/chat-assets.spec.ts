import {expect,it} from 'vitest'
import {mkdtempSync,rmSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Runtime} from '../src/runtime.ts'
import {configSchema} from '../src/config.ts'
import {serve} from '../src/server.ts'

it('serves only workspace assets and returns 404 for retired pages without following or emitting redirects',async()=>{
 const root=mkdtempSync(join(tmpdir(),'chat-brand-assets-'))
 const runtime=new Runtime(configSchema.parse({stateDir:root,port:0,sources:[{id:'local',kind:'local',allowedActors:['operator'],cwd:root}]}),{model:{async run(){throw Error('No model invocation in asset checks')}}})
 const host=await serve(runtime)
 try{
  for(const method of ['GET','HEAD'])for(const path of [
   '/configure','/configure/','/configure?preview=1','/account','/usage','/router-management','/router-proactive',
   '/memory-workbench','/webhook-workbench?skill=saved%20skill&version=3&scope=team&entry=room',
   '/api-usage/view','/chat?view=classic','/?view=classic','/chat?view=new&view=classic','/chat-assets/index.js',
  ]){
   const response=await fetch(host.url+path,{method,redirect:'manual'})
   expect(response.status,method+' '+path).toBe(404)
   expect(response.headers.get('location')).toBeNull()
   if(method==='HEAD')expect(await response.text()).toBe('')
   else expect(await response.json()).toEqual({code:'not_found'})
  }
  const files=readdirSync(new URL('../dist/workspace-ui/assets/',import.meta.url))
  for(const [extension,type] of [['js','text/javascript'],['css','text/css'],['woff2','font/woff2']]){
   const name=files.find(name=>name.endsWith('.'+extension));expect(name).toBeDefined()
   const response=await fetch(host.url+'/workspace-ui/assets/'+name)
   expect(response.status).toBe(200);expect(response.headers.get('content-type')).toBe(type)
   expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0)
   const head=await fetch(host.url+'/workspace-ui/assets/'+name,{method:'HEAD'})
   expect(head.headers.get('content-type')).toBe(type);expect(await head.text()).toBe('')
  }
 }finally{host.server.closeAllConnections();await new Promise<void>(r=>host.server.close(()=>r()));await host.closeRuntime();rmSync(root,{recursive:true,force:true})}
})
