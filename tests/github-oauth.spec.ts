import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Runtime } from '../src/runtime.ts'
import { configSchema } from '../src/config.ts'
import { GithubOAuth, githubScopes } from '../src/github-oauth.ts'
import { developmentConnection } from '../src/connected-apps/development.ts'
import { suggestedAppRead } from '../src/connected-apps/resource-hints.ts'
import { fixtureGithubClient } from './fixtures/github-oauth.ts'

const origin='http://localhost:4393', token='fixture-oauth-access'
const dispose:(()=>void | Promise<void>)[]=[]
afterEach(async()=>{for(const fn of dispose.reverse())await fn();dispose.length=0;vi.unstubAllGlobals()})
function dir(){const d=mkdtempSync(join(tmpdir(),'roppo-github-oauth-'));dispose.push(()=>rmSync(d,{recursive:true,force:true}));return d}
function host(){
  const stateDir=dir()
  const runtime=new Runtime(configSchema.parse({stateDir,work:{network:true,autoRecover:false,sandboxDriver:'disabled'},sources:[{id:'local',kind:'local',cwd:stateDir,allowedActors:['operator']}]}))
  runtime.github.oauth.configure(fixtureGithubClient)
  vi.spyOn(runtime.connectorMcp,'inspectManaged').mockResolvedValue([])
  dispose.push(()=>runtime.close())
  return runtime
}
function begin(oauth:GithubOAuth,check=()=>{}){
  const {url,browserNonce}=oauth.start('operator',origin,check), redirect=new URL(url)
  const params=new URLSearchParams({state:redirect.searchParams.get('state')!,code:'code-for-fixture'})
  return {redirect,browserNonce,params}
}

it('binds each official PKCE redirect to its browser, live operator session, origin and single use',async()=>{
  const oauth=new GithubOAuth(dir())
  expect(()=>begin(oauth)).toThrow(/Configure/)
  oauth.configure(fixtureGithubClient)
  const {redirect,browserNonce,params}=begin(oauth)
  expect(redirect.origin+redirect.pathname).toBe('https://github.com/login/oauth/authorize')
  expect(redirect.searchParams.get('redirect_uri')).toBe(origin+'/api/connected-apps/github/callback')
  expect(redirect.searchParams.get('scope')?.split(' ')).toEqual(githubScopes)
  const exchange=vi.fn<typeof fetch>().mockImplementation(async (url,init)=>{
    expect(url).toBe('https://github.com/login/oauth/access_token')
    const form=new URLSearchParams(String(init?.body))
    expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(redirect.searchParams.get('code_challenge'))
    expect(form.get('client_secret')).toBe(fixtureGithubClient.clientSecret)
    return Response.json({access_token:token,token_type:'bearer',scope:'repo'})
  })
  vi.stubGlobal('fetch',exchange)
  const commit=vi.fn(async()=>{})
  expect(await oauth.callback(origin,params,undefined,commit)).toBe(false)
  expect(await oauth.callback(origin+'x',params,browserNonce,commit)).toBe(false)
  expect(await oauth.callback(origin,new URLSearchParams({state:'other',code:'other'}),browserNonce,commit)).toBe(false)
  expect(exchange).not.toHaveBeenCalled()
  expect(await oauth.callback(origin,params,browserNonce,commit)).toBe(true)
  expect(commit).toHaveBeenCalledWith('operator',fixtureGithubClient.clientId,{accessToken:token,scopes:['repo']},expect.any(Function))
  expect(await oauth.callback(origin,params,browserNonce,commit)).toBe(false)
  let live=true
  const loggedOut=begin(oauth,()=>{if(!live)throw Error('logged out')});live=false
  expect(await oauth.callback(origin,loggedOut.params,loggedOut.browserNonce,commit)).toBe(false)
  const denied=begin(oauth);denied.params.set('error','access_denied')
  expect(await oauth.callback(origin,denied.params,denied.browserNonce,commit)).toBe(false)
  const replaced=begin(oauth);begin(oauth)
  expect(await oauth.callback(origin,replaced.params,replaced.browserNonce,commit)).toBe(false)
  expect(exchange).toHaveBeenCalledTimes(1)
})

