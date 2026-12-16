import {afterEach,expect,it,vi} from 'vitest'
import {apiBackendDefinition} from '../src/backend-config.ts'
import {apiOptions} from '../src/agent-options.ts'
import {ApiModel,type ThreadStore} from '../src/backends/api.ts'
import {apiModelCatalog,catalogModelImages,catalogModelWindow,selectableModelIds} from '../src/backends/model-catalog.ts'
import {catalogReasoning} from '../src/model-capabilities.ts'
import {onboardingPlanSchema} from '../src/onboarding.ts'
import {localOpenCode} from '../src/backends/opencode.ts'
import {localOpenCodeChat} from '../src/backends/opencode-local.ts'

vi.mock('node:child_process',async importOriginal=>({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile:(_file:string,args:string[],_options:unknown,callback:Function)=>{
    const stdout=args.join(' ')==='service status'?'http://127.0.0.1:49111':'fixture-password'
    callback(null,{stdout})
  },
}))
afterEach(()=>vi.unstubAllGlobals())
const local={baseUrl:localOpenCode,kind:'openai-chat' as const,model:'test/org/deep'}
const store=():ThreadStore=>{
 const db=new Map<string,any>()
 return {get:(k,id)=>db.get(k+id),put:(k,id,v)=>{db.set(k+id,structuredClone(v))}}
}

it.each(['','/go'])('uses separate OpenCode %s discovery and inference routes',async tier=>{
 const baseUrl='https://opencode.ai/inference'+tier+'/openai/v1'
 const definition=apiBackendDefinition.parse({kind:'openai-chat',baseUrl,model:'available'})
 const requests:string[]=[]
 vi.stubGlobal('fetch',async (url:string,init:RequestInit)=>{
   requests.push(url)
   expect(new Headers(init.headers).get('authorization')).toBe('Bearer test-key')
   if(url.endsWith('/models'))return Response.json({data:[
     {id:'available',type:'chat',capabilities:{reasoning:{effort:['low','high']}},modalities:{input:['text','image/png']}},
     {id:'not-chat',type:'decision'},{id:'restricted-free',type:'chat'},
     {id:'local-only',type:'chat',cost:{text:{input:{price:0},output:{price:0}}}},
   ]})
   expect(JSON.parse(String(init.body))).toMatchObject({model:'available',reasoning_effort:'low'})
   return Response.json({choices:[{message:{content:'ok'}}]})
 })
 const rows=await apiModelCatalog(definition,'test-key')
 expect(selectableModelIds(rows)).toEqual(tier?['available','restricted-free','local-only']:['available'])
 expect(catalogReasoning(rows[0])?.efforts).toEqual(['low','high'])
 expect(catalogModelImages(rows,'available')).toBe(true)
 const client=new ApiModel('demo',apiOptions(definition,{effort:'low'}),store(),5000,()=> 'test-key')
 expect((await client.run({cwd:process.cwd(),directTurn:true,input:'hi',instructions:'Reply',schema:{}})).text).toBe('ok')
 expect(requests).toEqual(['https://opencode.ai/inference'+tier+'/v1/models',baseUrl+'/chat/completions'])
})

it('limits local discovery to chat and never returns credentials or advertises images',async()=>{
 vi.stubGlobal('fetch',async (url:string,init:RequestInit)=>{
   expect(url).toBe('http://127.0.0.1:49111/api/model')
   expect(init.redirect).toBe('error')
   expect(new Headers(init.headers).get('authorization')).toBe('Basic '+Buffer.from('opencode:fixture-password').toString('base64'))
   const demo={type:'chat',providerID:'test',id:'org/deep',settings:{apiKey:'private'},limit:{context:32000,output:2000},variants:[{id:'high',settings:{private:true}}]}
   return Response.json({data:[demo,{...demo,id:'hidden',enabled:false},{...demo,id:'image',type:'image'}]})
 })
 const rows=await apiModelCatalog(local)
 expect(selectableModelIds(rows)).toEqual([local.model])
 expect(JSON.stringify(rows)).not.toContain('private')
 expect(catalogModelImages(rows,local.model)).toBe(false)
 expect(catalogModelWindow(rows,local.model)).toEqual({context:32000,output:2000})
 expect(catalogReasoning(rows[0])?.efforts).toEqual(['high'])
 for(const invalid of [{kind:'anthropic'},{model:'unqualified'},{apiKeyEnv:'KEY'},{headers:{x:'private'}}])
   expect(apiBackendDefinition.safeParse({...local,...invalid}).success).toBe(false)
})

