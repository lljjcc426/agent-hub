import type {IncomingMessage,ServerResponse} from 'node:http'
import {z} from 'zod'
import {OpenRouterLogin} from './backends/openrouter-login.ts'
import {OnboardingError,type Onboarding} from './onboarding.ts'

const prefix='/model-connections/openrouter'
const attempt=z.object({id:z.string().uuid()})
const plan=attempt.extend({revision:z.number().int().min(0),model:z.string().trim().min(1).max(300),name:z.string().trim().max(100)}).strict()

export class OpenRouterSetup {
  private login=new OpenRouterLogin()
  constructor(private onboarding:Onboarding){}
  private cookie(id:string,origin:string,value:string){
    return 'roppo_or_'+id+'='+value+'; HttpOnly; SameSite=Lax; Path='+prefix+'; Max-Age='+(value?600:0)+(origin.startsWith('https:')?'; Secure':'')
  }
  private nonce(req:IncomingMessage,id:string){
    const name='roppo_or_'+id+'='
    const cookies=(req.headers.cookie??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(name))
    return cookies.length===1?cookies[0]!.slice(name.length):undefined
  }
  callback(req:IncomingMessage,origin:string,id:string){
    return this.login.callback(id,origin,this.nonce(req,id),new URL(req.url!,origin).searchParams)
  }
  async handle(action:string,req:IncomingMessage,res:ServerResponse,origin:string,owner:string,input:unknown){
    if(action==='start'){
      const result=this.login.start(origin,owner)
      if(!result)throw new OnboardingError('login_busy','授权请求过多，请稍后重试。',429)
      const {id,url,expires,nonce}=result
      res.setHeader('set-cookie',this.cookie(id,origin,nonce))
      return {id,url,expires}
    }
    const {id}=attempt.parse(input)
    const state=this.login.status(id,origin,owner,this.nonce(req,id))
    if(action==='status')return {state}
    if(action==='cancel'){
      if(state!=='expired')this.login.cancel(id,origin,owner)
      res.setHeader('set-cookie',this.cookie(id,origin,''))
      return {cancelled:true}
    }
    const connection=state==='connected'&&this.login.connection(id,origin,owner)
    if(!connection)throw new OnboardingError('login_expired','授权已失效，请重新登录 OpenRouter。')
    if(action==='models')return this.onboarding.models(connection)
    const {revision,model,name}=plan.parse(input)
    return this.onboarding.connectionPlan({revision,select:false,name:name||'OpenRouter',connection:{...connection,model}})
  }
}