it('requires fresh consent for both legacy sign-ins and discovers a single catalog across repositories only for the consenting owner',async()=>{
  vi.stubGlobal('fetch',vi.fn<typeof fetch>().mockImplementation(async(url,init)=>{
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer '+token)
    const path=new URL(String(url)).pathname
    if(path==='/user')return Response.json({login:'octocat'})
    if(path==='/user/repos'){
      const page=new URL(String(url)).searchParams.get('page')
      return Response.json([{full_name:page==='2'?'org/second':'octocat/first',private:true}])
    }
    const m=/^\/repos\/(octocat\/first|org\/second)\/issues\/9$/.exec(path)
    if(m)return Response.json({number:9,title:m[1],state:'open',html_url:'https://github.com/'+m[1]+'/issues/9'})
    throw Error('Unexpected provider request')
  }))
  const h=host()
  for(const source of ['cli','token']){
    h.store.put('github-access','current',{id:'old',source,account:'octocat',tools:[],checkedAt:0})
    expect(h.github.snapshot().status).toBe('auth_required')
    expect([...h.connectedApps.openAll('operator')]).toEqual([])
  }
  await h.github.completeOAuth('operator',fixtureGithubClient.clientId,{accessToken:token,scopes:['repo']},()=>{})
  const [bound]=[...h.connectedApps.openAll('operator')]
  expect(bound?.grant).toMatchObject({id:'app:github',resource:''})
  expect([...h.connectedApps.openAll('another')]).toEqual([])
  expect(developmentConnection(h,'github','another','')).toBeUndefined()
  const tools=new Map(bound!.provider.tools.map(t=>[t.name,t]))
  const ctx={principal:'operator',taskId:'task',runId:'run',operationId:'op',signal:AbortSignal.timeout(2000)}
  expect(await tools.get('repositories_list')!.execute({page:2,limit:1},ctx)).toEqual({items:[{full_name:'org/second',private:true}],nextPage:3})
  for(const repository of ['octocat/first','org/second']){
    const result=await tools.get('issue_get')!.execute({repository,number:9},ctx)
    expect(result).toMatchObject({repository,title:repository,number:9})
    const hint=suggestedAppRead('Read https://github.com/'+repository+'/issues/9',[{connection:'app:github',resource:'',actions:tools}])
    expect(hint?.arguments).toEqual({repository,number:9})
  }
  expect(tools.get('comment_create')?.effect).toBe('write')
  const proof=JSON.parse(bound!.provider.accessResource!('comment_create',{repository:'org/second',number:9},{id:123})!)
  expect(proof.parent).toEqual({repository:'org/second',number:9})
  const events=h.github.eventApi(bound!.grant.credential,'org/second')
  expect(await events.request('GET','repos/org/second/issues/9')).toMatchObject({number:9})
  await expect(events.request('GET','repos/octocat/first/issues/9')).rejects.toMatchObject({code:'invalid_request'})
  h.github.disconnect(()=>{})
  await expect(events.request('GET','user')).rejects.toMatchObject({code:'access_denied'})
  expect(bound!.signal.aborted).toBe(true)
  expect([...h.connectedApps.openAll('operator')]).toEqual([])
})

it('coalesces expiring-token refreshes and discards a late response after disconnect',async()=>{
  let refreshes=0
  let finish!:()=>void, refreshing!:()=>void
  const began=new Promise<void>(resolve=>{refreshing=resolve})
  vi.stubGlobal('fetch',vi.fn<typeof fetch>().mockImplementation(async(url,init)=>{
    if(String(url).includes('/login/oauth/access_token')){
      refreshes++;refreshing()
      await new Promise<void>(resolve=>{finish=resolve})
      return Response.json({token_type:'bearer',access_token:'replacement',refresh_token:'nextrefresh',expires_in:3600,scope:'repo'})
    }
    if(String(url).endsWith('/user'))return Response.json({login:'octocat'})
    throw Error('Obsolete credentials used for a repository read')
  }))
  const h=host()
  await h.github.completeOAuth('operator',fixtureGithubClient.clientId,{accessToken:token,scopes:['repo'],expiresAt:Date.now()-1,refreshToken:'refresh'},()=>{})
  const rev=h.github.chatBinding('operator')!,signal=AbortSignal.timeout(5000)
  const reads=Promise.allSettled([1,2].map(()=>h.github.boundRepositories('octocat',rev,1,20,signal)))
  await began;h.github.disconnect(()=>{});finish()
  expect((await reads).map(r=>r.status)).toEqual(['rejected','rejected'])
  expect(refreshes).toBe(1)
  expect(h.github.snapshot().status).toBe('disconnected')
})