it('runs local tool calls through the Roppo harness, preserving the model variant and tool result',async()=>{
 const requests:string[]=[]
 vi.stubGlobal('fetch',async (url:string,init:RequestInit)=>{
   expect(url).toBe('http://127.0.0.1:49111/api/experimental/generate/text')
   const {model,prompt}=JSON.parse(String(init.body))
   expect(model).toEqual({providerID:'test',id:'org/deep',variant:'high'})
   requests.push(prompt)
   const key=prompt.match(/roppo_calls_[a-f0-9-]+/)[0]
   const text=requests.length===1?JSON.stringify({[key]:[{name:'lookup',arguments:{query:'example'}}]}):'verified'
   return Response.json({data:{text}})
 })
 const onTool=vi.fn(async()=>({success:true,contentItems:[{type:'inputText' as const,text:'retained data'}]}))
 const client=new ApiModel('demo',apiOptions(apiBackendDefinition.parse(local),{effort:'high'}),store(),5000)
 const result=await client.run({cwd:process.cwd(),directTurn:true,input:'hi',instructions:'Use lookup',schema:{},onTool,
   tools:[{type:'function',name:'lookup',description:'look up',inputSchema:{type:'object',properties:{query:{type:'string'}}}}]})
 expect(result.text).toBe('verified')
 expect(onTool).toHaveBeenCalledExactlyOnceWith('lookup',{query:'example'},expect.any(String))
 expect(requests).toHaveLength(2)
 expect(requests[1]).toContain('retained data')
})

it('does not execute ordinary JSON, unknown tools or requests cancelled before submission',async()=>{
 const body=JSON.stringify({model:local.model,messages:[],tools:[{function:{name:'lookup',parameters:{type:'object'}}}]})
 const raw='{"tool_calls":[{"name":"lookup","arguments":{}}]}'
 const request=vi.fn(async (_url:string,init:RequestInit)=>{
   const key=JSON.parse(String(init.body)).prompt.match(/roppo_calls_[a-f0-9-]+/)[0]
   return Response.json({data:{text:request.mock.calls.length===1?raw:JSON.stringify({[key]:[{name:'other',arguments:{}}]})}})
 })
 vi.stubGlobal('fetch',request)
 const send=(signal=AbortSignal.timeout(1000))=>localOpenCodeChat(body,signal,5000)
 expect(await send()).toMatchObject({choices:[{message:{content:raw}}]})
 await expect(send()).rejects.toThrow('invalid tool request')
 await expect(send(AbortSignal.abort())).rejects.toThrow()
 expect(request).toHaveBeenCalledTimes(2)
})

it('unwraps OpenCode upstream rate limits without leaking error bodies',async()=>{
 vi.stubGlobal('fetch',async()=>Response.json({status:429,retryAfterMs:75000,message:'secret'},{status:502}))
 const body=JSON.stringify({model:local.model,messages:[]})
 await expect(localOpenCodeChat(body,AbortSignal.timeout(1000),5000)).rejects.toMatchObject({status:429,retryAfterMs:75000,message:'HTTP 429 · rate_limit'})
})

it('requires the dedicated local connection flow and excludes keys and arbitrary endpoints',()=>{
 const accepts=(connection:unknown)=>onboardingPlanSchema.safeParse({revision:0,connection}).success
 const input={kind:'opencode-local',model:'provider/model'}
 expect(accepts(input)).toBe(true)
 expect(accepts({...input,apiKey:'test'})).toBe(false)
 expect(accepts({...input,baseUrl:'https://example.com'})).toBe(false)
 expect(accepts({kind:'api',model:input.model,protocol:'openai-chat',baseUrl:localOpenCode})).toBe(false)
})

it('retries one dropped OpenCode catalog GET within the original deadline, but not HTTP rejections',async()=>{
 const endpoint={kind:'openai-chat' as const,baseUrl:'https://opencode.ai/inference/openai/v1'}
 const request=vi.fn().mockRejectedValueOnce(new TypeError('fetch failed',{cause:{code:'ECONNRESET'}}))
   .mockResolvedValueOnce(Response.json({data:[{id:'text'}]})).mockResolvedValueOnce(new Response(null,{status:429}))
 vi.stubGlobal('fetch',request)
 expect(selectableModelIds(await apiModelCatalog(endpoint))).toEqual(['text'])
 expect(request.mock.calls[0]![1].signal).toBe(request.mock.calls[1]![1].signal)
 await expect(apiModelCatalog(endpoint)).rejects.toThrow('HTTP 429')
 expect(request).toHaveBeenCalledTimes(3)
})
