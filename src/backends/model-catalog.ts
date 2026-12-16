import {contextWindowSize} from '../usage-contract.ts'
import {modelWindowSchema,type ApiDefinition} from '../backend-config.ts'
import {localOpenCode,openCodeCatalogPath,openCodeModels} from './opencode.ts'
import {localOpenCodeCatalog} from './opencode-local.ts'
import {apiHeaders} from './api-request.ts'

export type CatalogEndpoint = Pick<ApiDefinition,'kind'|'baseUrl'|'apiKeyEnv'|'headers'|'headerEnv'>
const maxModels=1000

export function catalogModelWindow(rows:unknown[],model:string,options?:{allowContextOnly:boolean}){
  const row=catalogRecord(rows.find(row=>catalogIds(row).includes(model)))
  if(!row)return
  const limit=catalogRecord(row.limit),provider=catalogRecord(row.top_provider)
  const context=contextWindowSize(row.context_window??row.context_length??row.inputTokenLimit??limit?.context)
  if(context===null)return
  const output=row.max_output_tokens??row.outputTokenLimit??provider?.max_completion_tokens??limit?.output
  // Display-only metadata never supplies an output allowance for execution.
  if(output===undefined&&options?.allowContextOnly)return {context,output:undefined}
  const parsed=modelWindowSchema.safeParse({context,output})
  if(parsed.success)return parsed.data
}

function inputModalities(entry:Record<string,unknown>|undefined) {
  return entry?.input_modalities??catalogRecord(entry?.architecture)?.input_modalities
    ??catalogRecord(entry?.inference_metadata)?.request_modality
}

/** Only an explicit input declaration can rule out images. Unknown models may still accept them. */
export function catalogModelImages(rows:unknown[],model:string):boolean|undefined {
  const input=inputModalities(catalogRecord(rows.find(item=>catalogIds(item).includes(model))))
  if(!Array.isArray(input)||!input.length||!input.every(value=>typeof value==='string'&&value.trim()))return
  return input.some(value=>value.trim().toLowerCase()==='image')
}

/** The account catalog describes the model exposed by this subscription. */
export function subscriptionModelMetadata(rows:unknown[],model:string) {
  const row=catalogRecord(rows.find(item=>catalogIds(item).includes(model)))
  const context=row?.context_window
  return {
    context:contextWindowSize(context)??undefined,
    images:catalogModelImages(rows,model),
  }
}

export function catalogRecord(value:unknown):Record<string,unknown>|undefined {
  return value && typeof value==='object' && !Array.isArray(value) ? value as Record<string,unknown> : undefined
}

export function catalogRows(body:unknown):unknown[]|undefined {
  const envelope=catalogRecord(body), data=envelope?.data
  const rows=Array.isArray(data)?data:envelope?.models??catalogRecord(data)?.models??catalogRecord(envelope?.output)?.models
  return Array.isArray(rows)?rows:undefined
}

export function catalogIds(row:unknown):string[] {
  const item=catalogRecord(row)
  return (typeof row==='string'?[row]:[item?.model,item?.id,item?.slug,typeof item?.name==='string'&&item.name.startsWith('models/')?item.name.slice(7):undefined])
    .filter((id):id is string=>typeof id==='string'&&id.trim().length>0&&id.length<=300)
}

export async function catalogJson(url:string,headers:Record<string,string>,signal=AbortSignal.timeout(5_000)):Promise<unknown> {
  const response=await fetch(url,{headers,signal,redirect:'error'})
  if(!response.ok)throw Error('Model catalog unavailable (HTTP '+response.status+')')
  const text=await response.text()
  if(text.length>2_000_000)throw Error('Model catalog is too large')
  return JSON.parse(text)
}

function catalogRequest(endpoint:CatalogEndpoint) {
  const url=new URL(endpoint.baseUrl), path=url.pathname.replace(/\/+$/,'')
  const openCodePath=openCodeCatalogPath(url)
  url.pathname=openCodePath??path+'/models'
  let kind=endpoint.kind, paginated=false
  if(url.origin==='https://api.anthropic.com'&&path==='/v1'&&kind==='anthropic') {
    url.searchParams.set('limit',String(maxModels))
  } else if(['https://openrouter.ai','https://eu.openrouter.ai'].includes(url.origin)&&path==='/api/v1'&&kind!=='anthropic') {
    url.pathname=path+'/models/user'
  } else if(url.origin==='https://api.x.ai'&&path==='/v1'&&kind!=='anthropic') {
    url.pathname=path+'/language-models'
  } else if(url.protocol==='https:'&&['/compatible-mode/v1','/apps/anthropic'].includes(path)&&
    (url.hostname.endsWith('.maas.aliyuncs.com')||url.hostname==='dashscope-us.aliyuncs.com')) {
    url.pathname='/api/v1/models'
    url.searchParams.set('capabilities','TG')
    url.searchParams.set('page_size','100')
    url.searchParams.set('page_no','1')
    kind='openai-chat'
    paginated=true
  } else if(url.origin==='https://api.deepseek.com'&&path==='/anthropic'&&kind==='anthropic') {
    url.pathname='/models'
    kind='openai-chat'
  }
  return {url,kind,paginated,openCodePath}
}

