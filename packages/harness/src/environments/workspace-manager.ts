import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { WorkspaceGit, workspaceKey, workspaceGitPath, type WorkspaceVersion, type WorkspaceCopy } from './workspace-git.js'

type State='preparing'|'active'|'retained'|'submitted'|'integrating'|'conflict'|'integrated'|'recovery_required'|'released'
export interface WorkspaceRecord {
  id:string; session:string; parent?:string; source:string; cwd:string; base:string; checkpoint:string; seed?:string
  generation:number; status:State; submitted?:string
  changes?:{count:number;files:{path:string;status:string}[]}
  publication?:{target:string; before:string; afterTree:string; area:string}
  dependencies?:string[]; conflicts?:string[]; checkpointError?:string
}
export interface WorkspaceIntegration {status:'integrated'|'conflict'|'stale'|'verification_failed'|'recovery_required'; files?:string[];verificationFailure?:'command_failed'|'candidate_changed'}
type WorkspaceSetup=(cwd:string,signal:AbortSignal)=>Promise<void>
export type WorkspaceVerification=(cwd:string,signal:AbortSignal)=>Promise<boolean>
export function workspaceHistoryPaths(state:string,id:string,child:boolean){
  const key=workspaceKey(id)
  const directory=child?'assistant-workspaces':'session-workspaces',leaf=child?id:key
  const cwd=join(state,directory,leaf),physical=join(existsSync(state)?realpathSync(state):state,directory,leaf)
  const paths=[cwd,join(state,'workspace-git',workspaceKey(physical)),join(state,'workspace-records',key+'.json')]
  if(!child)for(const kind of ['workspace-versions','workspace-integrations','workspace-views','workspace-retained'])paths.push(join(state,kind,key))
  return paths.filter(existsSync)
}
/** A state directory has one host writer. Logical leases serialize operations within
 * that host. Persisted checkpoints and an intent written before publication survive it. */
