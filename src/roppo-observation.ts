import {createHash} from 'node:crypto'
import {lstat,readdir,realpath} from 'node:fs/promises'
import {dirname,isAbsolute,join,matchesGlob,resolve} from 'node:path'
import {z} from 'zod'
import {appWatch,bindRead,filterFields,projectedHash} from './roppo-probes.ts'
import {localMutationTarget,openLocalFile} from './local-files.ts'
import {visibleWorkbenchPath,withinWorkspace} from './chat-workbench-files.ts'
import {isHostPrivateFile} from './private-files.ts'
import {stableDigest} from './sources.ts'

export const watchInput=z.object({
  path:z.string().min(1).max(4096).describe('A user-authorized absolute file or folder, or a path relative to your workspace.'),
  include:z.string().min(1).max(240).optional().describe('Optional glob relative to the directory, e.g. **/*.csv'),
  recursive:z.boolean().optional(),
  ...filterFields,
}).strict()
export const watchesInput=z.array(z.union([watchInput,appWatch])).max(32)
export type WatchInput=z.infer<typeof watchesInput>[number]
type Snapshot=Record<string,string>
type SampleCache={
  files:Map<string,{identity:string;digest:string}>
  apps:Map<number,{when:number;digest:string}>
  now:number
}
export type Observation={
  inputs:WatchInput[]
  epoch?:number
  workspace:string
  bindings?:string[]
  snapshot:Snapshot
  checkedAt:number
  unavailableSince?:number
  pending?:{at:number;changed:string[];removed:string[];total:number}
}
export type ObserverAccess={reads:ReturnType<typeof bindRead>[];workspace:string;stateDir:string;allowed:(tool:string)=>boolean;requests:string[]}
const denied=()=>new Error('Use a readable path supplied by the owner or a relative path inside the current workspace.')
const maxFiles=4096
const maxBytes=256*1024*1024
const maxEntries=16384
function selected(path:string,{workspace,requests}:ObserverAccess){
  if(/[\x00-\x1f\x7f]/u.test(path)||path.split('/').includes('..'))throw denied()
  const target=resolve(workspace,path)
  if(!isAbsolute(path)&&target!==workspace&&!visibleWorkbenchPath(path))throw denied()
  if(target===workspace||withinWorkspace(workspace,target))return target
  // A path in an observed document is not a grant. Match the complete path or an
  // explicitly supplied parent, never a prefix of another file name.
  for(let dir=target;dir!==dirname(dir);dir=dirname(dir)){
    if(requests.some(s=>s.split(dir).some((t,i,parts)=>i>0&&
      !/[a-zA-Z0-9_/.~-]$/u.test(parts[i-1]!)&&(!t||/^[\s"'，。；：、！？）》】\])`,:;!?]/u.test(t)))))return target
  }
  throw denied()
}
async function canonical(path:string,access:ObserverAccess){
  const actual=await localMutationTarget(access.stateDir,path,true,access.workspace)
  if(actual!==path||isHostPrivateFile(path))throw denied()
  return actual
}
export async function capture(inputs:WatchInput[],access:ObserverAccess,cache?:SampleCache):Promise<Snapshot>{
  if(inputs.some(i=>'path' in i)&&!access.allowed('direct_read'))throw denied()
  const result:Snapshot=Object.create(null)
  const seen=new Set<string>()
  let entries=0,bytes=0
  async function file(path:string,select?:string){
    // A directory and a specific file can overlap. Deduplicate identical reads
    // and combine distinct projections into one stable change for that path.
    const key=select?path+'\0'+stableDigest(select):path
    if(seen.has(key))return
    seen.add(key)
    if(seen.size>maxFiles)throw Error('Observation too broad. Use a narrower folder or include glob.')
    const opened=await openLocalFile(access.stateDir,path,access.workspace)
    try{
      if(opened.path!==path||opened.links!==1n)throw denied()
      bytes+=opened.size
      if(bytes>maxBytes)throw Error('Observed data too large. Narrow the selection or use a manifest.')
      // Reuse the digest only for unchanged open files in this goal revision.
      // On restart, preview and before delivery always re-read the bytes.
      const stat=cache&&await opened.handle.stat({bigint:true})
      const identity=stat?[stat.dev,stat.ino,stat.ctimeNs,stat.mtimeNs,stat.size].join('/'):''
      const previous=cache?.files.get(key)
      const record=(digest:string)=>{
        result[path]=result[path]?stableDigest([result[path],digest]):digest
        cache?.files.set(key,{identity,digest})
      }
      if(previous?.identity===identity){
        await opened.verify()
        record(previous.digest)
        return
      }
      if(select){
        if(opened.size>1024*1024)throw Error('Select a smaller file for a custom script.')
        const text=await opened.handle.readFile('utf8')
        await opened.verify()
        record(await projectedHash(text,select))
      }else{
        const hash=createHash('sha256')
        for await(const chunk of opened.handle.createReadStream({autoClose:false,end:opened.size}))hash.update(chunk)
        await opened.verify()
        record(hash.digest('hex'))
      }
    }finally{await opened.handle.close()}
  }
  async function directory(root:string,relative:string,input:z.infer<typeof watchInput>){
    if(!access.allowed('direct_list'))throw denied()
    const path=join(root,relative)
    await canonical(path,access)
    const names=await readdir(path,{withFileTypes:true})
    if((entries+=names.length)>maxEntries)throw Error('Observation too broad. Choose a narrower folder.')
    for(const entry of names){
      const name=join(relative,entry.name),child=join(path,entry.name)
      if(!visibleWorkbenchPath(name)||isHostPrivateFile(child))continue
      if(entry.isDirectory()&&input.recursive)await directory(root,name,input)
      if(entry.isFile()&&(!input.include||matchesGlob(name,input.include)))await file(child,input.select)
    }
    if(await realpath(path)!==path)throw denied()
  }
  let appIndex=0
  for(const input of inputs){
    if('connection' in input){
      const ref=access.reads[appIndex++]!
      const key=input.connection+'/'+input.tool+'#'+appIndex
      const previous=cache?.apps.get(appIndex)
      if(cache&&previous&&cache.now-previous.when<(input.intervalSeconds??60)*1000){
        result[key]=previous.digest
      }else{
        const value=await ref.read()
        result[key]=await projectedHash(value,input.select)
        if(cache)cache.apps.set(appIndex,{when:cache.now,digest:result[key]})
      }
      continue
    }
    const path=selected(input.path,access)
    const info=await lstat(path).catch((e:NodeJS.ErrnoException)=>{if(e.code!=='ENOENT')throw e})
    if(!info){
      // A named file can be missing before it arrives. A missing watch root
      // (including a disconnected volume) is never proof that its data vanished.
      if(input.include||input.recursive)throw Error('Directory unavailable')
      await canonical(dirname(path),access)
      if(isHostPrivateFile(path))throw denied()
      result[path]='absent'
    }else if(info.isDirectory()){
      await directory(path,'',input)
      result[path]='directory'
    }else if(info.isFile()){
      await canonical(path,access)
      await file(path,input.select)
    }else throw denied()
  }
  if(cache)for(const key of cache.files.keys())if(!seen.has(key))cache.files.delete(key)
  return result
}

export function diff(before:Snapshot,after:Snapshot,at:number){
  for(const [path,value] of Object.entries(before))
    if(value==='directory'&&after[path]!=='directory')throw Error('Observed directory unavailable')
  const changed=Object.keys(after).filter(k=>after[k]!=='absent'&&before[k]!==after[k]).sort()
  const removed=Object.keys(before).filter(k=>before[k]!=='absent'&&(!after[k]||after[k]==='absent')).sort()
  const total=changed.length+removed.length
  return total?{changed:changed.slice(0,64),removed:removed.slice(0,64),total,at}:undefined
}

/** The durable baseline and the pending work are committed together. Only
 * transient debounce samples and pacing live here. A restart rechecks the source. */
export class ObservationSampler {
  private state=new Map<string,{checked:number;revision:number;candidate?:string;cache:SampleCache}>()
  forget(id:string){this.state.delete(id)}
  due(id:string,revision:number,obs:Observation,now:number){
    const last=this.state.get(id)
    const interval=last?.candidate?1500:Math.min(...obs.inputs.map(w=>w.intervalSeconds??('connection' in w?60:10)))*1000
    return last?.revision!==revision||now-last.checked>=interval
  }
  async check(id:string,revision:number,obs:Observation,access:ObserverAccess,now:number){
    const last=this.state.get(id)
    const cache:SampleCache={now,files:last?.revision===revision?last.cache.files:new Map(),
      apps:last?.revision===revision&&!last.candidate?last.cache.apps:new Map()}
    const slot:{revision:number;checked:number;candidate?:string;cache:SampleCache}={revision,checked:now,cache}
    this.state.set(id,slot)
    try{
      const snapshot=await capture(obs.inputs,access,cache)
      const pending=diff(obs.snapshot,snapshot,now)
      if(!pending)return obs.unavailableSince?{...obs,checkedAt:now,unavailableSince:undefined}:undefined
      const digest=stableDigest(snapshot)
      if(last?.revision!==revision||last.candidate!==digest){
        slot.candidate=digest
        return
      }
      return {...obs,snapshot,pending,checkedAt:now,unavailableSince:undefined}
    }catch{
      if(!obs.unavailableSince)return {...obs,unavailableSince:now}
    }
  }
  checked(id:string,obs:Observation){
    return obs.unavailableSince?obs.checkedAt:this.state.get(id)?.checked??obs.checkedAt
  }
}
