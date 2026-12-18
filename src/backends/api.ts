import { delegationReceipt, delegationWireArguments, delegationValidationSchema } from '../delegation-arguments.ts'
import { StreamFailure } from './stream-failure.ts'
import { hasToolImages, omitToolImages, type ImageSupport } from './image-input.ts'
import { responsesInstructions } from './direct-instructions.ts'
import { webEvidenceKind } from '../direct-web-results.ts'
import { resultIds, type EvidenceEffect } from './web-history.ts'
import { ObjectiveBudgetExhausted, reportInstruction } from '#roppo-harness'
import {HarnessTurnStore, questionPolicy, withQuestionTool, hostArtifactBindings} from './harness-turn-store.ts'
import {undispatchedToolResult,WorkerToolNotDispatched} from '../worker-tool-dispatch.ts'
import {createGeminiProvider, runHarness, type ModelProvider, type HarnessTool, type JsonObject, type Message, type ModelUsage as HarnessUsage} from '#roppo-harness'
import {maxToolArgumentBytes,maxWireBytes,toolParallelism} from '../execution-limits.ts'
import {apiHeaders,apiOutputFormat} from './api-request.ts'
import {randomUUID,createHash} from 'node:crypto'
import {resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {Ajv} from 'ajv'
import {Agent} from 'undici'
import type {ApiDefinition} from '../backend-config.ts'
import type {BackendDescription,Model,ModelRequest,ModelResult,ToolContent} from '../model.ts'
import {TransientModelError} from '../model.ts'
import {checkBudget,protocolBytes,receiptReference,ContextBudgetExceeded} from '../context-budget.ts'
import {protocolTombstone} from '../history-cleanup.ts'
import {readResponsesStream,readChatStream,readAnthropicStream,finishResponsesCommentary} from './stream.ts'
import {contextProjection,inlineToolBytes,recall,recallSpec} from './context.ts'
import {directResponsesHistoryBytes} from './responses-window.ts'
import {providerUsage} from '../model-usage.ts'
import {ApiOutputLimitError,ApiResponseError,apiResponseError,imageInputRejected,retryableInferenceStatus} from './api-errors.ts'
import {isParallelRead} from '../tool-dispatch.ts'
export {readResponsesStream} from './stream.ts'

import {localOpenCode} from './opencode.ts'
import {localOpenCodeChat} from './opencode-local.ts'
import {ApiFailure,ApiNetworkFailure} from './api-failure.ts'
export {ApiFailure,ApiNetworkFailure} from './api-failure.ts'
export interface ThreadStore {
 get<T>(kind:string,id:string):T|undefined
 put(kind:string,id:string,value:unknown):void
 atomic?<T>(write:()=>T):T
 audit?(body:unknown):void
}
type Call={id:string;name:string;arguments:string;namespace?:string}
type ToolResult={contentItems:ToolContent[];success:boolean}
type Effect=EvidenceEffect & ({call:Call;digest:string;state:'started'|'completed'} | {state:'inherited'})
interface ApiThread {
 imageOmittedThrough?:number
 format:1;id:string;backendId:string;kind:string;endpoint:string;model:string;cwd:string;messages:any[];turns:any[];effects:Record<string,Effect>;pending?:Call[];geminiHistoryBinding?:string
}
const ajv=new Ajv({strict:false,allErrors:true})
const unboundedResponse=new Agent({headersTimeout:0,bodyTimeout:0})
const subscriptionToolNamespace = 'roppo'
const inferenceRetryDelaysMs = [1000, 2000, 4000]
const checkpointRetryDelaysMs = [...inferenceRetryDelaysMs, 8000, 16000, 32000]
// ChatGPT plan usage restricts Responses over HTTP and uses host tools only.
const subscriptionExcludedParameters = new Set([
  'background', 'conversation', 'max_output_tokens', 'max_tool_calls', 'metadata', 'moderation',
  'multi_agent', 'previous_response_id', 'prompt', 'prompt_cache_retention', 'safety_identifier',
  'temperature', 'tools', 'top_logprobs', 'top_p', 'truncation', 'user',
])
const hash=(s:string)=>createHash('sha256').update(s).digest('hex')
const failure=(text:string):ToolResult=>({success:false,contentItems:[{type:'inputText',text}]})
const image=(s:string)=>{const m=/^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(s);if(!m)throw Error('Tool image must be bounded base64 image data');return {mime:m[1]!,data:m[2]!}}
const errorText=(result:ToolResult)=>result.contentItems.filter(c=>c.type==='inputText').map(c=>c.text??'').join('\n')
/** Provider-neutral agent loop. Providers propose calls; only the host executes scoped tools. */
export class ApiModel implements Model {
 private active=new Set<string>()
 constructor(readonly id:string,readonly definition:ApiDefinition,private store:ThreadStore,private turnTimeoutMs:number,private credential?:()=>string|undefined|Promise<string|undefined>,private imageSupport?:ImageSupport){}
 describe():BackendDescription{return {id:this.id,kind:this.definition.kind,model:this.definition.model,nativeTakeover:false,images:this.definition.baseUrl!==localOpenCode&&this.imageSupport!==false,resume:true,tools:true,steering:true,promptRefresh:true}}
 private endpoint(path:string){return this.definition.baseUrl.replace(/\/+$/,'')+'/'+path}
 private async http(path:string,signal:AbortSignal,body?:string,onOutput?:ModelRequest['onOutput'],onUsage?:(value:any)=>void,onHeaders?:(headers:Headers)=>void):Promise<any>{
  const d=this.definition,credential=this.credential?await this.credential():d.apiKeyEnv?process.env[d.apiKeyEnv]:undefined
  if(d.apiKeyEnv&&!credential?.trim())throw Error('Backend '+this.id+' requires environment variable '+d.apiKeyEnv)
  const headers=apiHeaders(d,credential)
  const timeout=d.requestTimeoutMs?AbortSignal.timeout(d.requestTimeoutMs):undefined
  const requestSignal=timeout?AbortSignal.any([signal,timeout]):signal
  if(d.baseUrl===localOpenCode){
   if(path!=='chat/completions'||!body)throw Error('Unsupported OpenCode operation')
   try{return await localOpenCodeChat(body,requestSignal,d.maxContextBytes)}
   catch(error){signal.throwIfAborted();if(timeout?.aborted)throw new ApiNetworkFailure('connection_timeout');throw error}
  }
  // Forward turn cancellation until the response is parsed. A completed Responses stream
  // hands its remaining HTTP body to the bounded drain before the task closes its signal.
  const transport=path==='responses'?new AbortController():undefined
  const abortTransport=()=>transport?.abort(requestSignal.reason)
  if(transport){
   requestSignal.throwIfAborted()
   requestSignal.addEventListener('abort',abortTransport,{once:true})
  }
  try{
   let response:Response
   try{response=await fetch(this.endpoint(path),{
    method:body===undefined?'GET':'POST',headers,body,signal:transport?.signal??requestSignal,redirect:'error',
    ...(timeout?{}:{dispatcher:unboundedResponse}),
   })}
   catch(error){signal.throwIfAborted();throw new ApiNetworkFailure(timeout?.aborted||error instanceof Error&&(error.name==='TimeoutError'||(error.cause as any)?.code==='UND_ERR_CONNECT_TIMEOUT')?'connection_timeout':'connection_network_failed')}
   onHeaders?.(response.headers)
   if(!response.ok){try{throw await apiResponseError(response,[credential??'',...Object.values(headers)],requestSignal)}catch(error){signal.throwIfAborted();if(timeout?.aborted)throw new ApiNetworkFailure('connection_timeout');throw error}}
   const contentType=response.headers.get('content-type')
   const subscriptionInference=Boolean(d.subscription&&body)
   // The subscription endpoint can omit Content-Type on successful Responses streams.
   const eventStream=contentType?.includes('text/event-stream')||(subscriptionInference&&!contentType)
   if(subscriptionInference&&!eventStream){
    await response.body?.cancel()
    throw Error('Subscription response must be an event stream')
   }
   const reader=response.body?.getReader();if(!reader)throw Error('Backend response is empty')
   try{
    if(eventStream)return await (d.kind==='anthropic'?readAnthropicStream(reader,d.maxContextBytes,requestSignal,onOutput,'anthropic',onUsage):d.kind==='openai-chat'?readChatStream(reader,d.maxContextBytes,requestSignal,onOutput,'chat',onUsage):readResponsesStream(reader,d.maxContextBytes,requestSignal,onOutput,onUsage))
    const chunks:Uint8Array[]=[];let bytes=0
    const abort=()=>{void reader.cancel().catch(()=>{})};requestSignal.addEventListener('abort',abort,{once:true})
    try{for(;;){
     requestSignal.throwIfAborted()
     let value:ReadableStreamReadResult<Uint8Array>
     try{value=await reader.read()}catch{requestSignal.throwIfAborted();throw new ApiNetworkFailure('connection_network_failed')}
     requestSignal.throwIfAborted()
     if(value.done)break;bytes+=value.value.length;if(bytes>d.maxContextBytes){await reader.cancel();throw Error('Backend response size limit exceeded')}chunks.push(value.value)
    }}finally{requestSignal.removeEventListener('abort',abort)}
    let value:any;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{throw Error('Backend returned invalid JSON')}

    if(value.usage)onUsage?.(value.usage)
    if(d.kind==='openai-responses'&&value.status==='completed'&&Array.isArray(value.output))finishResponsesCommentary(value.output,onOutput)
    return value
   }catch(error){signal.throwIfAborted();if(timeout?.aborted)throw new ApiNetworkFailure('connection_timeout');if(error instanceof TransientModelError)throw new ApiNetworkFailure('connection_network_failed');throw error}
  }finally{
   if(transport)requestSignal.removeEventListener('abort',abortTransport)
  }
 }
 async catalog(provider?:string){
  if(provider&&provider!==this.id&&provider!==this.definition.kind)throw Error('Unknown backend model catalog: '+provider)
  if(this.definition.subscription)return this.http('models',AbortSignal.timeout(20000))
  return {provider:this.id,kind:this.definition.kind,data:[{id:this.definition.model}],configuredOnly:true,capabilities:this.describe()}
 }
 async history(threadId:string,cwd:string){const t=this.thread(threadId,cwd);return {id:t.id,backendId:this.id,model:t.model,turns:t.turns}}
 async purge(threadId:string,cwd:string){
  if(this.active.has(threadId))throw Error('Thread writer must stop before deletion')
  const t=this.store.get<any>('backend-thread',threadId)
  if(t&&!t.deleted)this.thread(threadId,cwd)
  this.store.put('backend-thread',threadId,protocolTombstone(threadId,t))
  if(!this.store.get<any>('backend-thread',threadId)?.deleted)throw Error('Protocol deletion readback failed')
  return {local:'verified' as const,provider:'not_managed' as const}
 }
 private thread(id:string,cwd:string){const t=this.store.get<ApiThread>('backend-thread',id);if(!t||t.format!==1||t.backendId!==this.id||t.kind!==this.definition.kind||t.endpoint!==this.definition.baseUrl.replace(/\/+$/,'')||t.cwd!==resolve(cwd))throw Error('Backend thread format, identity, endpoint or directory changed; explicit migration is required');return t}
 private appendResults(t:ApiThread,calls:Call[],results:ToolResult[]){
  const kind=this.definition.kind
  if(kind==='gemini'){
   for(const [i,call] of calls.entries()){
    const result=results[i]!
    const images=result.contentItems.filter(item=>item.type==='inputImage').map(item=>{
     const {mime,data}=image(item.imageUrl!)
     return {mimeType:mime,data}
    })
    t.messages.push({role:'tool',callId:call.id,content:(result.success?'':'Tool error: ')+errorText(result),...(images.length&&{images})})
   }
  }else if(kind==='anthropic')t.messages.push({role:'user',content:calls.map((c,i)=>({type:'tool_result',tool_use_id:c.id,is_error:!results[i]!.success,content:results[i]!.contentItems.map(x=>x.type==='inputText'?{type:'text',text:x.text??''}:{type:'image',source:{type:'base64',media_type:image(x.imageUrl!).mime,data:image(x.imageUrl!).data}})}))})
  else {const imageParts:any[]=[];for(const [i,call] of calls.entries()){
   const result=results[i]!,text=(result.success?'':'Tool error: ')+errorText(result)
   if(kind==='openai-responses')t.messages.push({type:'function_call_output',call_id:call.id,...(call.namespace && {namespace:call.namespace,name:call.name}),output:result.contentItems.map(x=>x.type==='inputText'?{type:'input_text',text:(result.success?'':'Tool error: ')+(x.text??'')}:{type:'input_image',image_url:x.imageUrl,detail:'auto'})})
   else{
    t.messages.push({role:'tool',tool_call_id:call.id,content:text||(!result.success?'Tool failed':'Tool returned image data in the following message.')})
    const images=result.contentItems.filter(x=>x.type==='inputImage');if(images.length)imageParts.push({type:'text',text:'Image output from tool call '+call.id},...images.map(x=>({type:'image_url',image_url:{url:x.imageUrl}})))
   }
  }if(imageParts.length)t.messages.push({role:'user',content:imageParts})}
 }
 private parameters() {
  const {parameters, subscription} = this.definition
  return subscription
    ? Object.fromEntries(Object.entries(parameters).filter(([key]) => !subscriptionExcludedParameters.has(key)))
    : parameters
 }
 private historyWindow(r:ModelRequest,historyBytes=Infinity){
  const d=this.definition
  const boundResponsesTurn=r.directTurn && (r.role==='subagent' || r.role==='worker') && d.kind==='openai-responses' && r.directHistory!=='full'
  const historyLimit=Math.min(historyBytes,Math.floor(Math.min(d.maxContextBytes,r.contextBudget?.maxBytes??d.maxContextBytes)/2),
    boundResponsesTurn ? directResponsesHistoryBytes : Infinity)
  return {historyLimit,boundResponsesTurn}
 }
 private body(t:ApiThread,instructions:string,r:ModelRequest,historyBytes=Infinity,onArchive?:()=>void){
  const d=this.definition,configured=r.tools??[],tools=r.reportOnly ? [] : configured
  const {historyLimit,boundResponsesTurn}=this.historyWindow(r,historyBytes)
  if(t.imageOmittedThrough)t={...t,messages:omitToolImages(t.messages,t.imageOmittedThrough)}
  const context=configured.some(t=>t.name===recallSpec.name)?contextProjection(t,historyLimit,r.input,r.directTurn ? r.directHistory ?? 'auto' : undefined,boundResponsesTurn):{messages:t.messages,notice:''}
  if(context.notice)onArchive?.()
  t={...t,messages:context.messages}
  const freeText=(r.suppliedText||r.directTurn)&&r.schema.type!=='object'
  const format=freeText?{}:apiOutputFormat(d,r.schema)
  const finalInstructions=r.directTurn?instructions+(context.notice?'\n'+context.notice:''):r.suppliedText
    ?instructions
    :instructions+(context.notice?'\n'+context.notice:'')+'\nReturn the final answer as exactly one JSON object matching this schema, without Markdown fences. Use tools before reporting completion when the task requires evidence.\n'+JSON.stringify(r.schema)
  if(d.kind==='gemini')return {model:t.model,messages:[{role:'system',content:finalInstructions},...t.messages],tools}
  if(d.kind==='anthropic')return {...d.parameters,...(r.onOutput?{stream:true}:{}),model:t.model,max_tokens:d.maxOutputTokens,system:finalInstructions,messages:t.messages,...format,...(tools.length?{tools:tools.map(s=>({name:s.name,description:s.description,input_schema:s.inputSchema}))}:{})}
  if(d.kind==='openai-responses'){
   const layout = responsesInstructions(r,t.model,d.baseUrl,finalInstructions)
   const functions=tools.map(s=>({type:'function',name:s.name,description:s.description,parameters:s.inputSchema,strict:false}))
   return {
    ...this.parameters(),
    model:t.model,
    ...(!d.subscription&&{max_output_tokens:d.maxOutputTokens}),
    instructions:layout?.instructions ?? finalInstructions,
    input:layout ? [layout.developer,...t.messages] : t.messages,
    store:false,
    ...(d.subscription||r.onOutput?{stream:true}:{}),
    include:['reasoning.encrypted_content'],
    ...(functions.length&&{tools:d.subscription
     ? [{type:'namespace',name:subscriptionToolNamespace,description:'Tools executed by the Roppo harness.',tools:functions}]
     : functions}),
    ...format,
   }
  }
  return {[d.chatTokenField]:d.maxOutputTokens,...d.parameters,...(r.onOutput?{stream:true,stream_options:{...(d.parameters.stream_options as object??{}),include_usage:true}}:{}),model:t.model,messages:[{role:'system',content:finalInstructions},...t.messages],...(tools.length?{tools:tools.map(s=>({type:'function',function:{name:s.name,description:s.description,parameters:s.inputSchema,strict:false}}))}:{}),...format}
 }
  private async fitDirectContext(
    t: ApiThread,
    r: ModelRequest,
    instructions: string,
    body: ReturnType<ApiModel['body']>,
    signal: AbortSignal,
    onThreshold: () => void,
  ): Promise<{body: ReturnType<ApiModel['body']>; requestInputTokens?: number}> {
    const d = this.definition
    if (d.baseUrl===localOpenCode || d.kind !== 'openai-chat' || !r.directTurn || !d.compaction || !r.tools?.some(tool => tool.name === recallSpec.name))
      return {body}
    const window = d.compaction.models?.[t.model]
    if (window?.triggerRatio === undefined) return {body}

    const available = window.context - d.maxOutputTokens
    const trigger = Math.min(Math.ceil(window.context * window.triggerRatio), available + 1)
    const count = async (candidate: ReturnType<ApiModel['body']>) => {
      const result = await this.http('chat/completions/input_tokens', signal, JSON.stringify(candidate))
      if (!Number.isSafeInteger(result?.input_tokens) || result.input_tokens < 0)
        throw Error('The model connection did not report a valid input token count')
      return result.input_tokens as number
    }
    let tokens = await count(body)
    if (tokens < trigger) return {body, requestInputTokens: tokens}
    onThreshold()
    let best = body
    let bytes = protocolBytes(t.messages)
    const seen = new Set([hash(JSON.stringify(body))])

    // Bytes select a smaller history view. Only the provider's count admits that view.
    for (let attempt = 0; attempt < 6 && bytes > 1; attempt++) {
      bytes = attempt === 5 ? 1 : Math.max(1, Math.floor(bytes * Math.min(0.8, (trigger - 1) / tokens)))
      const candidate = this.body(t, instructions, r, bytes)
      const digest = hash(JSON.stringify(candidate))
      if (seen.has(digest)) continue
      seen.add(digest)
      const input = await count(candidate)
      if (input < trigger) return {body: candidate, requestInputTokens: input}
      if (input < tokens) {
        tokens = input
        best = candidate
      }
    }
    // Preserve the current request even if its required content alone crosses the trigger.
    if (tokens <= available) return {body: best, requestInputTokens: tokens}
    throw Error('The current request requires ' + tokens + ' input tokens after context compaction. The model has room for ' + available + '.')
  }
  private async retryInference(
    path: string,
    threadId: string,
    stepId: string,
    signal: AbortSignal,
    body: string,
    onOutput: ModelRequest['onOutput'],
    onUsage: (value: any) => void,
    hasToolReceipts: boolean,
  ) {
    // Tools only run after an accepted response. Retry this body without replaying any receipt.
    const delays = hasToolReceipts ? checkpointRetryDelaysMs : inferenceRetryDelaysMs
    let reported = false
    const publish: NonNullable<ModelRequest['onOutput']> = event => {
      if (event.text) reported = true
      onOutput?.(event)
    }
    const recordUsage = (value: any) => {
      reported = true
      onUsage(value)
    }
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      let requestIdHash: string | undefined
      try {
        return await this.http(path, signal, body, publish, recordUsage, headers => {
          const id = headers.get('x-request-id') || headers.get('request-id')
          if (id) requestIdHash = hash(id).slice(0,16)
        })
      } catch (error) {
        signal.throwIfAborted()
        // Retry only this inference. Prior tool calls have durable receipts and
        // are never re-entered. Unknown failures get just one clean-start retry.
        const stream = error instanceof StreamFailure ? error : undefined
        const http = error instanceof ApiResponseError && (retryableInferenceStatus(error.status) ||
          (error.status === 429 && (error.code === 'rate_limit_exceeded' || error.code === 'rate_limit_error')))
        const network = error instanceof ApiNetworkFailure
        if (!stream && !network && !http) throw error
        if ((network || http) && error.retryScope === 'inference') throw error
        const transient = stream?.code === 'transient' || stream?.code === 'rate_limited'
        const unknown = stream?.code === 'operation_failed' && !hasToolReceipts && attempt === 0
        const backoff = (network ? delays : inferenceRetryDelaysMs)[attempt]
        const retryAfter = http ? error.retryAfterMs ?? 0 : 0
        const decision = reported ? 'already_reported'
          : backoff === undefined ? 'exhausted'
          : retryAfter > 10_000 ? 'retry_after_limit'
          : stream && !transient && !unknown ? 'not_retryable' : 'retry'
        const diagnostic = stream ? {
          stage:'stream', event:stream.event, code:stream.code, providerCode:stream.providerCode,
          providerType:stream.providerType, unknownCodeHash:stream.unknownCodeHash,
          requestIdHash:requestIdHash ?? stream.requestIdHash, decision,
        } : { stage:http ? 'http' : 'transport', requestIdHash, decision }
        if (decision !== 'retry' || backoff === undefined) {
          this.store.audit?.({type:'model.inference_failed',scope:'inference',threadId,stepId,attempt:attempt+1,
            ...diagnostic, error:http ? 'HTTP '+error.status : network ? error.code : stream?.code})
          if (network) throw new ApiNetworkFailure(error.code, 'inference')
          if (http) throw new ApiResponseError(error.status,error.code,error.parameter,error.retryAfterMs,'inference')
          throw error
        }
        const delayMs = Math.max(retryAfter,backoff) + Math.floor(Math.random() * backoff / 4)
        this.store.audit?.({ type:'model.retry', scope:'inference', threadId, stepId, attempt:attempt+1, delayMs,
          ...diagnostic, error:http ? 'HTTP '+error.status : network ? error.code : stream?.code })
        await delay(delayMs, undefined, { signal }).catch(reason => {
          signal.throwIfAborted()
          throw reason
        })
      }
    }
  }
  private async infer(
    t: ApiThread,
    r: ModelRequest,
    body: ReturnType<ApiModel['body']>,
    signal: AbortSignal,
    usageId: string,
  ) {
    const d = this.definition
    if (d.kind === 'gemini') {
      const credential = this.credential
        ? await this.credential()
        : d.apiKeyEnv
          ? process.env[d.apiKeyEnv]
          : undefined
      const headers = apiHeaders(d, credential)
      delete headers['x-goog-api-key']
      delete headers['content-type']
      const free = (r.directTurn || r.suppliedText) && r.schema.type !== 'object'
      const generationConfig = {
        ...d.parameters,
        ...(!free && d.outputFormat !== 'prompt' ? { responseMimeType: 'application/json' } : {}),
        ...(!free && d.outputFormat === 'json-schema' ? { responseJsonSchema: r.schema } : {}),
      } as JsonObject
      const messages = (body as { messages: (Message & {images?: {mimeType:string;data:string}[]})[] }).messages
      const toolImages = new Map<string, {mimeType:string;data:string}[]>()
      for (const message of messages)
        if (message.role === 'tool' && message.images) toolImages.set(message.callId, message.images)
      const provider = createGeminiProvider({
        toolImages,
        baseUrl: d.baseUrl,
        model: t.model,
        apiKey: credential,
        timeoutMs: d.requestTimeoutMs,
        maxOutputTokens: d.maxOutputTokens,
        stream: !!r.onOutput,
        headers,
        generationConfig,
        beforeRequest: (wire) => {
          checkBudget(
            wire,
            { maxBytes: d.maxContextBytes, outputReserveBytes: 0, toolReserveBytes: 0 },
            'api-wire',
            'connection-input',
          )
          checkBudget(wire, r.contextBudget, 'api-wire', 'request', r.onBudget)
        },
      })
      if (t.geminiHistoryBinding !== provider.historyBinding) {
        if (t.geminiHistoryBinding || t.turns.length > 1)
          throw Error('Gemini history credential or model binding changed or cannot be verified. Start a new conversation.')
        t.geminiHistoryBinding = provider.historyBinding
        if (!r.ephemeral) this.store.put('backend-thread', t.id, t)
      }
      const result = await provider.step({
        messages,
        tools: (r.reportOnly ? [] : r.tools ?? []).map((tool) => ({ ...tool, inputSchema: tool.inputSchema as JsonObject })),
        signal,
        onText: (delta) => r.onOutput?.({ id: usageId, type: 'delta', phase: 'answer', text: delta }),
      })
      if (result.usage) r.onUsage?.({ id: usageId, ...result.usage })
      r.onOutput?.({ id: usageId, type: 'end', phase: 'answer' })
      return {
        providerModel: t.model,
        usage: result.usage,
        calls: result.calls,
        text: result.text,
        wire: [
          {
            role: 'assistant',
            content: result.text,
            calls: result.calls,
            ...(result.providerState ? { providerState: result.providerState } : {}),
          },
        ],
      }
    }
    const path =
      d.kind === 'openai-chat' ? 'chat/completions' : d.kind === 'anthropic' ? 'messages' : 'responses'
    let usage: HarnessUsage | undefined
    const onUsage = (value: any) => {
      const snapshot = providerUsage(usageId, d.kind, value)
      r.onUsage?.(snapshot)
      const { inputTokens, outputTokens, cachedInputTokens, totalTokens } = snapshot
      if (inputTokens !== undefined && outputTokens !== undefined)
        usage = {
          inputTokens,
          outputTokens,
          ...(cachedInputTokens !== undefined && { cachedInputTokens }),
          ...(totalTokens !== undefined && { totalTokens }),
        }
    }
    const wire = JSON.stringify(body)
    const response = d.subscription || r.directTurn
      ? await this.retryInference(path, t.id, usageId, signal, wire, r.onOutput, onUsage,
          Object.values(t.effects).some(effect => effect.state === 'completed'))
      : await this.http(path, signal, wire, r.onOutput, onUsage)
    if (typeof response.model === 'string') r.onModel?.(response.model)
    return {
      ...this.accept(response, t),
      usage,
      providerModel: typeof response.model === 'string' ? response.model : undefined,
    }
  }
 private accept(response:any,t:ApiThread):{calls:Call[];text:string;wire:any[]}{
  const kind=this.definition.kind
  if(kind==='openai-chat'){
   const choice=response.choices?.[0],m=choice?.message
   if(choice?.finish_reason==='length')throw new ApiOutputLimitError()
   if(!m||choice.finish_reason&& !['stop','tool_calls'].includes(choice.finish_reason)||m.refusal)throw Error('Backend did not complete a usable response')
   const calls=(m.tool_calls??[]).map((c:any)=>{if(c.type!=='function')throw Error('Unsupported provider tool type');return {id:c.id,name:c.function?.name,arguments:c.function?.arguments}})
   const text=typeof m.content==='string'?m.content:typeof m.content==='object'&&Array.isArray(m.content)?m.content.filter((x:any)=>x.type==='text').map((x:any)=>x.text).join(''):''
   return {calls,text,wire:[{role:'assistant',content:m.content??null,...(m.reasoning_content!==undefined?{reasoning_content:m.reasoning_content}:{}),...(calls.length?{tool_calls:m.tool_calls}:{})}]}
  }
  if(kind==='anthropic'){
   if(response.stop_reason==='max_tokens')throw new ApiOutputLimitError()
   if(!['tool_use','end_turn'].includes(response.stop_reason)||!Array.isArray(response.content))throw Error('Backend did not complete a usable response')
   const calls=response.content.filter((x:any)=>x.type==='tool_use').map((c:any)=>({id:c.id,name:c.name,arguments:JSON.stringify(c.input)}))
   return {calls,text:response.content.filter((x:any)=>x.type==='text').map((x:any)=>x.text).join(''),wire:[{role:'assistant',content:response.content}]}
  }
  if(response.status==='incomplete'&&response.incomplete_details?.reason==='max_output_tokens')throw new ApiOutputLimitError()
  if(response.status!=='completed'||!Array.isArray(response.output))throw Error('Backend response is incomplete or failed')
  const calls:Call[]=[],wire:any[]=[],texts:string[]=[]
  for(const item of response.output){
   if(item.type==='function_call'){
    const namespace=item.namespace
    if(this.definition.subscription&&namespace!=null&&namespace!==subscriptionToolNamespace)
     throw Error('Subscription returned an unknown tool namespace')
    const qualified=typeof namespace==='string'&&namespace?{namespace}:{}
    calls.push({id:item.call_id,name:item.name,arguments:item.arguments,...qualified})
    wire.push({type:'function_call',call_id:item.call_id,name:item.name,arguments:item.arguments,...qualified})
   }
   else if(item.type==='message'){
    if(item.content?.some((c:any)=>c.type==='refusal'))throw Error('Backend refused the request')
    const content=(item.content??[]).filter((x:any)=>x.type==='output_text').map((x:any)=>({type:'output_text',text:x.text,annotations:[]}))
    const phase=item.phase==='commentary'||item.phase==='final_answer'?item.phase:undefined
    if(phase!=='commentary')texts.push(...content.map((x:any)=>x.text))
    wire.push({type:'message',role:'assistant',content,...(phase?{phase}:{})})
   }else if(item.type==='reasoning')wire.push({...item})
   else throw Error('Unsupported provider output item')
  }
  return {calls,text:texts.join(''),wire}
 }
  async run(r: ModelRequest): Promise<ModelResult> {
    if (
      r.suppliedText &&
      (r.threadId ||
        r.tools?.length ||
        r.onTool ||
        r.workerMcp ||
        r.allowNativeTools ||
        (r.role === 'router' && !r.ephemeral))
    )
      throw Error('Supplied text requires a fresh, tool-free activation')
    if (r.workerMcp)
      throw Error('API backends require explicit host tool definitions, not a native MCP bridge')
    if (r.ephemeral && r.threadId) throw Error('Ephemeral backend calls cannot resume retained threads')
    const canRecall =
      !r.ephemeral &&
      (r.role === 'router' || r.directTurn) &&
      r.managed &&
      (!r.options?.tools || r.options.tools.includes(recallSpec.name))
    if (canRecall) {
      if (r.tools?.some((t) => t.name === recallSpec.name))
        throw Error('backend_recall is reserved for retained API history')
      r = { ...r, tools: [...(r.tools ?? []), recallSpec] }
    }
    const t: ApiThread = r.threadId
      ? this.thread(r.threadId, r.cwd)
      : {
          format: 1,
          id: 'api:' + this.id + ':' + randomUUID(),
          backendId: this.id,
          kind: this.definition.kind,
          endpoint: this.definition.baseUrl.replace(/\/+$/, ''),
          model: r.model ?? this.definition.model,
          cwd: resolve(r.cwd),
          messages: [],
          turns: [],
          effects: {},
        }
    if (r.forkFromThreadId) {
      const source = this.store.get<ApiThread>('backend-thread',r.forkFromThreadId)
      if (r.threadId || !source || source.format!==t.format || source.backendId!==t.backendId ||
          source.kind!==t.kind || source.endpoint!==t.endpoint || source.model!==t.model)
        throw Error('The source conversation is unavailable for this fork')
      // Fork the persisted wire prefix. Close outstanding tool calls in the clone
      // only; the parent remains the sole executor and owner of their receipts.
      t.messages = structuredClone(source.messages)
      t.turns = structuredClone(source.turns)
      t.geminiHistoryBinding = source.geminiHistoryBinding
      t.imageOmittedThrough = source.imageOmittedThrough
      if (source.pending?.length) {
        this.appendResults(t, source.pending, source.pending.map(call => {
          const effect = source.effects[call.id]
          return effect?.state === 'completed' && effect.result
            ? effect.result : failure('Pending in the parent conversation at fork time.')
        }))
      }
      // Retain only evidence referenced by the copied transcript, including older forks.
      // No execution intent, retry state or live link to the parent's receipt crosses the fork.
      for (const message of t.messages) for (const id of resultIds(message)) {
        const effect = source.effects[id]
        if ((effect?.state === 'completed' || effect?.state === 'inherited') && effect.result) {
          t.effects[id] = { state: 'inherited', result: structuredClone(effect.result),
            ...(effect.webEvidence && { webEvidence: effect.webEvidence }) }
        }
      }
    }
    if (this.active.has(t.id)) throw Error('Backend thread already has an active writer')
    this.active.add(t.id)
    const controller = new AbortController(),
      signal = r.signal ? AbortSignal.any([controller.signal, r.signal]) : controller.signal
    const timer = this.turnTimeoutMs ? setTimeout(
      () => controller.abort(Error('Backend turn deadline exceeded')),
      this.turnTimeoutMs,
    ) : undefined
    const turn = {
        id: randomUUID(),
        status: 'inProgress',
        items: [] as any[],
        model: t.model,
        input: r.input,
        wireStart: 0,
        responseStarts: [] as number[],
      },
      queue: { text: string; onRead?: () => void }[] = []
    let instructions = r.instructions,
      repairs = 0,
      toolCalls = 0,
      acceptingInput = true
    // A successful steer is an acknowledgement that this turn can consume it.
    // Close admission in the same synchronous step as accepting the final output.
    const finishInput = () => {
      acceptingInput = false
      return {accepted: true} as const
    }
    const requireOpenInput = () => {
      signal.throwIfAborted()
      if (!acceptingInput) throw Error('This API turn no longer accepts input')
    }
    const persist = () => {
      if (!r.ephemeral) this.store.put('backend-thread', t.id, t)
    }
    const appendUser = (text: string) => t.messages.push({ role: 'user', content: text })
    try {
      signal.throwIfAborted()
      // A process may have died after a side effect and before its receipt. Never replay it.
      if (t.pending?.length) {
        const results = t.pending.map((call) => {
          const effect = t.effects[call.id]!
          return effect?.state === 'completed'
            ? effect.result!
            : failure(
                'Previous tool execution was interrupted and may have taken effect. Inspect retained jobs and external state before any explicit retry; it was not replayed.',
              )
        })
        this.appendResults(t, t.pending, results)
        delete t.pending
      }
      for (const old of t.turns)
        if (old.status === 'inProgress') {
          old.status = 'interrupted'
          if (old.harnessAudit?.status === 'running') old.harnessAudit.interruptedAt = Date.now()
        }
      turn.wireStart = t.messages.length
      t.turns.push(turn)
      appendUser(r.input)
      persist()
      r.onThread?.(t.id)
      r.onTurn?.(turn.id)
      r.onModel?.(t.model)
      r.onCapabilities?.({ mcpServers: [], disabledPlugins: [], managed: true, backend: this.describe() })
      r.onActive?.({
        interrupt: async () => {
          controller.abort(Error('Backend turn interrupted'))
        },
        steer: async (text, onRead) => {
          requireOpenInput()
          queue.push({ text, onRead })
        },
        refresh: async (text) => {
          requireOpenInput()
          instructions = text
        },
      })
      const validateOutput = ajv.compile(r.schema)
      const ledger = new HarnessTurnStore((audit) => {
        Object.assign(turn, { harnessRunId: audit.runId, harnessAudit: audit })
        persist()
      }, r.harnessTask, {mode:'model-api', save:r.onHarnessActivation, cardsChanged:r.onHarnessCardsChanged})
      let wireRequest = r
      let providerError: unknown
      let budgetError: ContextBudgetExceeded | undefined
      let presented = new Map<string, ToolResult>()
      let calls = new Map<string, Call>()
      let step = 0
      let prefixCached = false
      let imageSupport = this.definition.baseUrl===localOpenCode ? false : this.imageSupport
      const record = (call: Call, result: ToolResult) => {
        const webEvidence = r.directTurn && webEvidenceKind(result)
        t.effects[call.id] = {
          call,
          digest: hash(call.name + '\n' + call.arguments),
          state: 'completed',
          ...(webEvidence && { webEvidence, ...(prefixCached && { webPrefixCached: true }) }),
          result,
        }
        turn.items.push({
          type: 'functionCallOutput',
          callId: call.id,
          success: result.success,
          contentItems: result.contentItems,
        })
        persist()
      }
      const settle = (messages: readonly Message[]) => {
        if (!t.pending) return
        const receipts = new Map(messages.filter((m) => m.role === 'tool').map((m) => [m.callId, m.content]))
        const results = t.pending.map((call) => {
          const original = presented.get(call.id) ?? t.effects[call.id]?.result
          if (original) return original
          const content = receipts.get(call.id)
          if (content === undefined) throw Error('Missing tool receipt ' + call.id)
          const result = ledger.sdkReceipt(call, delegationReceipt(call,content,r.tools?.find(t=>t.name===call.name)?.inputSchema))
          record(call, result)
          return result
        })
        this.appendResults(t, t.pending, results)
        delete t.pending
        persist()
        if (budgetError) throw budgetError
      }
      // Direct owns these proposals in its work store. Keep the advertised names on
      // the wire and in retained history, and route only the inner registry call.
      const artifactBindings = hostArtifactBindings(r.tools)
      const tools: HarnessTool[] = (r.tools ?? []).map((spec) => ({
        name: artifactBindings.get(spec.name) ?? spec.name,
        description: spec.description,
        inputSchema: (r.directTurn && spec.name==='direct_delegate'
          ? delegationValidationSchema(spec.inputSchema) : spec.inputSchema) as JsonObject,
        effect: isParallelRead(spec.name) ? 'read' : 'write',
        execute: async (args, context) => {
          const call = calls.get(context.callId!)
          if (!call) throw Error('Missing provider call binding')
          if (!budgetError)
            try {
              checkBudget(
                { request: this.body(t, instructions, wireRequest), completedResults: [...presented.values()] },
                r.contextBudget,
                'api-wire',
                'before_tool',
                r.onBudget,
                true,
              )
            } catch (error) {
              if (!(error instanceof ContextBudgetExceeded)) throw error
              budgetError = error
            }
          context.signal.throwIfAborted()
          t.effects[call.id] = { call, digest: hash(call.name + '\n' + call.arguments), state: 'started' }
          persist()
          let result: ToolResult
          const attempt = r.workerInputState?.()
          if (queue.length) {
            result = undispatchedToolResult()
          } else if (attempt && !attempt.current) {
            result = undispatchedToolResult()
            providerError = new WorkerToolNotDispatched(attempt.attemptId, attempt.dataRevision)
          } else if (budgetError)
            result = failure('Context budget exceeded before execution; tool was not executed')
          else if (canRecall && call.name === recallSpec.name) {
            // A default-size page must advance the original cursor instead of producing another retained reference.
            const budget = Math.min(r.contextBudget?.toolReserveBytes ?? Infinity, inlineToolBytes(this.historyWindow(r).historyLimit))
            result = recall(t, args as Parameters<typeof recall>[1], budget)
          } else if (!r.onTool || call.name !== spec.name) result = failure('Tool is not in this activation capability set')
          else {
            r.onProgress?.('backend/tool/' + call.name)
            result = await r.onTool(call.name, args, call.id)
          }
          for (const item of result.contentItems) if (item.type === 'inputImage') image(item.imageUrl!)
          record(call, result)
          const reference =
            r.contextBudget && protocolBytes(result) > r.contextBudget.toolReserveBytes && r.retainToolResult
              ? receiptReference(
                  result,
                  await r.retainToolResult(call.id, result),
                  r.tools?.some((t) => t.name === 'router_read') ? 'router_read' : 'resource_read',
                )
              : undefined
          presented.set(call.id, reference ?? result)
          // Canonical multimodal results live in the host's wire history. Avoid copying
          // them into the text-only transcript or retaining private image bytes twice.
          return { callId: call.id, success: result.success }
        },
      }))
      const provider: ModelProvider = {
        id: this.id + '/' + t.model,
        step: async ({ messages, tools: offered, signal: activeSignal, reportOnly }) => {
          try {
            settle(messages)
            if (providerError) throw providerError
            const attempt = r.workerInputState?.()
            if (attempt && !attempt.current)
              throw new WorkerToolNotDispatched(attempt.attemptId, attempt.dataRevision)
            const last = messages.at(-1)
            if ((step > 0 || reportOnly) && last?.role === 'user') appendUser(last.content)
            const incoming = queue.splice(0)
            const updates=step>0 && !reportOnly && r.directTurn ? r.commandUpdates?.() : undefined
            if(updates)incoming.push({
              text:'Workspace commands finished with exit code 0. Use job_control for output if needed. Job IDs: '+JSON.stringify(updates.completed),
              onRead:updates.ack,
            })
            for (const item of incoming)
              appendUser(
                (item.onRead
                  ? 'Source input within the existing mandate: '
                  : 'Operator steering within the existing mandate: ') + item.text,
              )
            const closing = reportOnly || (r.objective && step + 1 >= this.definition.maxSteps)
            if (closing && !reportOnly) {
              const evidence=await r.objective?.closingEvidence?.()
              if(evidence)appendUser(evidence)
            }
            const request = closing ? {...r, reportOnly:true as const} : withQuestionTool(r, offered)
            wireRequest = request
            const guidance = closing ? instructions + '\n' + reportInstruction : instructions
            // Project at the wire boundary, including on recovery or fork. Tool
            // receipts and any accompanying text stay intact in local history.
            if ((typeof imageSupport === 'function' || imageSupport === false)
                && hasToolImages(t.messages, t.imageOmittedThrough)) {
              if (typeof imageSupport === 'function') imageSupport = await imageSupport()
              if (imageSupport === false) t.imageOmittedThrough = t.messages.length
            }
            const usageId = turn.id + ':' + step++
            let started = false
            let sent: ReturnType<ApiModel['body']> | undefined
            const infer = async () => {
              // Only the admitted inference counts. Budget previews and candidate projections are not requests.
              let archived=false
              const body = this.body(t, guidance, request, Infinity, ()=>{archived=true})
              sent = body
              // Native Gemini constructs its final wire envelope in the standalone provider.
              if (this.definition.kind !== 'gemini') {
                checkBudget(
                  body,
                  { maxBytes: this.definition.maxContextBytes, outputReserveBytes: 0, toolReserveBytes: 0 },
                  'api-wire',
                  'connection-input',
                )
                checkBudget(body, r.contextBudget, 'api-wire', 'request', r.onBudget)
              }
              let fitting=false
              let admitted:typeof body, requestInputTokens:number|undefined
              try {
                const fit=await this.fitDirectContext(t, request, guidance, body, activeSignal, ()=>{
                  fitting=true
                  r.onContextCompaction?.('running')
                })
                admitted=fit.body
                requestInputTokens=fit.requestInputTokens
                if (admitted !== body) {
                  checkBudget(
                    admitted,
                    { maxBytes: this.definition.maxContextBytes, outputReserveBytes: 0, toolReserveBytes: 0 },
                    'api-wire',
                    'connection-input',
                  )
                  checkBudget(admitted, r.contextBudget, 'api-wire', 'request', r.onBudget)
                }
              } catch(error) {
                if (fitting) r.onContextCompaction?.('failed')
                throw error
              }
              // Byte-based archiving is synchronous. Never invent a pending phase for it.
              if (archived || admitted !== body) r.onContextCompaction?.('completed')
              else if (fitting) r.onContextCompaction?.('unchanged')
              persist()
              if (!started) for (const item of incoming) item.onRead?.()
              r.onConfiguration?.({
                requested: r.options ?? {},
                sent: {
                  harness: 'roppo',
                  ...(r.directTurn && {harnessMode: 'model-api'}),
                  model: t.model,
                  parameters: this.parameters(),
                  ...(!this.definition.subscription && {maxOutputTokens: this.definition.maxOutputTokens}),
                  maxSteps: this.definition.maxSteps,
                  maxToolCalls: this.definition.maxToolCalls,
                  stream: !!(this.definition.subscription || r.onOutput),
                },
              })
              r.onProgress?.('backend/request')
              if (!started) r.onOutput?.({ id: usageId, type: 'start', phase: 'answer' })
              started = true
              r.onUsage?.({ id: usageId, ...(requestInputTokens !== undefined && { requestInputTokens }) })
              sent = admitted
              return this.infer(t, request, admitted, activeSignal, usageId)
            }
            r.teamAdmission?.(1,0,this.definition.maxSteps,this.definition.maxToolCalls)
            const accepted = await infer().catch(error => {
              // Some compatible endpoints publish no modalities. Only an explicit image
              // rejection can retry the same inference with text, never rerun tools.
              if (!imageInputRejected(error) || !sent || activeSignal.aborted) throw error
              const inputs = 'input' in sent ? sent.input : sent.messages
              if (!Array.isArray(inputs) || !hasToolImages(inputs)) throw error
              imageSupport = false
              t.imageOmittedThrough = t.messages.length
              persist()
              return infer()
            })
            const seen = new Set<string>()
            const usage = accepted.usage
            prefixCached = !!usage?.inputTokens && (usage.cachedInputTokens ?? 0) >= usage.inputTokens / 2
            if (closing && accepted.calls.length) throw new ObjectiveBudgetExhausted()
            if (
              r.allowPlainTextReply &&
              !accepted.calls.length &&
              accepted.text.trim() &&
              !/^\s*\{\s*"reply"/u.test(accepted.text)
            ) {
              let parsed = true
              try {
                JSON.parse(accepted.text)
              } catch {
                parsed = false
              }
              if (!parsed && validateOutput({ reply: accepted.text }))
                accepted.text = JSON.stringify({ reply: accepted.text })
            }
            r.workerInputAccepted?.()
            activeSignal.throwIfAborted()
            if (accepted.providerModel) Object.assign(turn, { providerModel: accepted.providerModel })
            if(accepted.calls.length)r.teamAdmission?.(0,accepted.calls.length,this.definition.maxSteps,this.definition.maxToolCalls)
            if ((toolCalls += accepted.calls.length) > this.definition.maxToolCalls)
              throw Error('Backend tool call budget exceeded')
            for (const call of accepted.calls) {
              if (
                typeof call.id !== 'string' ||
                !call.id ||
                typeof call.name !== 'string' ||
                typeof call.arguments !== 'string' ||
                Buffer.byteLength(call.arguments) > maxToolArgumentBytes ||
                seen.has(call.id) ||
                t.effects[call.id]
              )
                throw Error('Backend returned an invalid or repeated tool call ID')
              seen.add(call.id)
            }
            if (r.suppliedText && accepted.calls.length)
              throw Error('Unexpected tool in a text-only response')
            if (r.directTurn && accepted.calls.length && accepted.text.trim()) {
              // A final answer may share a Responses step with calls that lead to another answer.
              if (accepted.wire.some(item => item.phase === 'final_answer'))
                r.onOutput?.({ id: usageId, type: 'commit', phase: 'answer', text: accepted.text })
              else {
                r.onOutput?.({ id: usageId + ':progress', type: 'end', phase: 'commentary', text: accepted.text })
                r.onOutput?.({ id: usageId + ':tools', type: 'start', phase: 'answer' })
              }
            }
            if (r.directTurn) turn.responseStarts.push(t.messages.length)
            t.messages.push(...accepted.wire)
            turn.items.push(
              ...accepted.calls.map((c) => ({
                type: 'functionCall',
                callId: c.id,
                name: c.name,
                arguments: c.arguments,
              })),
              ...(accepted.text ? [{ type: 'agentMessage', text: accepted.text }] : []),
            )
            calls = new Map(accepted.calls.map((call) => [call.id, call]))
            presented = new Map()
            if (accepted.calls.length) {
              t.pending = accepted.calls
              try {
                checkBudget(
                  {
                    request: this.body(t, instructions, r),
                    pendingResults: accepted.calls.map((c) => ({ callId: c.id, result: 'reserved' })),
                  },
                  r.contextBudget,
                  'api-wire',
                  'before_tools',
                  r.onBudget,
                  true,
                )
              } catch (error) {
                if (!(error instanceof ContextBudgetExceeded)) throw error
                budgetError = error
              }
            } else
              checkBudget(this.body(t, instructions, r), r.contextBudget, 'api-wire', 'complete', r.onBudget)
            persist()
            return {
              text: accepted.text,
              usage: accepted.usage,
              calls: [...accepted.calls].sort(
                (a, b) => Number(b.name === 'chat_opening') - Number(a.name === 'chat_opening'),
              ).map(call => {
                if (r.directTurn && call.name === 'direct_delegate')
                  return { ...call, arguments: delegationWireArguments(call.arguments) }
                return artifactBindings.has(call.name) ? { ...call, name: artifactBindings.get(call.name)! } : call
              }),
            }
          } catch (error) {
            providerError = error
            throw error
          }
        },
      }
      const run = await runHarness({
        objective: r.objective && {closingEvidence:r.objective.closingEvidence,admit(id) {
          try { return r.objective!.admit(id) } catch (error) { providerError=error; throw error }
        }},
        // The API adapter owns provider-native history and compacts the actual wire body above.
        contextBytes: 0,
        // This adapter publishes native stream events and owns retries over its mutable wire history.
        modelRetry: { maxAttempts: 1 },
        // User questions surface as cards in the chat; only turns bound to a chat run can show them.
        // Tool approvals stay with the host permission system, which already gates write tools.
        questions: questionPolicy(r),
        provider,
        tools,
        store: ledger,
        requestId: turn.id,
        principal: JSON.stringify(r.principal ?? { role: r.role ?? 'worker' }),
        scopeKey: t.id,
        prompt: turn.id,
        signal,
        limits: {
          maxSteps: this.definition.maxSteps,
          maxToolCalls: this.definition.maxToolCalls,
          concurrency: toolParallelism,
          maxInputBytes: maxWireBytes,
        },
        maxOutputRepairs: 10,
        acceptOutput: async (text) => {
          if (queue.length)
            return { accepted: false, feedback: 'Consider the latest steering before finishing.' }
          if (r.directTurn) return finishInput()
          let value: unknown, parseError: string | undefined
          try {
            value = JSON.parse(
              r.suppliedText ? text.trim().replace(/^`{3}(?:json)?\s*([\s\S]+?)\s*`{3}$/iu, '$1') : text,
            )
          } catch (error) {
            parseError = (error as SyntaxError).message
          }
          if (
            validateOutput(value) ||
            (r.suppliedText &&
              (r.schema.type !== 'object' || repairs > 0 || step >= this.definition.maxSteps))
          )
            return finishInput()
          if (++repairs > 2 || step >= this.definition.maxSteps) {
            providerError = new ApiFailure('model_reply_invalid')
            throw providerError
          }
          return {
            accepted: false,
            feedback:
              'Invalid final output: ' +
              (parseError ?? ajv.errorsText(validateOutput.errors)) +
              '. Inside JSON strings, escape line breaks as \\n. Return only one valid JSON object matching the supplied schema. Correct the reply only; do not repeat completed tools.\n' +
              JSON.stringify(r.schema),
          }
        },
      })
      if (run.status !== 'completed')
        throw providerError ?? budgetError ?? new Error(run.output ?? 'Harness turn failed')
      turn.status = 'completed'
      persist()
      const text = run.output!
      return {
        threadId: t.id,
        turnId: turn.id,
        text: r.directTurn ? text : r.suppliedText ? text.trim() : JSON.stringify(JSON.parse(text)),
      }
    } catch (error) {
      turn.status = signal.aborted ? 'interrupted' : 'failed'
      turn.items.push({ type: 'error', text: signal.aborted ? 'Backend turn interrupted' : String(error) })
      persist()
      throw error
    } finally {
      acceptingInput = false
      clearTimeout(timer)
      this.active.delete(t.id)
    }
  }

}
