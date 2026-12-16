import {createHash} from 'node:crypto'
import {afterEach,expect,it,vi} from 'vitest'
import {OpenRouterLogin} from '../src/backends/openrouter-login.ts'
import {Onboarding} from '../src/onboarding.ts'
import type {Runtime} from '../src/runtime.ts'

afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks()})
const origin='http://localhost:4393'
const owner='operator'

it('binds PKCE to the initiating browser and origin, and exchanges the code exactly once',async()=>{
 const auth=new OpenRouterLogin()
 const start=auth.start(origin,owner)!
 const url=new URL(start.url),callback=new URL(url.searchParams.get('callback_url')!)
 expect(url.origin+url.pathname).toBe('https://openrouter.ai/auth')
 expect(callback.origin).toBe(origin)
 expect(callback.pathname).toBe('/model-connections/openrouter/callback/'+start.id)
 expect(url.searchParams.get('code_challenge_method')).toBe('S256')
 expect(start.url).not.toContain(start.nonce)
 const exchange=vi.fn(async (endpoint:string,init:RequestInit)=>{
  expect(endpoint).toBe('https://openrouter.ai/api/v1/auth/keys')
  expect(init.redirect).toBe('error')
  const body=JSON.parse(String(init.body))
  expect(body).toMatchObject({code:'example',code_challenge_method:'S256'})
  expect(createHash('sha256').update(body.code_verifier).digest('base64url')).toBe(url.searchParams.get('code_challenge'))
  return Response.json({key:'fixture-secret'})
 })
 vi.stubGlobal('fetch',exchange)
 const query=new URLSearchParams({code:'example'})
 expect(await auth.callback(start.id,origin,'wrong',query)).toBe(false)
 expect(await auth.callback(start.id,origin+'0',start.nonce,query)).toBe(false)
 expect(exchange).not.toHaveBeenCalled()
 const complete=()=>auth.callback(start.id,origin,start.nonce,query)
 expect(await Promise.all([complete(),complete()])).toEqual([true,false])
 expect(exchange).toHaveBeenCalledTimes(1)
 expect(auth.status(start.id,origin,owner,start.nonce)).toBe('connected')
 expect(auth.status(start.id,origin,owner,'wrong')).toBe('expired')
 expect(auth.connection(start.id,origin,'someone')).toBeUndefined()
 expect(auth.connection(start.id,origin,owner)).toEqual({kind:'api',baseUrl:'https://openrouter.ai/api/v1',protocol:'openai-chat',apiKey:'fixture-secret'})
 auth.cancel(start.id,origin,owner)
 expect(auth.connection(start.id,origin,owner)).toBeUndefined()
})

it('expires requests, handles denial and rejects a late exchange after cancellation',async()=>{
 const auth=new OpenRouterLogin()
 const denied=auth.start(origin,owner)!
 expect(await auth.callback(denied.id,origin,denied.nonce,new URLSearchParams('error=denied'))).toBe(false)
 expect(auth.status(denied.id,origin,owner,denied.nonce)).toBe('failed')
 const a=auth.start(origin,owner)!
 vi.stubGlobal('fetch',async()=>Response.json({key:'test'}))
 const pending=auth.callback(a.id,origin,a.nonce,new URLSearchParams('code=ok'))
 auth.cancel(a.id,origin,owner)
 expect(await pending).toBe(false)
 const b=auth.start(origin,owner)!
 vi.spyOn(Date,'now').mockReturnValue(b.expires)
 expect(await auth.callback(b.id,origin,b.nonce,new URLSearchParams('code=ok'))).toBe(false)
})

it('checks OpenCode workspace grants with its key and keeps Go and Console separate',async()=>{
 const setup=new Onboarding(()=>({} as Runtime))
 const load=(go:boolean)=>setup.models({kind:'api',protocol:'openai-chat',apiKey:'fixture',baseUrl:'https://opencode.ai/inference'+(go?'/go':'')+'/openai/v1'})
 vi.stubGlobal('fetch',async (url:string,init:RequestInit)=>{
  expect(url).toBe('https://opencode.ai/console/api/v1/models')
  expect(new Headers(init.headers).get('authorization')).toBe('Bearer fixture')
  return Response.json({opencode:{models:{demo:{id:'demo',type:'chat'},hidden:{id:'image',type:'image'}}},'opencode-go':{models:{go:{id:'go',type:'chat'}}}})
 })
 expect(await load(false)).toEqual({models:['demo'],verified:true})
 expect(await load(true)).toEqual({models:['go'],verified:true})
 vi.stubGlobal('fetch',async()=>Response.json({opencode:{models:{}}}))
 await expect(load(true)).rejects.toMatchObject({code:'opencode_no_models'})
 vi.stubGlobal('fetch',async()=>Response.json({message:'fixture'},{status:401}))
 await expect(load(false)).rejects.toMatchObject({code:'opencode_verification_failed'})
})
