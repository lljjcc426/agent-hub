import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { WorkspaceManager, populateProjectFork } from '#roppo-harness'
import type { Config, SourceConfig } from './config.ts'
import type { ChatConversation } from './chat.ts'
import { hostPrivateFiles } from './private-files.ts'
import { setupWorkspace } from './onboarding.ts'
import { prepareEnvironment, retainedWorkspace } from './workspace.ts'

const execute=promisify(execFile)
export interface DirectWorkspaceBinding {
  root:string
  seed:string|null
  sandbox:SourceConfig['sandbox']
  settings?:SourceConfig['workspace']
}
export class DirectWorkspaces {
  // The registered directory is a seed. Every Direct conversation edits its own
  // managed checkout, including legacy conversations bound to a read-only source.
  readonly sandbox: SourceConfig['sandbox'] = 'workspace-write'
  readonly manager:WorkspaceManager
  constructor(private config:Config){
    this.manager=new WorkspaceManager(config.stateDir,(cwd,to,signal)=>{
      const state=realpathSync(config.stateDir)
      return populateProjectFork({cwd,privatePaths:[state,...hostPrivateFiles()]},to,signal)
    })
  }
  binding(conversation:ChatConversation,source:SourceConfig):DirectWorkspaceBinding {
    if(conversation.directWorkspaceOrigin==='session' && !conversation.project)
      return {root:this.manager.path(conversation.id),seed:null,sandbox:this.sandbox}
    const root=setupWorkspace(this.config,source.cwd)
    return {root,seed:root,sandbox:this.sandbox,settings:source.workspace}
  }
  environment(settings:SourceConfig['workspace'],root:string){
    const paths=settings?.runtimeDirectories
    if(!paths?.length)return
    return async(cwd:string,signal:AbortSignal)=>{
      for(const name of new Set(paths.filter(path=>!paths.some(parent=>path.startsWith(parent+'/'))))){
        signal.throwIfAborted()
        const from=join(root,name),to=join(cwd,name)
        const input=await lstat(from).catch((e:NodeJS.ErrnoException)=>{if(e.code!=='ENOENT')throw e})
        if(!input)continue
        if(!input.isDirectory() || await realpath(from)!==from)throw Error('Runtime input must be a project directory: '+name)
        let parent=cwd
        for(const part of name.split('/').slice(0,-1)){
          parent=join(parent,part)
          await mkdir(parent,{recursive:true})
          if(await realpath(parent)!==parent)throw Error('Runtime input target changed')
        }
        await mkdir(to,{mode:0o700})
        await populateProjectFork({cwd:from,privatePaths:[this.manager.state,...hostPrivateFiles()]},to,signal,true)
      }
    }
  }
  modelDirectory(){
    const path=join(this.manager.state,'direct-model')
    mkdirSync(path,{recursive:true,mode:0o700})
    if(realpathSync(path)!==path)throw Error('Model working directory was replaced')
    return path
  }
  async prepare(conversation:ChatConversation,{root,seed,settings}:DirectWorkspaceBinding,ticket:string,signal:AbortSignal){
    const manager=this.manager,expected=manager.path(conversation.id)
    const old=conversation.directPrepared??conversation.directSession
    if(old && old.sourceRoot!==root)throw Error('Direct workspace source changed')
    if(old?.cwd===expected && !manager.get(conversation.id)){
      if(!existsSync(expected))throw Error('Session workspace storage is missing. Restore its retained checkpoint directory.')
      seed=manager.checkedPath(conversation.id)
    }
    if(old && old.cwd!==expected && old.cwd!==this.modelDirectory() && old.cwd!==root){
      if(retainedWorkspace(this.config.stateDir,conversation.directWorkspaceId??conversation.id)!==old.cwd)throw Error('Direct workspace binding changed')
      seed=old.cwd
    }
    return (await manager.allocate(conversation.id,root,async()=>{
      if(conversation.directSeed)return manager.gitFor(conversation.id).version(conversation.directSeed)
      const hook=settings?.prepare
      if(hook && (!old || old.cwd===this.modelDirectory()) && settings?.mode==='directory'){
        const temp=await mkdtemp(join(realpathSync(this.config.stateDir),'prepare-'))
        try{
          await execute(hook.command,hook.args,{cwd:temp,signal,timeout:600000,
            env:prepareEnvironment(root,ticket)})
          return await manager.gitFor(conversation.id).capture(temp,signal)
        }finally{await rm(temp,{recursive:true,force:true})}
      }
      return manager.gitFor(conversation.id).capture(seed,signal)
    },signal,this.environment(settings,seed??root))).cwd
  }
  needsProject(conversation:ChatConversation){
    return !!(conversation.project||conversation.directSeed||conversation.directPrepared||conversation.directSession && conversation.directSession.cwd!==this.modelDirectory())
  }
}
