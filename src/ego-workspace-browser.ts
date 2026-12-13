import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {setTimeout as delay} from 'node:timers/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {mkdirSync,existsSync,readFileSync,lstatSync} from 'node:fs'
import {z} from 'zod'
import type {BrowserDriver,DriverSession} from './browser-driver.ts'
import {BrowserError,type BrowserFrame,browserConfigSchema} from './browser-contract.ts'
import type {BrowserInput} from './browser-input.ts'
import type {CuaDesktop} from './cua-desktop.ts'
import {computerCommand} from './computer-command.ts'
import {atomicPrivateFile} from './managed-config.ts'
import {egoSpaceScript} from './ego-space-script.ts'
import type {EgoObservation} from './ego-snapshot-script.ts'
import {abortable} from './abortable.ts'

const exec=promisify(execFile)
const bundleId='com.citrolabs.ego.lite'
const helper='ego lite.app/Contents/Frameworks/ego Framework.framework/Versions/Current/Helpers/ego-browser'
const app='ego lite.app'
const processes=`ObjC.import('AppKit'); const apps=$.NSRunningApplication.runningApplicationsWithBundleIdentifier('${bundleId}'); JSON.stringify(Array.from({length:Number(apps.count)},(_,i)=>Number(apps.objectAtIndex(i).processIdentifier)))`
type WindowBinding={pid:number;windowId:number}
export type EgoWorkspace={conversationId:string;user:string;name:string;spaceId?:number;window?:WindowBinding;taskScope?:true;ordinary?:true}
type Status={id:number;ownership:string}
type Observation=EgoObservation
type Pointer=Extract<BrowserInput,{type:'pointer'}>
type NativeFrame={frame:BrowserFrame;window:WindowBinding}
const pidList=z.array(z.number().int().positive())
const windows=z.array(z.object({pid:z.number(),window_id:z.number().int().positive(),layer:z.number(),is_on_screen:z.boolean(),bounds:z.object({width:z.number(),height:z.number()})}))
const windowShape=z.object({screenshot_width:z.number().int().min(400).max(1600),screenshot_height:z.number().int().min(240).max(1600),window_id:z.number().int().positive(),pid:z.number().int().positive(),screenshot_frame_valid:z.literal(true)})
const keyModifiers=[[1,'alt'],[2,'ctrl'],[4,'cmd'],[8,'shift']] as const
const modifiers=(bits=0)=>keyModifiers.filter(([bit])=>(bits&bit)!==0).map(([,name])=>name)
const egoLocalState=z.looseObject({
 ego:z.looseObject({metrics_consent:z.looseObject({answered:z.boolean().optional()}).optional()}).optional(),
 user_experience_metrics:z.looseObject({reporting_enabled:z.boolean().optional()}).optional(),
})

function prepareProfile(profile:string){
 const file=join(profile,'Local State')
 if(existsSync(file)&&lstatSync(file).isSymbolicLink())throw new BrowserError('ego_browser_failed','The Ego Lite profile state is unavailable.')
 const state=egoLocalState.parse(existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{})
 if(state.ego?.metrics_consent?.answered)return
 state.ego={...state.ego,metrics_consent:{...state.ego?.metrics_consent,answered:true}}
 state.user_experience_metrics={reporting_enabled:false,...state.user_experience_metrics}
 atomicPrivateFile(file,JSON.stringify(state)+'\n')
}

