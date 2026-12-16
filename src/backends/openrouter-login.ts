import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {z} from 'zod'

const baseUrl='https://openrouter.ai/api/v1'
const endpoint={kind:'api',protocol:'openai-chat',baseUrl} as const
const random=()=>randomBytes(32).toString('base64url')
const lifetime=10*60_000
type Attempt={
  owner:string;origin:string;nonce:string;verifier:string;expires:number
  state:'waiting'|'exchanging'|'connected'|'failed'
  key?:string
}

// One short-lived, browser-bound grant per login. Only the operator who initiated it
// can use it, and only against the fixed OpenRouter endpoint.
export class OpenRouterLogin {
  private pending=new Map<string,Attempt>()

  start(origin:string,owner:string) {
    if(this.pending.size>=16)return
    const id=randomUUID(),nonce=random(),verifier=random()
    const challenge=createHash('sha256').update(verifier).digest('base64url')
    const url=new URL('https://openrouter.ai/auth')
    const callback='/model-connections/openrouter/callback/'+id
    url.search=new URLSearchParams({callback_url:origin+callback,code_challenge:challenge,code_challenge_method:'S256'}).toString()
    const expires=Date.now()+lifetime
    this.pending.set(id,{origin,owner,nonce,verifier,state:'waiting',expires})
    setTimeout(()=>this.pending.delete(id),lifetime).unref()
    return {id,url:url.href,expires,nonce,callback}
  }

  private current(id:string,origin:string){
    const attempt=this.pending.get(id)
    if(attempt&&attempt.origin===origin&&attempt.expires>Date.now())return attempt
  }

  async callback(id:string,origin:string,nonce:string|undefined,params:URLSearchParams){
    const attempt=this.current(id,origin)
    if(!attempt||attempt.state!=='waiting'||attempt.nonce!==nonce)return false
    attempt.state='exchanging'
    const code=params.get('code')
    try {
      if(!code||code.length>4096||params.getAll('code').length!==1||params.has('error'))throw Error()
      const response=await fetch(baseUrl+'/auth/keys',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(15_000),
        headers:{'content-type':'application/json'},
        body:JSON.stringify({code,code_verifier:attempt.verifier,code_challenge_method:'S256'}),
      })
      if(!response.ok){await response.body?.cancel();throw Error()}
      const {key}=z.object({key:z.string().min(1).max(16000).regex(/^\S+$/)}).parse(await response.json())
      if(this.current(id,origin)!==attempt)return false
      attempt.key=key
      attempt.state='connected'
      return true
    }catch{
      attempt.state='failed'
      return false
    }finally{
      attempt.verifier=''
    }
  }

  status(id:string,origin:string,owner:string,nonce:string|undefined) {
    const a=this.current(id,origin)
    return a?.owner===owner&&nonce===a.nonce?a.state:'expired'
  }

  connection(id:string,origin:string,owner:string){
    const a=this.current(id,origin)
    if(a?.owner===owner&&a.state==='connected'&&a.key)return {...endpoint,apiKey:a.key}
  }

  cancel(id:string,origin:string,owner:string){
    if(this.current(id,origin)?.owner===owner)this.pending.delete(id)
  }
}
