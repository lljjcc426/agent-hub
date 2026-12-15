import { execFile } from 'node:child_process'
import { lstat, opendir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { ToolNotExecutedError } from '#roppo-harness'
import type { DesktopAccess, DesktopRuntime } from './desktop-runtime.ts'
import { openLocalFile, resolveLocalPath } from './local-files.ts'
import { SystemPermissionRequests, type PermissionContext, type SystemPermission } from './system-permissions.ts'

const panels = {
  accessibility:'Privacy_Accessibility', screenRecording:'Privacy_ScreenCapture',
  documents:'Privacy_FilesAndFolders', downloads:'Privacy_FilesAndFolders',
  desktopFolder:'Privacy_FilesAndFolders', fullDisk:'Privacy_AllFiles',
} as const
const exec = promisify(execFile)
const folders = new Map<string,SystemPermission>([
  ['Documents','documents'],['Desktop','desktopFolder'],['Downloads','downloads'],
  ['Library/Mail','fullDisk'],['Library/Messages','fullDisk'],['Library/Safari','fullDisk'],
])

export function protectedLocation(error:unknown, home=homedir()) {
  const e = error as NodeJS.ErrnoException
  if (!e || (e.code!=='EPERM' && e.code!=='EACCES') || !e.path || !isAbsolute(e.path)) return
  const path=resolve(e.path)
  const local=relative(home,path)
  for (const [directory,kind] of folders)
    if (local===directory || local.startsWith(directory+sep)) return {path,kind}
}

export function desktopRequirements(action:string, args?:Record<string,unknown>): ('accessibility'|'screenRecording')[] {
  if (['schema','check_permissions','launch_app','list_apps','get_recording_state','stop_recording'].includes(action)) return []
  if (action==='get_desktop_state' || action==='zoom' || action==='start_recording') return ['screenRecording']
  return action==='get_window_state' && args?.include_screenshot===true ?
    ['accessibility','screenRecording'] : ['accessibility']
}

export class MacPermissions {
  readonly requests: SystemPermissionRequests
  private checking?: Promise<DesktopAccess>
  constructor(private readonly desktop:()=>DesktopRuntime, changed:(conversationId:string)=>void,
    private readonly platform=process.platform, private readonly home=homedir()) {
    this.requests=new SystemPermissionRequests(changed, async(kind,check)=>{
      check()
      if (kind==='desktopDriver') {
        await this.desktop().prepare()
        return
      }
      // Fixed system panes only. Never pass a model-supplied path or URL to open.
      await exec('/usr/bin/open',['x-apple.systempreferences:com.apple.preference.security?'+panels[kind]],{timeout:5000})
    })
  }
  private status() {
    this.checking ??= this.desktop().access().finally(()=>{this.checking=undefined})
    return this.checking
  }
  async beforeDesktop(ctx:PermissionContext, action:string, args?:Record<string,unknown>) {
    if (this.platform!=='darwin' || action==='check_permissions' || action==='stop_recording') return
    ctx.check()
    let status=await this.status()
    if (status.state==='missing' || status.state==='preparing') {
      await this.requests.wait(ctx,'desktopDriver',async()=>{
        const {state}=await this.status()
        return state==='ready'||state==='permission_required'
      })
      status=await this.status()
    }
    const required=desktopRequirements(action,args)
    for (const kind of required) {
      if (status.state==='ready' || status[kind]===true) continue
      if (status[kind]!==false) throw new ToolNotExecutedError('Could not check desktop access. Check Cua Driver in Settings.')
      await this.requests.wait(ctx,kind,async()=>{
        const current=await this.status()
        return current.state==='ready' || current[kind]===true
      })
      status=await this.status()
    }
    if (status.state!=='ready' && required.some(kind=>!status[kind]))
      throw new ToolNotExecutedError('Desktop access changed while waiting. Check permissions before continuing.')
    ctx.check()
  }

  // Only retry a read that failed before producing an effect. A permission error
  // alone cannot distinguish POSIX access controls from macOS privacy settings.
  async read<T>(ctx:PermissionContext, stateDir:string, workspace:string, operation:()=>Promise<T>) {
    try { return await operation() } catch (error) {
      const scope=this.platform==='darwin' && protectedLocation(error,this.home)
      if (!scope) throw error
      await this.requests.wait(ctx,scope.kind,async()=>{
        try {
          const path=await resolveLocalPath(scope.path,stateDir,workspace)
          if (path!==scope.path) throw new ToolNotExecutedError('Local path changed during authorization')
          if ((await lstat(path)).isDirectory()) {
            const directory=await opendir(path)
            await directory.close()
          } else {
            const file=await openLocalFile(stateDir,path,workspace)
            await file.handle.close()
          }
          return true
        } catch (next) {
          if (protectedLocation(next,this.home)?.kind===scope.kind) return false
          throw next
        }
      })
      return operation()
    }
  }
}
