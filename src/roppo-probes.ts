import {randomUUID} from 'node:crypto'
import {ConnectorManager,createToolSchemaCompiler,runToolProgram,type Json,type JsonObject} from '#roppo-harness'
import type {Runtime} from './runtime.ts'
import {stableDigest} from './sources.ts'
import {maxWireBytes} from './execution-limits.ts'
import {z} from 'zod'

export const filterFields={
  intervalSeconds:z.number().int().min(2).max(86400).optional(),
  select:z.string().trim().min(1).max(12000).optional().describe('Optional pure JavaScript body. Return a stable JSON value from value (file text or connected app read result). Example: return value.items.map(x=>[x.id,x.state])'),
}
export const appWatch=z.object({
  connection:z.string().min(1).max(150),
  tool:z.string().min(1).max(160),
  arguments:z.record(z.string(),z.unknown()),
  ...filterFields,
}).strict()
export type AppWatch=z.infer<typeof appWatch>
const compile=createToolSchemaCompiler()
const changed=()=>new Error('Observation requires an available read action on the original connected account.')

/** Only replay the exact pinned read. There is no model session, credential or
 * connector access inside the optional projection program. */
export function bindRead(host:Runtime,principal:string,input:AppWatch){
  const grant=host.connectedApps.settings(principal).bindings.find(b=>b.id===input.connection)
  const active=grant&&host.connectedApps.open(principal,grant)
  if(!active||!grant||!active.isCurrent())throw changed()
  const {provider,signal,isCurrent}=active
  const action=provider.tools.find(t=>t.name===input.tool)
  if(!action||action.effect!=='read'||provider.liveViews?.[input.tool])throw changed()
  if(Buffer.byteLength(JSON.stringify(input.arguments))>maxWireBytes||!compile(action.inputSchema)(input.arguments))
    throw Error('Supply fixed arguments matching the selected read tool schema.')
  const revision=stableDigest([grant.generation,provider.revision,action.name,action.inputSchema])
  return {revision,async read(){
    const manager=new ConnectorManager()
    manager.register({...provider,revision,isCurrent})
    const scope=manager.bind(principal,[{connection:provider.id,tool:input.tool,where:input.arguments as JsonObject}])
    const id='observation:'+randomUUID()
    const stop=AbortSignal.any([signal,AbortSignal.timeout(15000)])
    const result=await scope.tools[0]!.execute(input.arguments as JsonObject,{
      principal,runId:id,taskId:id,callId:id,operationId:id,signal:stop,
    })
    stop.throwIfAborted()
    scope.assertCurrent()
    return result
  }}
}

export async function projectedHash(value:Json,select?:string){
  if(!select)return stableDigest(value)
  if(Buffer.byteLength(JSON.stringify(value))>1024*1024)throw Error('Project a smaller source or use a paged read.')
  let read=false
  const projected=await runToolProgram(
    'const value=await tools.sample({});const result=await(async()=>{\n'+select+'\n})();if(result===undefined)throw Error();return result',
    {names:['sample'],signal:AbortSignal.timeout(2500),outputBytes:1024*1024,async invoke(){
      if(read)throw Error('Input already provided')
      read=true
      return value
    }})
  return stableDigest(projected)
}
