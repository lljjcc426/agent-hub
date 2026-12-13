import {createHash} from 'node:crypto'
import {lstat,readdir,realpath} from 'node:fs/promises'
import {dirname,isAbsolute,join,matchesGlob,resolve} from 'node:path'
import {z} from 'zod'
import {localMutationTarget,openLocalFile} from './local-files.ts'
import {visibleWorkbenchPath,withinWorkspace} from './chat-workbench-files.ts'
import {isHostPrivateFile} from './private-files.ts'
import {stableDigest} from './sources.ts'

export const watchInput=z.object({
  path:z.string().min(1).max(4096).describe('A user-authorized absolute file or folder, or a path relative to your workspace.'),
  include:z.string().min(1).max(240).optional().describe('Optional glob relative to the directory, e.g. **/*.csv'),
  recursive:z.boolean().optional(),
  intervalSeconds:z.number().int().min(2).max(86400).optional(),
}).strict()
export const watchesInput=z.array(watchInput).max(32)
export type WatchInput=z.infer<typeof watchInput>
type Snapshot=Record<string,string>
export type Observation={
  inputs:WatchInput[]
  workspace:string
  snapshot:Snapshot
  checkedAt:number
  unavailableSince?:number
  pending?:{at:number;changed:string[];removed:string[];total:number}
}
export type ObserverAccess={workspace:string;stateDir:string;allowed:(tool:string)=>boolean;requests:string[]}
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
export async function capture(inputs:WatchInput[],access:ObserverAccess):Promise<Snapshot>{
  if(!access.allowed('direct_read'))throw denied()
  const result:Snapshot=Object.create(null)
  let entries=0,files=0,bytes=0
  async function file(path:string){
    if(result[path])return
    if(++files>maxFiles)throw Error('Observation too broad. Use a narrower folder or include glob.')
    const opened=await openLocalFile(access.stateDir,path,access.workspace)
    try{
      if(opened.path!==path||opened.links!==1n)throw denied()
      bytes+=opened.size
      if(bytes>maxBytes)throw Error('Observed data too large. Narrow the selection or use a manifest.')
      const hash=createHash('sha256')
      for await(const chunk of opened.handle.createReadStream({autoClose:false,end:opened.size}))hash.update(chunk)
      await opened.verify()
      result[path]=hash.digest('hex')
    }finally{await opened.handle.close()}
  }
  async function directory(root:string,relative:string,input:WatchInput){
    if(!access.allowed('direct_list'))throw denied()
    const path=join(root,relative)
    await canonical(path,access)
    const names=await readdir(path,{withFileTypes:true})
    if((entries+=names.length)>maxEntries)throw Error('Observation too broad. Choose a narrower folder.')
    for(const entry of names){
      const name=join(relative,entry.name),child=join(path,entry.name)
      if(!visibleWorkbenchPath(name)||isHostPrivateFile(child))continue
      if(entry.isDirectory()&&input.recursive)await directory(root,name,input)
      if(entry.isFile()&&(!input.include||matchesGlob(name,input.include)))await file(child)
    }
    if(await realpath(path)!==path)throw denied()
  }
  for(const input of inputs){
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
      await file(path)
    }else throw denied()
  }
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
  private state=new Map<string,{checked:number;revision:number;candidate?:string}>()
  forget(id:string){this.state.delete(id)}
  async check(id:string,revision:number,obs:Observation,access:ObserverAccess,now:number){
    const last=this.state.get(id)
    const interval=last?.candidate?1500:Math.min(...obs.inputs.map(w=>w.intervalSeconds??10))*1000
    if(last?.revision===revision&&now-last.checked<interval)return
    const slot:{revision:number;checked:number;candidate?:string}={revision,checked:now}
    this.state.set(id,slot)
    try{
      const snapshot=await capture(obs.inputs,access)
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
