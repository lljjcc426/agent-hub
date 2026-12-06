import {get} from 'node:https'
import {parse} from 'parse5'
import {publicAddress,resolveHostAddresses} from './webhook-protocol.ts'
import {siteHostname} from './tool-sites.ts'

type Icon = {type:string; bytes:Buffer}
type Address = {address:string;family:number}
const cache=new Map<string,{until:number; icon:Promise<Icon|undefined>}>()
const maxBytes=96*1024
const dnsResolvers=['https://cloudflare-dns.com/dns-query','https://dns.google/resolve']

async function iconAddress(host:string,signal:AbortSignal) {
  const addresses=await resolveHostAddresses(host,signal)
  if(addresses.length && addresses.every(a=>publicAddress(a.address)))return addresses[0]
  // Local proxy DNS can return synthetic benchmarking addresses for public names.
  // Resolve those names independently and still pin the image connection to a public address.
  if(!addresses.length || !addresses.every(a=>a.family===4 && /^198\.(?:18|19)\./.test(a.address)))return
  const pending=new AbortController()
  const dnsSignal=AbortSignal.any([signal,pending.signal,AbortSignal.timeout(3500)])
  try{
    return await Promise.any(dnsResolvers.map(async resolver=>{
      const url=new URL(resolver)
      url.searchParams.set('name',host)
      url.searchParams.set('type','A')
      const response=await fetch(url,{headers:{accept:'application/dns-json'},redirect:'error',signal:dnsSignal})
      if(!response.ok){await response.body?.cancel();throw Error('Public DNS request failed')}
      const result=await response.json() as {Status?:number;Answer?:{type:number;data:string}[]}
      const rows=(result.Answer??[]).filter(row=>row.type===1)
      if(result.Status!==0 || !rows.length || !rows.every(row=>publicAddress(row.data)))throw Error('No public DNS answer')
      return {address:rows[0]!.data,family:4}
    }))
  }catch{return}finally{pending.abort()}
}

function readSite(host:string,path:string,pinned:Address,signal:AbortSignal,limit:number) {
  return new Promise<Icon|undefined>((resolve,reject)=>{
    const request=get({hostname:host,path,agent:false,signal,
      lookup:(_host,options,cb)=>options.all?cb(null,[pinned]):cb(null,pinned.address,pinned.family)},response=>{
      if(response.statusCode!==200){response.destroy();resolve(undefined);return}
      let size=0
      const parts:Buffer[]=[]
      response.on('error',reject)
      response.on('data',(part:Buffer)=>{
        size+=part.length
        if(size>limit){response.destroy();resolve(undefined);return}
        parts.push(part)
      })
      response.on('end',()=>resolve({bytes:Buffer.concat(parts),type:response.headers['content-type']??''}))
    })
    request.on('error',reject)
  })
}

function image(value:Icon|undefined) {
  const bytes=value?.bytes
  if(!bytes)return
  const type=bytes.subarray(0,4).equals(Buffer.from([0,0,1,0]))?'image/x-icon':
    bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':undefined
  if(type)return {type,bytes}
}

function declaredIcon(home:Icon|undefined,host:string) {
  if(!home?.type.toLowerCase().includes('text/html'))return
  const doc=parse(new TextDecoder().decode(home.bytes))
  const html=doc.childNodes.find(node=>'tagName' in node && node.tagName==='html')
  const head=html && 'childNodes' in html && html.childNodes.find(node=>'tagName' in node && node.tagName==='head')
  if(!head || !('childNodes' in head))return
  const origin=new URL('https://'+host)
  for(const node of head.childNodes){
    if(!('tagName' in node) || node.tagName!=='link' ||
       !node.attrs.find(attr=>attr.name==='rel')?.value.toLowerCase().split(/\s+/).includes('icon'))continue
    const href=node.attrs.find(attr=>attr.name==='href')?.value
    if(!href)continue
    try{
      const url=new URL(href,origin)
      if(url.origin===origin.origin && !url.username && !url.password && url.pathname!=='/favicon.ico')
        return url.pathname+url.search
    }catch{ /* This link does not identify an image on the same origin. */ }
  }
}

async function load(host:string):Promise<Icon|undefined> {
  const signal=AbortSignal.timeout(9000)
  const pinned=await iconAddress(host,signal)
  if(signal.aborted||!pinned)return
  const primary=image(await readSite(host,'/favicon.ico',pinned,signal,maxBytes))
  if(primary)return primary
  const href=declaredIcon(await readSite(host,'/',pinned,signal,192*1024),host)
  if(href)return image(await readSite(host,href,pinned,signal,maxBytes))
}

export function siteIcon(host:string, allowFetch:boolean) {
  if(siteHostname(host)!==host)return
  const saved=cache.get(host),now=Date.now()
  if(saved && now<saved.until)return saved.icon
  if(!allowFetch)return
  cache.delete(host)
  if(cache.size>=128)cache.delete(cache.keys().next().value!)
  const entry={until:Infinity,icon:load(host).catch(()=>undefined)}
  cache.set(host,entry)
  void entry.icon.then(value=>{entry.until=Date.now()+(value?600_000:60_000)})
  return entry.icon
}
