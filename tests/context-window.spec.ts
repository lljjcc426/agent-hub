import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,expect,it,vi} from 'vitest'
import {discoverDisplayWindow} from '../src/backends/context-window.ts'
import {apiModelCatalog,type CatalogEndpoint} from '../src/backends/model-catalog.ts'
import {configSchema} from '../src/config.ts'
import {Runtime} from '../src/runtime.ts'

const meta={kind:'openai-responses',baseUrl:'https://api.meta.ai/v1/',model:'example'} as const
const muse=(context:unknown,id='example',output?:number)=>({id,metadata:{'muse-code':{limit:{context,output}}}})
const lookup=(endpoint:CatalogEndpoint,model='example')=>
  discoverDisplayWindow(endpoint,model,target=>apiModelCatalog(target,'fixture-key'))

afterEach(()=>{
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it.each([
  ['openai-responses',meta.baseUrl,'https://api.meta.ai/muse-code/models',muse(81234),'muse-code'],
  ['openai-chat',meta.baseUrl,'https://api.meta.ai/muse-code/models',muse(81234),'muse-code'],
  ['anthropic','https://api.anthropic.com/v1','https://api.anthropic.com/v1/models?limit=1000',
    {id:'example',max_input_tokens:81234,max_tokens:4096},'input-limit'],
  ['gemini','https://generativelanguage.googleapis.com/v1beta','https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
    {name:'models/example',inputTokenLimit:81234},'input-limit'],
  ['openai-chat','https://generativelanguage.googleapis.com/v1beta/openai/','https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
    {name:'models/example',inputTokenLimit:81234},'input-limit'],
  ['openai-chat','https://openrouter.ai/api/v1','https://openrouter.ai/api/v1/models/user',
    {id:'example',context_length:81234},'catalog'],
  ['openai-chat','https://api.x.ai/v1','https://api.x.ai/v1/language-models',
    {id:'example',context_window:81234},'catalog'],
  ['openai-chat','https://workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1/models?capabilities=TG&page_size=100&page_no=1',
    {model:'example',model_info:{context_window:81234,max_input_tokens:72000}},'catalog'],
  ['openai-chat','http://127.0.0.1:8000/v1','http://127.0.0.1:8000/v1/models',
    {id:'example',max_model_len:81234},'catalog'],
  ['openai-chat','https://api.deepseek.com','https://api.deepseek.com/models',
    {id:'example',limit:{context:81234}},'catalog'],
] as const)('selects the window catalog for %s at %s',async(kind,baseUrl,url,row,capacitySource)=>{
  const fetch=vi.fn(async()=>Response.json({data:[{id:'different',context_length:999999},row]}))
  vi.stubGlobal('fetch',fetch)
  await expect(lookup({kind,baseUrl})).resolves.toEqual({capacity:81234,capacitySource})
  const auth=url.includes('googleapis.com')?{'x-goog-api-key':'fixture-key'}
    :kind==='anthropic'?{'x-api-key':'fixture-key'}:{authorization:'Bearer fixture-key'}
  expect(fetch).toHaveBeenCalledExactlyOnceWith(url,expect.objectContaining({
    headers:expect.objectContaining(auth),redirect:'error',signal:expect.any(AbortSignal),
  }))
})

it.each(['https://api.meta.ai.proxy.invalid/v1','https://api.meta.ai:8443/v1',
  'https://api.meta.ai/other/v1','https://local.invalid/api/v1'])('keeps a Muse-named proxy on its own catalog at %s',async baseUrl=>{
  const model='muse-ember-1.1'
  const fetch=vi.fn(async()=>Response.json({data:[{...muse(45678,model),context_length:16384}]}))
  vi.stubGlobal('fetch',fetch)
  await expect(lookup({...meta,baseUrl},model)).resolves.toEqual({capacity:16384,capacitySource:'catalog'})
  expect(fetch).toHaveBeenCalledExactlyOnceWith(baseUrl+'/models',expect.anything())
})

it.each([muse(0),muse(-1),muse(4.5),muse('32000'),muse(8192,'wrong'),muse(256,'example',512),
  muse(Number.MAX_SAFE_INTEGER+1),{id:'example',metadata:{other:{limit:{context:86000}}}}])(
  'falls back only to matching standard metadata when a special result is unusable (%#)',async bad=>{
    const fetch=vi.fn(async(url:string)=>Response.json({data:url.includes('muse-code')?[bad]:[{id:'example',context_window:43210}]}))
    vi.stubGlobal('fetch',fetch)
    await expect(lookup(meta)).resolves.toEqual({capacity:43210,capacitySource:'catalog'})
    expect(fetch.mock.calls.map(([url])=>url)).toEqual(['https://api.meta.ai/muse-code/models',meta.baseUrl+'models'])
  })

it('does not infer from maximums, output limits, other models, or a failed lookup',async()=>{
  const fetch=vi.fn(async(url:string)=>{
    if(url.includes('muse-code'))throw new DOMException('timeout','TimeoutError')
    return Response.json({data:[{id:'example',max_context_window:90000,max_output_tokens:32000},{id:'other',context_window:92000}]})
  })
  vi.stubGlobal('fetch',fetch)
  await expect(lookup(meta)).resolves.toBeUndefined()
  vi.stubGlobal('fetch',async()=>new Response('',{status:403}))
  await expect(lookup(meta)).resolves.toBeUndefined()
})

async function chat(test:(host:Runtime,id:string)=>Promise<void>,options:object={}){
  const root=mkdtempSync(join(tmpdir(),'display-window-'))
  const config=configSchema.parse({
    stateDir:join(root,'state'),work:{sandboxDriver:'disabled'},
    sources:[{kind:'local',id:'local',allowedActors:['operator'],cwd:root}],
    execution:{backend:'api',workers:[]},
    backends:{api:{...meta,...options},second:{...meta,baseUrl:'https://gateway.invalid/v1'}},
  })
  const host=new Runtime(config)
  try{
    const c=host.chat.create('owner',undefined,'direct',{backendId:'api',model:meta.model})
    await test(host,c.id)
  }finally{
    await host.close()
    rmSync(root,{force:true,recursive:true})
  }
}

it('shares a display request across readers and models, isolated from credentials and inference settings',async()=>{
  vi.stubEnv('DISPLAY_TEST_TOKEN','one')
  const fetch=vi.fn(async(_:string,init:RequestInit)=>{
    const first=new Headers(init.headers).get('authorization')==='Bearer one'
    return Response.json({data:[muse(first?51234:61234,'example',1024),muse(23456,'other')]})
  })
  vi.stubGlobal('fetch',fetch)
  await chat(async(host,id)=>{
    const read=()=>host.chat.contextUsageWithCatalog(id,'owner')
    await expect(host.chat.contextUsageWithCatalog(id,'wrong')).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
    const [a,b]=await Promise.all([read(),read()])
    expect(a).toMatchObject({capacity:51234,capacitySource:'muse-code',inputTokens:null})
    expect(b).toEqual(a)
    await expect(host.chat.initialContextUsage('owner')).resolves.toMatchObject({capacity:51234,capacitySource:'muse-code'})
    host.chat.chooseDirectModel(id,'owner',{backendId:'api',model:'other'})
    expect((await read()).capacity).toBe(23456)
    expect(fetch).toHaveBeenCalledTimes(1)
    host.chat.chooseDirectModel(id,'owner',{backendId:'api',model:meta.model})
    vi.stubEnv('DISPLAY_TEST_TOKEN','two')
    expect((await read()).capacity).toBe(61234)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(host.config.backends.api).toMatchObject({maxOutputTokens:8192,compaction:false})
    expect(host.chat.contextUsage(id,'owner').capacity).toBeNull()
  },{apiKeyEnv:'DISPLAY_TEST_TOKEN',compaction:false})
})

it('uses live metadata for the bound conversation without changing inference, receipts or reported windows',async()=>{
  const calls:string[]=[],outputs:number[]=[]
  vi.stubGlobal('fetch',async(url:string,init:RequestInit)=>{
    const path=new URL(url).pathname
    calls.push(path)
    if(path==='/muse-code/models')return Response.json({data:[muse(81234,'example',1024)]})
    if(path!=='/v1/responses')return new Response(null,{status:404})
    outputs.push(JSON.parse(String(init.body)).max_output_tokens)
    return Response.json({id:'response',model:'example',status:'completed',usage:{input_tokens:123,output_tokens:1},
      output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'OK'}]}]})
  })
  await chat(async(host,id)=>{
    const read=()=>host.chat.contextUsageWithCatalog(id,'owner')
    expect((await read()).capacity).toBe(81234)
    const {runId}=host.chat.send(id,'owner',{text:'Hello',clientMessageId:'check-display-only'})
    await vi.waitFor(async()=>{
      await host.tick()
      expect(host.store.db.prepare('select state from jobs where id=?').get('direct:'+runId)?.state).toBe('done')
    },{timeout:5000})
    const live=await read()
    expect(live).toMatchObject({capacity:81234,capacitySource:'muse-code',inputTokens:123})
    const activity=live.activity!
    await expect(host.chat.contextUsageWithCatalog(id,'owner',activity)).resolves.toMatchObject({capacity:null,inputTokens:123})
    const saved=host.store.get<{sent:Record<string,unknown>}>('agent-configuration',activity)!
    expect(saved.sent).not.toHaveProperty('contextWindowTokens')
    expect(outputs).toEqual([8192])
    host.usage.record(activity,0,{id:'latest',inputTokens:124,contextWindowTokens:45678})
    const reported=await read()
    expect(reported).toMatchObject({capacity:45678,inputTokens:124})
    expect(reported).not.toHaveProperty('capacitySource')
    expect(calls).toEqual(['/muse-code/models','/v1/responses'])
  })
})