export class WorkspaceManager {
  readonly state:string
  gitFor(session:string){return new WorkspaceGit(this.state,this.copy,session)}
  private operations=new Map<string,Promise<unknown>>()
  constructor(state:string,private copy:WorkspaceCopy){
    mkdirSync(state,{recursive:true,mode:0o700})
    this.state=realpathSync(state)
  }
  path(id:string,child=false){return join(this.state,child?'assistant-workspaces':'session-workspaces',child?this.childId(id):workspaceKey(id))}
  private childId(id:string){if(!/^[a-f\d-]{36}$/.test(id))throw Error('Invalid assistant workspace ID');return id}
  private file(id:string){return join(this.state,'workspace-records',workspaceKey(id)+'.json')}
  get(id:string):WorkspaceRecord|undefined{
    const file=this.file(id)
    if(!existsSync(file))return
    const record:WorkspaceRecord=JSON.parse(readFileSync(file,'utf8'))
    if(record.id!==id || record.cwd!==this.path(id,!!record.parent))throw Error('Workspace binding changed')
    return record
  }
  private save(record:WorkspaceRecord){
    const path=this.file(record.id)
    mkdirSync(dirname(path),{recursive:true,mode:0o700})
    const tmp=path+'.'+randomUUID()
    writeFileSync(tmp,JSON.stringify(record),{mode:0o600,flush:true})
    renameSync(tmp,path)
    return record
  }
  private async locked<T>(id:string,fn:()=>Promise<T>):Promise<T>{
    const previous=this.operations.get(id)
    const operation=(previous??Promise.resolve()).catch(()=>{}).then(fn)
    this.operations.set(id,operation)
    try{return await operation}finally{if(this.operations.get(id)===operation)this.operations.delete(id)}
  }
  checkedPath(id:string,child=false){
    const path=this.path(id,child)
    if(!lstatSync(path).isDirectory()||realpathSync(path)!==path)throw Error('Workspace directory was replaced')
    return path
  }
  async allocate(id:string,source:string,seed:string|(()=>Promise<WorkspaceVersion>),signal:AbortSignal,setup?:WorkspaceSetup){
    return this.locked(id,async()=>{
      let record=this.get(id)
      if(record && (record.source!==source || record.session!==id))throw Error('Workspace source changed')
      if(!record){
        const version=typeof seed==='function'?await seed():await this.gitFor(id).capture(seed,signal)
        record=this.save({id,session:id,source,cwd:this.path(id),base:version.id,checkpoint:version.id,generation:1,status:'preparing'})
      }
      return this.reopen(record,signal,setup)
    })
  }
  async fork(session:string,id:string,base:string,signal:AbortSignal,dependencies?:string[],setup?:WorkspaceSetup,parentId=session,mergeBase=base){
    return this.locked(id,async()=>{
      const parent=this.get(parentId)
      if(!parent||parent.session!==session||parent.status==='released')throw Error('Parent workspace is unavailable')
      let record=this.get(id)
      if(record && (record.parent!==parentId || record.base!==mergeBase || (record.seed ?? record.base)!==base))throw Error('Assistant workspace binding changed')
      record??=this.save({id,session,parent:parentId,dependencies,source:parent.source,cwd:this.path(id,true),base:mergeBase,checkpoint:base,...(mergeBase!==base && {seed:base}),generation:1,status:'preparing'})
      return this.reopen(record,signal,setup)
    })
  }
  private async reopen(record:WorkspaceRecord,signal:AbortSignal,setup?:WorkspaceSetup){
    if(record.status==='released')throw Error('Workspace was released')
    if(record.status==='preparing'||!existsSync(record.cwd)){
      // If a target vanished during publication, return to its saved preimage and
      // leave the intent pending. Recovery can then reconcile without guessing.
      const restoreId=record.publication && record.publication.target!==record.id ? record.publication.before : record.checkpoint
      // Preserve any partial checkout or private Git metadata from an interrupted allocation.
      for(const p of [record.cwd,workspaceGitPath(this.state,record.cwd)]){
        if(existsSync(p) && (!lstatSync(p).isDirectory()||realpathSync(p)!==p))throw Error('Workspace path was replaced')
        if(existsSync(p) && (await readdir(p)).length){
          const retained=join(this.state,'workspace-retained',workspaceKey(record.session))
          await mkdir(retained,{recursive:true,mode:0o700})
          await rename(p,join(retained,randomUUID()))
        }
        else if(existsSync(p))await rm(p,{recursive:true})
      }
      await this.gitFor(record.session).checkout(await this.gitFor(record.session).version(restoreId),record.cwd,signal)
      await setup?.(record.cwd,signal)
      this.save({...record,generation:record.generation+1,status:record.status==='preparing'?'active':record.status})
    }
    this.checkedPath(record.id,!!record.parent)
    return this.get(record.id)!
  }
  async checkpoint(id:string,signal:AbortSignal,operation?:string){
    return this.locked(id,async()=>{
      const record=this.get(id)
      if(!record||record.status==='released')throw Error('Unknown workspace')
      const git=this.gitFor(record.session)
      const receipt=operation && join(git.versions,'dispatch',workspaceKey(id+'/'+operation))
      if(receipt && existsSync(receipt))return git.version(readFileSync(receipt,'utf8'))
      const version=await git.capture(this.checkedPath(id,!!record.parent),signal)
      this.save({...record,checkpoint:version.id})
      if(receipt){
        mkdirSync(dirname(receipt),{recursive:true,mode:0o700})
        const temp=receipt+'.'+randomUUID()
        writeFileSync(temp,version.id,{flush:true,mode:0o600})
        renameSync(temp,receipt)
      }
      return version
    })
  }
  async submit(session:string,id:string,signal:AbortSignal){
    return this.locked(id,async()=>{
      const record=this.child(session,id)
      if(record.submitted)return record
      const version=await this.gitFor(session).capture(this.checkedPath(id,true),signal)
      // The manifest is advisory. Failure to enumerate a very large diff must not lose a checkpoint.
      const files=await this.gitFor(session).changes(record.seed ?? record.base,version,signal)
        .catch(()=>{signal.throwIfAborted();return undefined})
      const changes=files && {count:files.length,files:files.filter(f=>f.path.length<=240).slice(0,12)}
      return this.save({...record,checkpoint:version.id,submitted:version.id,changes,status:'submitted'})
    })
  }
  async retain(session:string,id:string,signal:AbortSignal){
    return this.locked(id,async()=>{
      const record=this.child(session,id)
      if(record.submitted)return record
      this.save({...record,status:'retained'})
      try{
        const version=await this.gitFor(session).capture(this.checkedPath(id,true),signal)
        return this.save({...record,status:'retained',checkpoint:version.id,checkpointError:undefined})
      }catch{
        return this.save({...record,status:'retained',checkpointError:'The live directory was retained. The last successful checkpoint is still available.'})
      }
    })
  }
  child(session:string,id:string){
    const record=this.get(id)
    if(!record||!record.parent||record.session!==session||record.status==='released')throw Error('Unknown assistant workspace')
    return record
  }
  async readSnapshot(session:string,id:string,signal:AbortSignal){
    const git=this.gitFor(session),version=await git.version(id)
    return this.locked('snapshot/'+session+'/'+id,async()=>{
      const root=join(this.state,'workspace-views',workspaceKey(session)),path=join(root,id)
      if(!existsSync(path)){
        await mkdir(root,{recursive:true,mode:0o700})
        const dir=await mkdtemp(join(root,'.prepare-'))
        try{
          await git.readonlyCheckout(version,dir,signal)
          await rename(dir,path)
        }finally{await rm(dir,{recursive:true,force:true})}
      }
      if(realpathSync(path)!==path)throw Error('Snapshot directory changed')
      return path
    })
  }
  async dependencyBase(session:string,start:string,ids:string[],signal:AbortSignal){
    const git=this.gitFor(session)
    let target=await git.version(start)
    const ordered=new Map<string,WorkspaceRecord>(),visiting=new Set<string>()
    const visit=(id:string)=>{
      if(ordered.has(id))return
      if(visiting.has(id))throw Error('Workspace dependency cycle')
      const child=this.get(id)
      if(child?.session!==session || !child.parent || !child.submitted)throw Error('Dependency has no frozen result')
      visiting.add(id)
      for(const upstream of child.dependencies??[])visit(upstream)
      visiting.delete(id)
      ordered.set(id,child)
    }
    for(const id of ids)visit(id)
    for(const child of ordered.values()){
      const areas=join(this.state,'workspace-integrations',workspaceKey(session))
      await mkdir(areas,{recursive:true,mode:0o700})
      const area=await mkdtemp(join(areas,'dependency-'))
      const cwd=join(area,'files')
      try{
        const result=await git.merge(await git.version(child.base),target,await git.version(child.submitted!),area,signal)
        if(result.conflicted)throw Error('Conflicting dependencies: '+result.conflicts.slice(0,12).join(', '))
        await git.checkout(target,cwd,signal)
        await git.publish(result.repo,cwd,target.tree,result.tree,()=>{},signal)
        target=await git.capture(cwd,signal)
      }finally{
        await rm(workspaceGitPath(this.state,cwd),{recursive:true,force:true})
        await rm(area,{recursive:true,force:true})
      }
    }
    return target.id
  }
  async integrate(session:string,id:string,verify:WorkspaceVerification,guard:()=>void|Promise<void>,signal:AbortSignal,expectedTarget?:string,targetId=session):Promise<WorkspaceIntegration>{
    return this.locked(targetId,async()=>{
      const git=this.gitFor(session)
      const child=this.child(session,id)
      if(child.parent!==targetId)throw Error('Workspace belongs to a different parent')
      if(child.publication)return this.reconcile(child,signal)
      if(child.status==='integrated')return {status:'integrated'}
      if(!child.submitted)throw Error('Assistant work must be submitted first')
      for(const upstreamId of child.dependencies??[]){
        const upstream=this.get(upstreamId)
        if(upstream?.parent!==targetId || !['integrated','released'].includes(upstream.status))
          throw Error('Integrate the upstream changeset first: '+upstreamId)
      }
      const parent=this.get(targetId)!
      if(parent.submitted)throw Error('Submitted parent workspace is frozen')
      if(parent.publication)throw Error('Recover the pending integration before publishing another result')
      const cwd=this.checkedPath(targetId,targetId!==session)
      await guard()
      const before=await git.capture(cwd,signal)
      if(expectedTarget && before.id!==expectedTarget)return {status:'stale'}
      const change=await git.version(child.submitted),base=await git.version(child.base)
      const areas=join(this.state,'workspace-integrations',workspaceKey(session))
      await mkdir(areas,{recursive:true,mode:0o700})
      const area=await mkdtemp(join(areas,'attempt-'))
      try{
        const merged=await git.merge(base,before,change,area,signal)
        if(merged.conflicted){
          this.save({...child,status:'conflict',conflicts:merged.conflicts})
          return {status:'conflict',files:merged.conflicts}
        }
        const candidate=join(area,'candidate')
        await git.checkout(before,candidate,signal)
        // Apply the tested working-file delta while preserving the parent's native index.
        await git.publish(merged.repo,candidate,before.tree,merged.tree,()=>{},signal)
        if(!await verify(candidate,signal))return {status:'verification_failed',verificationFailure:'command_failed'}
        if(!await git.verifiedTree(merged.repo,before.tree,merged.tree,await git.capture(candidate,signal),signal))return {status:'verification_failed',verificationFailure:'candidate_changed'}
        const current=await git.capture(cwd,signal)
        await guard()
        if(current.id!==before.id)return {status:'stale'}
        const publication={target:id,before:before.id,afterTree:merged.tree,area}
        this.save({...parent,publication})
        this.save({...child,status:'integrating',publication})
        try{
          await git.publish(merged.repo,cwd,before.tree,merged.tree,guard,signal)
          return await this.reconcile(this.child(session,id),new AbortController().signal)
        }catch(error){this.save({...this.child(session,id),status:'recovery_required'});throw error}
      }finally{
        if(!this.get(targetId)?.publication){
          await rm(workspaceGitPath(this.state,join(area,'candidate')),{recursive:true,force:true})
          await rm(area,{recursive:true,force:true})
        }
      }
    })
  }
  async recover(session:string,id:string,signal:AbortSignal,keepCurrent=false,setup?:WorkspaceSetup){
    const targetId=this.child(session,id).parent!
    return this.locked(targetId,async()=>{
      let record=this.child(session,id)
      const parent=this.get(targetId)!
      // A crash may separate the two durable intent writes.
      if(!record.publication && parent.publication?.target===id)record=this.save({...record,publication:parent.publication,status:'integrating'})
      if(record.publication)return this.reconcile(record,signal,keepCurrent)
      return this.reopen(record,signal,setup)
    })
  }
  private async reconcile(child:WorkspaceRecord,signal:AbortSignal,keepCurrent=false):Promise<WorkspaceIntegration>{
    const intent=child.publication!,parent=this.get(child.parent!)!
    const current=await this.gitFor(child.session).capture(this.checkedPath(parent.id,!!parent.parent),signal)
    const before=await this.gitFor(child.session).version(intent.before)
    const complete=current.tree===intent.afterTree && current.head===before.head && current.index===before.index && current.intent===before.intent
    if(!complete && current.id!==before.id && !keepCurrent){
      this.save({...child,status:'recovery_required'})
      return {status:'recovery_required'}
    }
    // Clear the parent last. A repeat can finish either interrupted metadata write.
    this.save({...child,publication:undefined,status:complete?'integrated':'submitted',conflicts:undefined})
    this.save({...parent,checkpoint:current.id,publication:undefined,generation:parent.generation+(complete?1:0)})
    await rm(intent.area,{recursive:true,force:true})
    return {status:complete?'integrated':'stale'}
  }
  async release(session:string,id:string,signal:AbortSignal){
    return this.locked(id,async()=>{
      const existing=this.get(id)
      if(existing?.session===session && existing.parent && existing.status==='released'){
        await rm(existing.cwd,{recursive:true,force:true})
        await rm(workspaceGitPath(this.state,existing.cwd),{recursive:true,force:true})
        return
      }
      const record=this.child(session,id)
      if(record.status!=='integrated')throw Error('Only integrated, retained results can be released')
      if((await this.gitFor(session).capture(this.checkedPath(id,true),signal)).id!==record.submitted)throw Error('Workspace has unpublished changes')
      this.save({...record,status:'released'})
      await rm(record.cwd,{recursive:true,force:true})
      await rm(workspaceGitPath(this.state,record.cwd),{recursive:true,force:true})
    })
  }
}
