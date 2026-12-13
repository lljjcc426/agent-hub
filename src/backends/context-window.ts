import {contextWindowSize, type ContextWindowSource} from '../usage-contract.ts'
import {catalogIds, catalogRecord, type CatalogEndpoint} from './model-catalog.ts'

type Row = Record<string, unknown>
export type DisplayWindow = {capacity:number; capacitySource:ContextWindowSource}
type WindowAdapter = {
  endpoint: CatalogEndpoint
  read: (row:Row) => DisplayWindow | undefined
}

function reading(context:unknown, capacitySource:ContextWindowSource, output?:unknown):DisplayWindow | undefined {
  const capacity=contextWindowSize(context)
  if (capacity===null) return
  if (output!=null && (contextWindowSize(output)===null || Number(output)>=capacity)) return
  return {capacity,capacitySource}
}

function museCode(row:Row) {
  const metadata=catalogRecord(catalogRecord(row.metadata)?.['muse-code'])
  const limit=catalogRecord(metadata?.limit)
  return reading(limit?.context,'muse-code',limit?.output)
}

// Standard catalogs use the provider-specific routes and pagination from model-catalog.
// A limit on input alone is useful for the meter, but is not a combined token budget.
function standard(row:Row) {
  const limit=catalogRecord(row.limit), info=catalogRecord(row.model_info)
  const context=row.context_window ?? row.context_length ?? limit?.context ?? info?.context_window
    ?? row.context_window_tokens ?? row.max_model_len
  if (context!=null) return reading(context,'catalog',row.max_output_tokens ?? limit?.output)
  return reading(row.inputTokenLimit ?? row.max_input_tokens ?? info?.max_input_tokens,'input-limit')
}

/** Only change catalog paths on the exact provider origin and API base. A proxy
 * may expose the same model ID with a different window or credential scope. */
function adapters(endpoint:CatalogEndpoint):WindowAdapter[] {
  const url=new URL(endpoint.baseUrl), path=url.pathname.replace(/\/+$/,'')
  const fallback={endpoint,read:standard}
  if (url.origin==='https://api.meta.ai' && path==='/v1' && endpoint.kind!=='gemini') {
    return [
      {endpoint:{...endpoint,kind:'openai-chat',baseUrl:url.origin+'/muse-code'},read:museCode},
      fallback,
    ]
  }
  if (url.origin==='https://generativelanguage.googleapis.com' && path==='/v1beta/openai' && endpoint.kind==='openai-chat') {
    return [
      {endpoint:{...endpoint,kind:'gemini',baseUrl:url.origin+'/v1beta'},read:standard},
      fallback,
    ]
  }
  return [fallback]
}

/** A live, read-only supplement. No model name defaults or guessed output allowances. */
export async function discoverDisplayWindow(
  endpoint:CatalogEndpoint, model:string, load:(target:CatalogEndpoint)=>Promise<unknown[]>,
):Promise<DisplayWindow|undefined> {
  for (const adapter of adapters(endpoint)) {
    const rows=await load(adapter.endpoint).catch(()=>[])
    const row=catalogRecord(rows.find(item=>catalogIds(item).includes(model)))
    const result=row && adapter.read(row)
    if (result) return result
  }
}
