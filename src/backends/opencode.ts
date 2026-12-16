// An identity, not an HTTP endpoint. Never persist the service's temporary port or password.
export const localOpenCode = 'opencode://local'

export function openCodeCatalogPath(url:URL) {
  if(url.origin!=='https://opencode.ai')return
  const match=/^\/inference(\/go)?\/openai\/v1\/*$/.exec(url.pathname)
  return match?'/inference'+(match[1]??'')+'/v1/models':undefined
}

type Model = {
  id?:string;type?:string;modalities?:{input?:unknown;output?:unknown}
  capabilities?:{reasoning?:{effort?:unknown}}
  cost?:{text?:{input?:{price?:number};output?:{price?:number}}}
}

export function openCodeModels(rows:unknown[],go:boolean) {
  return rows.flatMap(raw=>{
    const row=raw as Model|null
    if(!row||typeof row.id!=='string'||(row.type&&row.type!=='chat'))return []
    // Free-tier models are exclusive to the OpenCode client. Go has its own entitlement.
    const cost=row.cost?.text
    if(!go&&(row.id.endsWith('-free')||cost?.input?.price===0&&cost.output?.price===0))return []
    const input=row.modalities?.input
    return [{...row,input_modalities:Array.isArray(input)?input.map(v=>typeof v==='string'&&v.startsWith('image/')?'image':v):undefined,
      output_modalities:row.modalities?.output,supported_reasoning_efforts:row.capabilities?.reasoning?.effort}]
  })
}
