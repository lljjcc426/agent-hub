import {ModelProviderError,rejectsImageInput} from '#roppo-harness'
import {ApiFailure,ApiNetworkFailure} from './api-failure.ts'
import {ModelOutputLimitError,TransientModelError} from '../model.ts'

export class ApiConnectionError extends TransientModelError {
 constructor(readonly code:'connection_timeout'|'connection_unreachable') { super(code) }
}
export class ApiOutputLimitError extends ModelOutputLimitError {}
export class ApiResponseError extends Error {
 constructor(readonly status:number,readonly code?:string,readonly parameter?:string,
   readonly retryAfterMs?:number,readonly retryScope:'turn'|'inference'='turn',readonly imageInputRejected=false){
  super(['HTTP '+status,code,parameter].filter(Boolean).join(' · '))
 }
}
export function imageInputRejected(error:unknown){
 return error instanceof ApiResponseError ? error.imageInputRejected
  : error instanceof ModelProviderError && error.details.imageInputRejected && !error.details.partialOutput && !error.details.usage
}
export function providerContextOverflow(error:unknown){
 return error instanceof ApiResponseError&&(error.status===413||
  [400,422].includes(error.status)&&['context_length_exceeded','context_window_exceeded','prompt_too_long','input_too_long'].includes(error.code??''))
}

/** Retain diagnostic identifiers, never provider messages that can echo credentials or prompts. */
export async function apiResponseError(response:Response,secrets:string[],signal?:AbortSignal){
 const reader=response.body?.getReader(),chunks:Uint8Array[]=[];let bytes=0
 const abort=()=>{void reader?.cancel().catch(()=>{})};if(reader)signal?.addEventListener('abort',abort,{once:true})
 if(reader)try{
  for(;;){signal?.throwIfAborted();const chunk=await reader.read();signal?.throwIfAborted();if(chunk.done)break;bytes+=chunk.value.length;if(bytes>16384)break;chunks.push(chunk.value)}
 }catch{signal?.throwIfAborted();throw new ApiNetworkFailure('connection_network_failed')}finally{signal?.removeEventListener('abort',abort);await reader.cancel().catch(()=>{});reader.releaseLock()}
 signal?.throwIfAborted()
 let value:any
 try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{}
 const identifier=(v:unknown)=>typeof v==='string'&&/^[a-zA-Z0-9_.\[\]-]{1,100}$/.test(v)&&!secrets.some(s=>s&&v.includes(s))?v:undefined
 const retry=response.headers.get('retry-after')?.trim()
 const delay=retry && (/^\d+$/.test(retry) ? Number(retry)*1000 : Date.parse(retry)-Date.now())
 return new ApiResponseError(response.status,identifier(value?.error?.code)??identifier(value?.error?.type),
   identifier(value?.error?.param),typeof delay==='number' && delay>0 ? delay : undefined,'turn',
   rejectsImageInput(response.status,value?.error?.code??value?.error?.type,value?.error?.message))
}

export function apiCheckFailure(error:unknown):{code:string;detail?:string}{
 if(error instanceof ApiNetworkFailure)return {code:error.code==='connection_network_failed'?'connection_unreachable':error.code}
 if(error instanceof ApiFailure)return {code:error.code==='model_output_truncated'?'model_output_limit':error.code}
 if(error instanceof ApiResponseError){
  const code=error.status===401?'api_key_rejected':error.status===403?'model_access_denied':error.status===404?'model_not_found':
   error.status===402?'api_quota_exhausted':error.status===429?(/quota|balance|credit/.test(error.code??'')?'api_quota_exhausted':'api_rate_limited'):
   error.status>=500?'provider_unavailable':'api_request_invalid'
  return {code,detail:error.message}
 }
 if(error instanceof ApiConnectionError)return {code:error.code}
 if(error instanceof ApiOutputLimitError)return {code:'model_output_limit'}
 if(error instanceof TransientModelError)return {code:'connection_unreachable'}
 if(error instanceof Error&&error.name==='TimeoutError')return {code:'connection_timeout'}
 // Gemini (and any other native harness provider) bypasses the HTTP adapter, so its
 // failures arrive as ModelProviderError, not ApiResponseError. Without this branch
 // every Gemini failure collapsed to the generic 'connection_failed': a bad key
 // (Gemini reports it as HTTP 400 API_KEY_INVALID, not 401), a model the project
 // cannot call (404 MODEL_NOT_FOUND) and a quota error all looked identical.
 if(error instanceof ModelProviderError){
  const status=error.details.status,code=error.details.providerCode??''
  const detail=status!==undefined?'HTTP '+status+(code?' · '+code:''):'Model provider '+error.category+(code?' · '+code:'')
  if(error.category==='authentication'||status===401||code==='API_KEY_INVALID'||code==='UNAUTHENTICATED')
   return {code:status===403?'model_access_denied':'api_key_rejected',detail}
  if(status===403)return {code:'model_access_denied',detail}
  if(status===404||code==='MODEL_NOT_FOUND'||code==='NOT_FOUND')return {code:'model_not_found',detail}
  if(status===402||error.category==='quota_exhausted')return {code:'api_quota_exhausted',detail}
  if(status===429||error.category==='rate_limit')return {code:'api_rate_limited',detail}
  if(status!==undefined&&status>=500)return {code:'provider_unavailable',detail}
  if(error.category==='transient')return {code:status===undefined?'connection_unreachable':'provider_unavailable',detail}
  if(error.category==='context_length'||error.category==='invalid_request')return {code:'api_request_invalid',detail}
  if(error.category==='stream_interrupted')return {code:'connection_unreachable',detail}
  return {code:'connection_failed',detail}
 }
 const text=String(error)
 return {code:/Subscription sign-in/.test(text)?'subscription_sign_in_required':/environment variable/.test(text)?'api_key_required':/schema|budget|output|usable response|invalid JSON|incomplete/.test(text)?'model_reply_invalid':'connection_failed'}
}

/** These statuses reject an individual inference request before streaming a result. */
export function retryableInferenceStatus(status:number|undefined){
 return status===408||status===500||status===502||status===503||status===504
}