it('backs off after an outage and recovers on the next reading without a restart',async()=>{
  const now=Date.now()
  const clock=vi.spyOn(Date,'now').mockReturnValue(now)
  const fetch=vi.fn(async()=>new Response(null,{status:503}))
  vi.stubGlobal('fetch',fetch)
  await chat(async(host,id)=>{
    const read=()=>host.chat.contextUsageWithCatalog(id,'owner')
    expect((await read()).capacity).toBeNull()
    expect((await read()).capacity).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(2)
    clock.mockReturnValue(now+11_000)
    fetch.mockResolvedValueOnce(Response.json({data:[muse(25847)]}))
    expect((await read()).capacity).toBe(25847)
    expect(fetch).toHaveBeenCalledTimes(3)
  })
})

it('discards a late result after switching connections even when the model ID is unchanged',async()=>{
  let finish!:(response:Response)=>void
  const pending=new Promise<Response>(resolve=>{finish=resolve})
  const fetch=vi.fn((url:string)=>url.includes('muse-code')?pending:
    Promise.resolve(Response.json({data:[{id:'example',context_window:23000}]})))
  vi.stubGlobal('fetch',fetch)
  await chat(async(host,id)=>{
    const old=host.chat.contextUsageWithCatalog(id,'owner')
    host.chat.chooseDirectModel(id,'owner',{backendId:'second',model:meta.model})
    finish(Response.json({data:[muse(34567)]}))
    expect((await old).capacity).toBeNull()
    expect((await host.chat.contextUsageWithCatalog(id,'owner')).capacity).toBe(23000)
  })
})

it('respects an explicit model limit without performing any display lookup',async()=>{
  const fetch=vi.fn()
  vi.stubGlobal('fetch',fetch)
  await chat(async(host,id)=>{
    expect((await host.chat.contextUsageWithCatalog(id,'owner')).capacity).toBe(76543)
    expect(fetch).not.toHaveBeenCalled()
  },{compaction:{models:{example:{context:76543,output:512}}}})
})