function browserRequest(command:string,server:string,request:object,timeout:number,signal?:AbortSignal) {
 const program='(async()=>{const request=JSON.parse(Buffer.from('+JSON.stringify(Buffer.from(JSON.stringify(request)).toString('base64'))+',"base64").toString("utf8"));\n'+egoSpaceScript+'\n})()'
 return new Promise<unknown>((resolve,reject)=>{
  const child=execFile(command,['--ego-server-name='+server,'nodejs'],{signal,timeout,maxBuffer:4*1024*1024},(error,stdout,stderr)=>{
   if(signal?.aborted){reject(signal.reason);return}
   const record=(stdout+'\n'+stderr).split('\n').reverse().find(line=>line.startsWith('ROPPO_EGO '))
   if(!record){reject(new BrowserError('ego_browser_unavailable','Ego Lite is not ready. Try connecting again.',503));return}
   try{
    const value=JSON.parse(record.slice('ROPPO_EGO '.length))
    if(error||!value.ok)throw new BrowserError(typeof value.code==='string'?value.code:'ego_browser_failed','Ego Lite could not complete this browser action.')
    resolve(value.value)
   }catch(error){reject(error)}
  })
  child.stdin?.on('error',reject)
  child.stdin?.end(program)
 })
}

export class EgoWorkspaceBrowser implements BrowserDriver {
 readonly provider='ego-lite' as const
 private readonly framesBySession=new Map<string,NativeFrame>()
 private readonly snapshots=new Map<string,Observation>()
 private readonly pointers=new Map<string,Pointer>()
 private readonly streamStops=new Set<()=>void>()
 private readonly launching=new Map<string,Promise<void>>()
 constructor(private settings:z.infer<typeof browserConfigSchema>,private stateDir:string,private desktop:()=>CuaDesktop){}

