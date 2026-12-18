import type { Runtime } from './runtime.ts'
import type { WorkOwner } from './work.ts'
import type { DirectConnectors } from './direct-connectors.ts'
import type { ProductConnectorReceipt } from './connector-records.ts'
import { presentMcpReceipt } from './direct-mcp.ts'
import { stableDigest } from './sources.ts'

// A connector may already have committed the provider response when the host lost
// its permission receipt. Only read that original response. Never call the write tool.
export async function reconcileTeamReceipts(host:Runtime,connectors:DirectConnectors,owner:WorkOwner,signal:AbortSignal){
  for(const action of host.permissions.teamEffects(owner.assignmentId)){
    const key=action.connectorReceiptId
    if(action.phase!=='uncertain' || !key || action.tool!=='connector_tool_call')continue
    const row=host.store.get<ProductConnectorReceipt>('tool-receipt',key)
    if(!row || row.id!==key || row.state!=='complete' || row.ticketId!==owner.ticketId ||
        row.agentId!==action.actor.agentId || row.connection!==action.args.connection || row.tool!==action.args.tool ||
        !row.revision || row.revision!==action.facts.version || host.memory.cleanup.blocked('tool-receipt',key,row))continue
    const {connection,tool,revision}=row
    try{
      if(connection.startsWith('app:')){
        const result=row.result as {value?:unknown;resource?:string}|undefined
        if(!result || !Object.hasOwn(result,'value') ||
            row.fingerprint!==stableDigest([connection,tool,revision,action.args.arguments]))continue
        await connectors.assertAccess({connection,tool,revision,resource:result.resource},false)
      }else{
        const target=await connectors.mcp.prepare(connection,tool,signal)
        if(!target.session.isCurrent() || target.revision!==revision || !presentMcpReceipt(row).success ||
            row.fingerprint!==stableDigest([connection,target.config,tool,action.args.arguments,...(target.env?[target.env]:[])]))continue
      }
    }catch{
      signal.throwIfAborted()
      continue
    }
    signal.throwIfAborted()
    host.store.atomic(()=>{
      const current=host.store.get<ProductConnectorReceipt>('tool-receipt',key)
      if(!current || stableDigest(current)!==stableDigest(row) || host.memory.cleanup.blocked('tool-receipt',key,current))return
      // Retain only a reference. A previous assistant's raw tool output is not a new grant.
      host.permissions.confirmEffect(action.id,{success:true,contentItems:[{type:'inputText',
        text:JSON.stringify({status:'completed',receipt:key})}]})
    })
  }
}
