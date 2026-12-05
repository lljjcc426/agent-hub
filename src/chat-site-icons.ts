import {get} from 'node:https'
import {publicAddress,resolveHostAddresses} from './webhook-protocol.ts'
import {siteHostname} from './tool-sites.ts'

type Icon = {type:string; bytes:Buffer}
const cache=new Map<string,{until:number; icon:Promise<Icon|undefined>}>()
const maxBytes=96*1024

async function load(host:string):Promise<Icon|undefined> {
  const signal=AbortSignal.timeout(3000)
  const addresses=await resolveHostAddresses(host,signal)
  if(signal.aborted||!addresses.length||addresses.some(a=>!publicAddress(a.address)))return
  const pinned=addresses[0]!
  return new Promise((resolve,reject)=>{
    const request=get({hostname:host,path:'/favicon.ico',agent:false,signal,
      lookup:(_host,options,cb)=>options.all?cb(null,[pinned]):cb(null,pinned.address,pinned.family)},response=>{
      if(response.statusCode!==200){response.destroy();resolve(undefined);return}
      let size=0
      const parts:Buffer[]=[]
      response.on('error',reject)
      response.on('data',(part:Buffer)=>{
        size+=part.length
        if(size>maxBytes){response.destroy();resolve(undefined);return}
        parts.push(part)
      })
      response.on('end',()=>{
        const bytes=Buffer.concat(parts)
        const type=bytes.subarray(0,4).equals(Buffer.from([0,0,1,0]))?'image/x-icon':
          bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':undefined
        resolve(type?{type,bytes}:undefined)
      })
    })
    request.on('error',reject)
  })
}

export function siteIcon(host:string, allowFetch:boolean) {
  if(siteHostname(host)!==host)return
  const saved=cache.get(host),now=Date.now()
  if(saved && now<saved.until)return saved.icon
  if(!allowFetch)return
  cache.delete(host)
  if(cache.size>=128)cache.delete(cache.keys().next().value!)
  const icon=load(host).catch(()=>undefined)
  cache.set(host,{until:now+600_000,icon})
  return icon
}