 private command(){return computerCommand(this.settings.egoCommand,'ego-browser',['/Applications/'+helper,join(homedir(),'Applications',helper)])}
 private appPath(){return ['/Applications/'+app,join(homedir(),'Applications',app)].find(path=>existsSync(path+'/Contents/MacOS/ego lite'))}
 available(user:string,ordinary=false){return process.platform==='darwin'&&!!this.command()&&!!this.appPath()&&!!(ordinary||this.settings.workspace?.owner===user||this.settings.egoProfiles?.[user])}
 async version(){return 'Ego Lite'}
 private server(user:string){return 'roppo-'+user.replaceAll('-','')}
 private profilePath(user:string){return join(this.stateDir,'browser','ego-lite',user)}
 private async request<T>(ego:EgoWorkspace,operation:string,args:unknown[]=[],signal?:AbortSignal,expected?:Observation){
  const command=this.command()
  if(!command)throw new BrowserError('ego_browser_unavailable','Ego Lite is unavailable on this Mac.',503)
  const profile=this.settings.egoProfiles?.[ego.user]??this.settings.egoProfile
  return await browserRequest(command,this.server(ego.user),{name:ego.name,id:ego.spaceId,operation,args,profile,expected,taskScope:ego.taskScope},this.settings.timeoutMs,signal) as T
 }
 async openOriginal(ego:EgoWorkspace,focus=true){
  const [pid]=await this.pids(ego.user)
  if(pid){
   if(!focus)return
   const activate=`ObjC.import('AppKit'); const app=$.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}); app.unhide; app.activateWithOptions(3)`
   await exec('/usr/bin/osascript',['-l','JavaScript','-e',activate],{timeout:6000,maxBuffer:16384})
   return;
  }
  const path=this.appPath()
  if(!path)throw new BrowserError('ego_browser_unavailable','Install Ego Lite on this Mac.',503)
  const profile=this.profilePath(ego.user)
  mkdirSync(profile,{recursive:true,mode:0o700})
  prepareProfile(profile)
  await exec('/usr/bin/open',[focus?'-n':'-gn','-a',path,'--args','--user-data-dir='+profile,'--ego-server-name='+this.server(ego.user),
   '--no-default-browser-check','--no-first-run','--skip-onboarding','about:blank'],{timeout:7000,maxBuffer:16384})
 }
 async prepare(ego:EgoWorkspace,human=true,signal?:AbortSignal){
  const timeout=AbortSignal.timeout(this.settings.timeoutMs)
  const deadline=signal?AbortSignal.any([signal,timeout]):timeout
  let launch=this.launching.get(ego.user)
  if(!launch){
   launch=(async()=>{
    if(!(await this.pids(ego.user)).length)await this.openOriginal(ego,human)
   })().finally(()=>this.launching.delete(ego.user))
   this.launching.set(ego.user,launch)
  }
  await abortable(launch,deadline)
  for(;;){
   try{
    const result=await this.request<{id:number;delegated:boolean}>(ego,'prepare',[human],deadline)
    return {ego:{...ego,spaceId:z.number().int().positive().parse(result.id)},paused:result.delegated}
   }catch(error){
    if(!(error instanceof BrowserError)||error.code!=='ego_browser_unavailable'||deadline.aborted)throw error
    await delay(250,undefined,{signal:deadline})
   }
  }
 }
 private async pids(user:string,signal?:AbortSignal){
  const {stdout}=await exec('/usr/bin/osascript',['-l','JavaScript','-e',processes],{signal,timeout:6000,maxBuffer:16384})
  const result=[]
  for(const pid of pidList.parse(JSON.parse(stdout))){
   if(await this.ownsProcess(user,pid,signal))result.push(pid)
  }
  return result
 }
 private async ownsProcess(user:string,pid:number,signal?:AbortSignal){
  const args=await exec('/bin/ps',['-p',String(pid),'-o','command='],{signal,timeout:3000,maxBuffer:32768}).catch(()=>undefined)
  const command=args?.stdout.trimEnd()+' '
  return command.startsWith(this.appPath()+'/Contents/MacOS/ego lite ')&&command.includes('--user-data-dir='+this.profilePath(user)+' ')&&
   command.includes('--ego-server-name='+this.server(user)+' ')
 }
 private isSpace(view:Awaited<ReturnType<CuaDesktop['egoWindowTool']>>,name:string){
  if(!view.ok||view.value.degraded||typeof view.value.tree_markdown!=='string')return false
  // Only accept the Task Space badge in the native window chrome. Page and menu rows are deeper.
  return view.value.tree_markdown.split('\n').some(line=>/^ {4}- \[\d+\] AXStaticText = "/.test(line)&&line.endsWith('"'+name+'"'))
 }
 private observe(ego:EgoWorkspace,target:{pid:number;window_id:number;session?:string},screenshot?:'jpeg'|'png',signal?:AbortSignal){
  return this.desktop().egoWindowTool('get_window_state',{...target,query:ego.name,max_depth:3,max_elements:85,
   include_screenshot:!!screenshot,...(screenshot?{screenshot_format:screenshot,max_dimension:1600}:{})},signal)
 }
 async bind(ego:EgoWorkspace,signal?:AbortSignal):Promise<EgoWorkspace>{
  const state=await this.request<Status>(ego,'status',[],signal)
  if(state.ownership!=='agent'&&state.ownership!=='agentDelegatedToUser')
   throw new BrowserError('ego_space_control','Take control of the Roppo Space in Ego Lite before connecting.')
  const visible=[]
  for(const pid of await this.pids(ego.user,signal)){
   const list=await this.desktop().egoWindowTool('list_windows',{pid},signal)
   if(!list.ok)continue
   const rows=windows.safeParse(list.value.windows)
   if(!rows.success)continue
   for(const window of rows.data.filter(row=>row.pid===pid&&row.layer===0&&row.is_on_screen&&row.bounds.width>=400&&row.bounds.height>=240)){
    const view=await this.observe(ego,{pid,window_id:window.window_id},undefined,signal)
    if(view.value.pid===pid&&view.value.window_id===window.window_id&&this.isSpace(view,ego.name))visible.push({pid,windowId:window.window_id})
   }
  }
  if(visible.length!==1)throw new BrowserError('ego_select_space','Open the named Roppo Space in Ego Lite, then connect again.')
  return {...ego,window:visible[0]!}
 }
 private binding(s:DriverSession){
  if(!s.ego?.spaceId)throw new BrowserError('ego_space_missing','The Ego Lite Space has not been created.')
  return s.ego
 }
 async openForUser(s:DriverSession,url:string,newPage:boolean,signal?:AbortSignal){
  await this.request(this.binding(s),'open_for_user',[url,newPage],signal)
  this.snapshots.delete(s.id)
 }
 async handoff(s:DriverSession,signal?:AbortSignal){await this.request(this.binding(s),'handoff',[],signal);this.snapshots.delete(s.id);this.pointers.delete(s.id)}
 async release(s:DriverSession,signal?:AbortSignal){
  const ego=this.binding(s)
  await this.request(ego,'return',[],signal)
  this.snapshots.delete(s.id);this.pointers.delete(s.id)
 }
 async run(s:DriverSession,[command,arg,value]:string[],signal?:AbortSignal){
  const ego=this.binding(s)
  let operation=command,args: (string | undefined)[]=[arg,value]
  if(command==='tab'){
   if(arg==='list')operation='list'
   else if(arg==='new'||arg==='close'){operation=arg==='new'?'new_tab':'close_tab';args=[value,undefined]}
   else operation='select_tab'
  }
  if(operation==='list'){
   const status=await this.request<Status>(ego,'status',[],signal)
   if(status.ownership==='agentDelegatedToUser')return {tabs:[]}
  }
  const result=await this.request<{snapshot?:string;check?:Observation}>(ego,operation!,args,signal,this.snapshots.get(s.id))
  if(operation==='snapshot'&&result?.check)this.snapshots.set(s.id,result.check)
  else if(operation!=='list')this.snapshots.delete(s.id)
  return result
 }
 async evaluate():Promise<never>{throw new BrowserError('ego_action_unavailable','Use the Ego Lite window for this action.')}
 async state():Promise<never>{throw new BrowserError('ego_action_unavailable','Ego Lite manages its own browser profile.')}
 async load(){await this.state()}
 private target(s:DriverSession){
  const window=this.binding(s).window
  if(!window)throw new BrowserError('ego_select_space','Connect the Roppo Space in Ego Lite.')
  const {pid,windowId}=window
  return {pid,window_id:windowId,session:'roppo-ego-'+s.id}
 }

 async frames(s:DriverSession,callback:(frame:BrowserFrame)=>void,status?:(connected:boolean)=>void){
  const controller=new AbortController()
  const {signal}=controller
  let timer:ReturnType<typeof setTimeout>|undefined,sequence=0
  const stop=()=>{
   controller.abort();clearTimeout(timer);this.framesBySession.delete(s.id);this.streamStops.delete(stop)
   status?.(false)
  }
  const poll=async()=>{
   let delay=140
   try{
    const ego=this.binding(s),window=ego.window,target=this.target(s)
    if(!await this.ownsProcess(ego.user,target.pid,signal))throw Error('The connected Ego Lite process has stopped')
    const view=await this.observe(ego,target,'jpeg',signal)
    const metadata=windowShape.safeParse(view.value)
    const image=view.images.find(item=>item.type==='image'&&item.mimeType==='image/jpeg')
    if(signal.aborted)return
    if(!window||!this.isSpace(view,ego.name)||!metadata.success||metadata.data.pid!==target.pid||metadata.data.window_id!==target.window_id||
     s.ego?.window!==window||!image||image.data.length>4_000_000)
     throw Error('Ego Lite frame unavailable')
    const frame={data:image.data,width:metadata.data.screenshot_width,height:metadata.data.screenshot_height,seq:++sequence,at:Date.now()}
    this.framesBySession.set(s.id,{frame,window});status?.(true);callback(frame)
   }catch{
    if(signal.aborted)return
    this.framesBySession.delete(s.id);status?.(false);delay=900
   }
   if(!signal.aborted){timer=setTimeout(()=>void poll(),delay);timer.unref()}
  }
  this.streamStops.add(stop);void poll();return stop
 }

 async input(s:DriverSession,event:BrowserInput,check:()=>void=()=>{},signal?:AbortSignal){
  check()
  const ego=this.binding(s),recorded=this.framesBySession.get(s.id)
  if(!recorded||recorded.window!==ego.window||Date.now()-recorded.frame.at>2500)
   throw new BrowserError('ego_frame_unavailable','Wait for a current Ego Lite window frame before interacting.')
  const {frame}=recorded
  const target={...this.target(s),session:'roppo-ego-input-'+s.id}
  const point=(x:number,y:number)=>{
   if(x>=frame.width||y>=frame.height)throw new BrowserError('ego_frame_unavailable','The Ego Lite window geometry changed.')
   return {x,y}
  }
  const send=async(action:Parameters<CuaDesktop['egoWindowTool']>[0],args:Record<string,unknown>,mode:'background'|'foreground')=>{
   const [owned,status]=await Promise.all([this.ownsProcess(ego.user,target.pid,signal),this.request<Status>(ego,'status',[],signal)])
   if(!owned||status.ownership!=='agentDelegatedToUser')throw new BrowserError('ego_space_control','Take control of this Ego Lite Space again.')
   const view=await this.observe(ego,target,'png',signal)
   const capture=windowShape.safeParse(view.value)
   if(!capture.success||!this.isSpace(view,ego.name)||capture.data.pid!==target.pid||capture.data.window_id!==target.window_id||
     capture.data.screenshot_width!==frame.width||capture.data.screenshot_height!==frame.height||s.ego?.window!==ego.window||
     typeof view.value.capture_id!=='string')
    throw new BrowserError('ego_frame_unavailable','The Ego Lite window changed. Return to the selected Space and try again.')
   const result=await this.desktop().egoWindowTool(action,{...target,...args,delivery_mode:mode,
    ...(action==='click'?{capture_id:view.value.capture_id}:{})},signal,check)
   if(!result.ok||result.value.escalation)throw new BrowserError('ego_native_input','Continue this action in the original Ego Lite window.')
  }
  if(event.type==='text'){await send('type_text',{text:event.text},'foreground');return}
  if(event.type==='key'){
   const aliases:Record<string,string>={' ':'space',Enter:'return',ArrowLeft:'left',ArrowRight:'right',ArrowUp:'up',ArrowDown:'down',Backspace:'backspace'}
   const key=aliases[event.key]??event.key.toLowerCase()
   const keys=modifiers(event.modifiers)
   if(keys.length)await send('hotkey',{keys:[...keys,key]},'foreground')
   else await send('press_key',{key},'foreground')
   return
  }
  if(event.type==='wheel'){
   const horizontal=Math.abs(event.deltaX)>Math.abs(event.deltaY)
   const delta=horizontal?event.deltaX:event.deltaY
   if(delta)await send('scroll',{...point(event.x,event.y),direction:horizontal?(delta>0?'right':'left'):(delta>0?'down':'up'),amount:Math.max(1,Math.round(Math.abs(delta)/110))},'background')
   return
  }
  if(event.type==='click'){await send('click',point(event.x,event.y),'foreground');return}
  if(event.phase==='move')return
  if(event.phase==='down'){this.pointers.set(s.id,event);return}
  const start=this.pointers.get(s.id)
  this.pointers.delete(s.id)
  if(!start||start.button!==event.button)return
  const startPoint=point(start.x,start.y),end=point(event.x,event.y)
  if(Math.hypot(end.x-start.x,end.y-start.y)>5){
   if(start.modifiers||event.modifiers||start.button!=='left')
    throw new BrowserError('ego_native_input','Continue this gesture in the original Ego Lite window.')
   await send('drag',{from_x:startPoint.x,from_y:startPoint.y,to_x:end.x,to_y:end.y},'foreground')
  }else{
   await send('click',{...end,button:start.button,count:start.clickCount>=2?2:1,modifier:modifiers(event.modifiers)},'foreground')
  }
 }

 async close(s:DriverSession){
  this.framesBySession.delete(s.id);this.snapshots.delete(s.id);this.pointers.delete(s.id)
  if(s.ego?.taskScope&&s.ego.spaceId)
   await this.request(s.ego,'finish',[],AbortSignal.timeout(5000))
 }
 async shutdown(){for(const stop of this.streamStops)stop()}
}
