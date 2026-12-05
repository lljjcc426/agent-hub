import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { resolve, delimiter, relative, sep, join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
export type OsSandboxDriver='codex'|'seatbelt'|'bubblewrap'|'disabled'
export interface CommandSpec {sandboxDriver?:OsSandboxDriver;codex:string;cwd:string;sandbox:'read-only'|'workspace-write';privateState?:string;privatePaths?:string[];network:boolean;gitDirectory?:string;attachments?:string[];writablePaths?:string[];command:string;scratch:string;interactive?:boolean}
const canon=(p:string)=>existsSync(p)?realpathSync(p):resolve(p)
const q=(p:string)=>JSON.stringify(canon(p))
const nested=(parent:string,p:string)=>{const r=relative(canon(parent),canon(p));return !!r&&r!=='..'&&!r.startsWith('..'+sep)&&!r.startsWith(sep)}
export function hostShellCommand(command:string,platform=process.platform):{command:string;args:string[];developerBin?:string}{
 return platform==='win32' ? {command:'cmd.exe',args:['/d','/s','/c',command]} : {command:'/bin/sh',args:['-c',command]}
}
export function sandboxCommand(s:CommandSpec,platform=process.platform):{command:string;args:string[];profile?:string;developerBin?:string}{
 const driver=s.sandboxDriver??'codex'
 if(driver==='disabled')throw Error('Managed shell is disabled; configure an installed sandbox driver')
 if(lstatSync(s.cwd).isSymbolicLink())throw Error('Sandbox workspace root was replaced with a symbolic link')
 const launch=hostShellCommand(s.command,platform)
 const shell=[launch.command,...launch.args]
 let developerDir:string|undefined
 if(platform==='darwin'&&(driver==='seatbelt'||driver==='codex')){
  // Apple's /usr/bin tools load libraries from the system-selected CLT or Xcode installation.
  const selection=spawnSync('/usr/bin/xcode-select',['--print-path'],{encoding:'utf8',env:{},timeout:2000})
  if(selection.status===0)developerDir=selection.stdout.trim()
 }
 const developerBin=developerDir&&join(developerDir,'usr','bin')
 const developerRoot=developerDir?.endsWith('/Contents/Developer')?dirname(developerDir):developerDir
 const developerReads=developerRoot?[developerRoot,'/Library/Preferences/com.apple.dt.Xcode.plist']:[]
 if(driver==='codex'){
  const profile='superagent-managed',entries:Record<string,string>={':root':'deny',':minimal':'read','/opt/homebrew':'read',':tmpdir':'write',':slash_tmp':'write',[s.cwd]:s.sandbox==='read-only'?'read':'write'}
  for(const path of developerReads)entries[path]='read'
  if(s.privateState)entries[s.privateState]='deny';if(s.gitDirectory)entries[s.gitDirectory]='read';for(const p of s.attachments??[])entries[p]='read';for(const p of s.writablePaths??[])entries[p]='write'
  for(const p of s.privatePaths??[])entries[p]='deny'
  return {command:s.codex,args:['sandbox','-P',profile,'-c','permissions.'+profile+'.extends='+JSON.stringify(s.sandbox==='read-only'?':read-only':':workspace'),'-c','permissions.'+profile+'.network.enabled='+String(s.network),'-c','permissions.'+profile+'.filesystem={'+Object.entries(entries).map(([p,a])=>JSON.stringify(p)+'='+JSON.stringify(a)).join(',')+'}','-C',s.cwd,'--',...shell],developerBin}
 }
 if(driver==='seatbelt'){
  if(platform!=='darwin')throw Error('Seatbelt sandbox requires macOS')
  const reads=['/System','/usr','/bin','/sbin','/opt/homebrew','/private/etc','/dev/null','/dev/random','/dev/urandom',...developerReads,s.cwd,s.scratch,...(s.gitDirectory?[s.gitDirectory]:[]),...(s.attachments??[]),...(s.writablePaths??[])].filter(existsSync)
  const rules=['(version 1)','(deny default)','(import "system.sb")','(allow process-exec process-fork)','(allow signal (target self) (target children))','(allow sysctl-read)','(allow file-read-metadata)','(allow file-read* '+reads.map(p=>'(subpath '+q(p)+')').join(' ')+')','(allow file-write* (literal "/dev/null") (subpath '+q(s.scratch)+')'+(s.sandbox==='workspace-write'?' (subpath '+q(s.cwd)+')':'')+(s.writablePaths??[]).map(p=>' (subpath '+q(p)+')').join('')+')']
  // Grant terminal ioctls only on this forkpty slave and its controlling-tty alias.
  if(s.interactive)rules.push('(allow file-read-data (literal "/dev"))','(allow file-read* file-write* file-ioctl (literal (param "ROPPO_TTY")) (literal "/dev/tty"))')
  // Keep the granted directory itself in place across managed commands. Its contents remain writable.
  rules.push('(deny file-write-unlink (literal '+q(s.cwd)+'))')
  if(s.network){
   rules.push('(allow network*)')
   // TLS certificate evaluation and DNS require these platform services even
   // when socket access is allowed. Do not grant arbitrary Mach lookup.
   rules.push('(allow mach-lookup '+['com.apple.SecurityServer','com.apple.networkd','com.apple.ocspd','com.apple.trustd.agent','com.apple.TrustEvaluationAgent','com.apple.SystemConfiguration.DNSConfiguration','com.apple.SystemConfiguration.configd'].map(name=>'(global-name '+JSON.stringify(name)+')').join(' ')+')')
  }
  if(s.privateState){
   const exceptions=[s.cwd,s.scratch,...(s.gitDirectory?[s.gitDirectory]:[]),...(s.writablePaths??[])].filter(p=>nested(s.privateState!,p)).map(p=>'(require-not (subpath '+q(p)+'))')
   exceptions.push(...(s.attachments??[]).filter(p=>nested(s.privateState!,p)).map(p=>'(require-not (literal '+q(p)+'))'))
   const hidden='(subpath '+q(s.privateState)+')'
   rules.push('(deny file-read* file-write* '+(exceptions.length?'(require-all '+hidden+' '+exceptions.join(' ')+')':hidden)+')')
  }
  for(const p of s.privatePaths??[])rules.push('(deny file-read* file-write* (literal '+q(p)+'))')
  const profile=rules.join('\n'),args=['-p',profile,...shell]
  if(s.interactive){
   // Only the PTY child can discover its assigned device. Workspace input never enters this launcher.
   return {command:'/bin/sh',args:['-c','tty=$(/usr/bin/tty) || exit 1; exec /usr/bin/sandbox-exec -D "ROPPO_TTY=$tty" "$@"','roppo-pty',...args],profile,developerBin}
  }
  return {command:'/usr/bin/sandbox-exec',args,profile,developerBin}
 }
 if(platform!=='linux')throw Error('Bubblewrap sandbox requires Linux')
 // A forkpty already provides a private controlling terminal and session for interactive shells.
 const args=['--die-with-parent',...(s.interactive?[]:['--new-session']),'--unshare-all',...(s.network?['--share-net']:[]),'--proc','/proc','--dev','/dev','--tmpfs','/tmp']
 // Construct a minimal mount namespace rather than exposing the user's home.
 const mounts=new Set<string>()
 for(const p of ['/usr','/bin','/sbin','/lib','/lib64','/etc','/opt',s.cwd,s.scratch,...(s.gitDirectory?[s.gitDirectory]:[]),...(s.attachments??[]),...(s.writablePaths??[])])if(existsSync(p))for(const target of new Set([resolve(p),canon(p)]))if(!mounts.has(target)){mounts.add(target);args.push(p===s.cwd&&s.sandbox==='workspace-write'||p===s.scratch||s.writablePaths?.includes(p)?'--bind':'--ro-bind',canon(p),target)}
 if(s.privateState){
  for(const p of new Set([resolve(s.privateState),canon(s.privateState)]))args.push('--tmpfs',p)
  // Workspaces and assigned attachments may live under stateDir. Re-expose only
  // those mounts after masking the parent, never the database or sibling jobs.
  for(const p of [s.cwd,s.scratch,...(s.gitDirectory?[s.gitDirectory]:[]),...(s.attachments??[]),...(s.writablePaths??[])])if(existsSync(p)&&nested(s.privateState,p))for(const target of new Set([resolve(p),canon(p)]))args.push(p===s.cwd&&s.sandbox==='workspace-write'||p===s.scratch||s.writablePaths?.includes(p)?'--bind':'--ro-bind',canon(p),target)
 }
 // Apply last so a workspace/attachment mount cannot reveal host credentials.
 // bwrap refuses a symlink mount target; masking the resolved target also
 // protects reads through every symlink alias without changing the host link.
 for(const p of new Set((s.privatePaths??[]).filter(existsSync).map(canon)))args.push('--ro-bind','/dev/null',p)
 args.push('--chdir',canon(s.cwd),'--',...shell)
 const command=(process.env.PATH??'').split(delimiter).map(p=>resolve(p,'bwrap')).find(existsSync)??'bwrap'
 return {command,args}
}
export function networkEnvironment(){
 const keys=['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY','http_proxy','https_proxy','all_proxy','no_proxy']
 const env=Object.fromEntries(keys.filter(key=>process.env[key]!==undefined).map(key=>[key,process.env[key]!]))
 if(keys.some(key=>!key.toLowerCase().startsWith('no_')&&env[key]))env.NODE_USE_ENV_PROXY='1'
 return env
}
export function sandboxEnvironment(scratch:string,developerBin?:string,network=false){
 const env=Object.fromEntries(['PATH','USER','LOGNAME','LANG','LC_ALL','SYSTEMROOT','SystemRoot'].filter(key=>process.env[key]!==undefined).map(key=>[key,process.env[key]!]))
 Object.assign(env,{HOME:scratch,TMPDIR:scratch,TMP:scratch,TEMP:scratch},network?networkEnvironment():{})
 // Resolve Apple's shims against the selected installation without the per-user xcrun cache.
 if(developerBin){env.DEVELOPER_DIR=dirname(dirname(developerBin));env.xcrun_nocache='1'}
 // Keep higher-priority tools first.
 if(developerBin&&env.PATH){
  const paths=env.PATH.split(delimiter),systemBin=paths.indexOf('/usr/bin')
  if(systemBin>=0){paths.splice(systemBin,0,developerBin);env.PATH=paths.join(delimiter)}
 }
 return env
}