export async function apiModelCatalog(endpoint:CatalogEndpoint,credential?:string,timeoutMs=5_000) {
  if(endpoint.baseUrl===localOpenCode)return localOpenCodeCatalog(AbortSignal.timeout(timeoutMs))
  const {url,kind,paginated,openCodePath}=catalogRequest(endpoint)
  const headers=apiHeaders({...endpoint,kind},credential), signal=AbortSignal.timeout(timeoutMs)
  if(kind==='gemini')url.searchParams.set('pageSize',String(maxModels))
  const first=await catalogJson(url.href,headers,signal).catch(error=>{
    // Retry a dropped OpenCode catalog GET once within the same deadline. Never replay an HTTP rejection.
    const code=error instanceof TypeError?catalogRecord(error.cause)?.code:undefined
    if(!openCodePath||signal.aborted||(code!=='ECONNRESET'&&code!=='UND_ERR_SOCKET'))throw error
    return catalogJson(url.href,headers,signal)
  })
  const rows=catalogRows(first)
  if(!rows)throw Error('Invalid model catalog')
  if(openCodePath)return openCodeModels(rows,openCodePath.includes('/go/'))
  if(kind==='gemini'){
    const result=rows.slice(0,maxModels),seen=new Set<string>()
    let token=catalogRecord(first)?.nextPageToken
    while(typeof token==='string'&&token&&result.length<maxModels){
      if(seen.has(token))throw Error('Model catalog returned a repeated page token')
      seen.add(token)
      url.searchParams.set('pageToken',token)
      const page=await catalogJson(url.href,headers,signal),entries=catalogRows(page)
      if(!entries)throw Error('Invalid model catalog page')
      if(!entries.length)break
      result.push(...entries.slice(0,maxModels-result.length))
      token=catalogRecord(page)?.nextPageToken
    }
    return result
  }
  if(!paginated)return rows
  const output=catalogRecord(catalogRecord(first)?.output)
  const total=output?.total, size=output?.page_size
  if(typeof total!=='number'||typeof size!=='number'||!Number.isSafeInteger(total)||!Number.isSafeInteger(size)||size<1)return rows
  const result=[...rows]
  const pages=Math.ceil(Math.min(total,maxModels)/size)
  for(let page=2;page<=pages;page++){
    url.searchParams.set('page_no',String(page))
    const entries=catalogRows(await catalogJson(url.href,headers,signal))
    if(!entries)throw Error('Invalid model catalog page')
    if(!entries.length)break
    result.push(...entries)
  }
  return result
}

const endpoints:Record<ApiDefinition['kind'],string>={
  'openai-chat':'chat_completions','openai-responses':'responses',anthropic:'anthropic_messages',gemini:'generate_content',
}
const knownEndpoints=new Set(Object.values(endpoints))
const openAiNonChat=/^(?:gpt-image-|chatgpt-image-|dall-e-|text-embedding-|text-search-|whisper-|tts-|omni-moderation-|text-moderation-|sora-)/
const geminiNonChat=/^(?:gemini-embedding-|text-embedding-|imagen-|veo-|lyria-|aqa$)/
const excludesText=(modalities:unknown)=>Array.isArray(modalities)&&!modalities.some(value=>typeof value==='string'&&value.toLowerCase()==='text')

/** Catalogs omit capability fields on some services. Filter explicit mismatches and official non-chat model families. */
export function selectableModelIds(rows:unknown[],endpoint?:Pick<CatalogEndpoint,'baseUrl'|'kind'>) {
  const origin=endpoint&&new URL(endpoint.baseUrl).origin
  const expected=endpoint&&endpoints[endpoint.kind]
  const models=new Set<string>()
  for(const row of rows) {
    const entry=catalogRecord(row), id=catalogIds(row)[0]
    if(!id||entry?.hidden===true||entry?.active===false||entry?.lifecycle==='retired')continue
    if(endpoint?.kind==='gemini'&&Array.isArray(entry?.supportedGenerationMethods)&&!entry.supportedGenerationMethods.includes('generateContent'))continue
    const capabilities=catalogRecord(entry?.capabilities)
    if(expected==='chat_completions'&&capabilities?.completion_chat===false)continue
    const architecture=catalogRecord(entry?.architecture), inference=catalogRecord(entry?.inference_metadata)
    const input=inputModalities(entry)
    const output=entry?.output_modalities??architecture?.output_modalities??inference?.response_modality
    if(excludesText(input)||excludesText(output))continue
    const offered=entry?.supported_endpoints
    if(expected&&Array.isArray(offered)&&offered.some(value=>knownEndpoints.has(value))&&!offered.includes(expected))continue
    if(origin==='https://api.openai.com'&&openAiNonChat.test(id))continue
    if(origin==='https://generativelanguage.googleapis.com'&&geminiNonChat.test(id))continue
    if(origin==='https://api.groq.com'&&id.startsWith('whisper-'))continue
    models.add(id)
    if(models.size===maxModels)break
  }
  return [...models]
}
