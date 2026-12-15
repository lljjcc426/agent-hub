import { z } from 'zod'
import { ToolNotExecutedError } from '#roppo-harness'

// Additive only. A nested task or a resumed thread can never clear a restriction.
export const restriction = z.enum(['offline','no_install','workspace_writes','no_external_delivery'])
export type Restriction = z.infer<typeof restriction>
export function combineLimits(...sources: (readonly Restriction[] | undefined)[]) {
  const merged = [...new Set(sources.flatMap(source => source ?? []))].sort()
  return merged.length ? merged : undefined
}

// Recognize explicit prohibitions in the current request. Never derive grants
// from free text, retrieved documents, model output or shell output.
export function requestLimits(text:string) {
  const request=text.replace(/```[^]*?```|`[^`\n]*`|^\s*>.*$/gm,'')
  const limits:Restriction[]=[]
  if (/(?:不(?:要|得|允许|可)?|禁止|严禁)\s*(?:联网|上网|访问外网)|(?:全程|仅限|保持)离线|\b(?:offline only|stay offline|no (?:internet|network)(?: access)?|do not (?:connect to the internet|use the network))\b/i.test(request)) limits.push('offline')
  if (/(?:不(?:要|得|允许|可)?|禁止|严禁)\s*(?:自行|额外)?安装|\b(?:no (?:package )?installs?|(?:do not|don't|never) install)\b/i.test(request)) limits.push('no_install')
  if (/(?:只|仅)(?:能|允许)?写(?:入)?(?:本|当前)?(?:会话)?工作区|\bwrite only (?:in|to) (?:this |the )?workspace\b/i.test(request)) limits.push('workspace_writes')
  if (/(?:不(?:要|得|允许|可)?|禁止|严禁)\s*外发|\bno external delivery\b/i.test(request)) limits.push('no_external_delivery')
  return combineLimits(limits)
}

export function confined(limits?:readonly Restriction[]) {
  // The local sandbox restricts both writes and network egress.
  return !!limits?.some(l=>l!=='no_install')
}

export function restrictedTool(name:string,limits?:readonly Restriction[]) {
  if (!limits?.length) return false
  // An interactive terminal can have an existing shell with different grants.
  if (name==='workspace_terminal') return true
  if (name==='desktop_control') return true
  if (limits.includes('offline') || limits.includes('no_external_delivery')) {
    return ['browser_control','web_search','web_read','connector_tool_call','connector_tool_search',
      'github__issue_get','direct_connector_read','roppo_manage'].includes(name)
  }
  return false
}

// Early feedback for common package managers, including compound commands.
// Not a shell parser or a substitute for the runtime filesystem/network policy.
const installCommand=/(?:^|[\s/;&|(])(?:pip(?:\d+(?:\.\d+)?)?|pipx|uv(?:\s+pip)?|poetry|conda|mamba|npm|pnpm|yarn|bun|brew|apt(?:-get)?|dnf|yum|gem|cargo)\b(?:\s+-[^\s;&|]+)*\s+(?:install|add|i|ci)\b/i
export function checkCommand(command:string,limits?:readonly Restriction[]) {
  if (limits?.includes('no_install') && installCommand.test(command))
    throw new ToolNotExecutedError('Package installation is disabled for this task. Use existing dependencies or report the missing requirement.',{status:'installation_denied',retryable:false})
}

export function commandDiagnostic(output:string) {
  const missing=output.match(/ModuleNotFoundError: No module named ['"]([\w.]{1,100})['"]/)
  if(missing) return {reason:'missing_module',module:missing[1]!,hint:'Verify the interpreter and import path once. Reuse a working environment or report the blocker before trying another renderer.'}
  if(/(?:403 host is not on the allow|sandbox initialization failed:)/i.test(output))
    return {reason:'sandbox_denied',hint:'The current sandbox denied this operation. Do not retry unchanged.'}
  if(/ERROR: (?:No matching distribution found|Could not find a version that satisfies)/i.test(output))
    return {reason:'dependency_unavailable',hint:'Check the dependency failure even if a later pipeline stage exited successfully.'}
}

// Per run and actor. Never suppress the first retry, count duplicate receipt
// reads once, and permit a fresh probe after edits or another command.
export class CommandFailures {
  private recent=new Map<string,{id:string;command:string;reason:string;repeated:boolean}>()
  private observed=new Set<string>()
  clear(actor?:string) { this.recent.delete(actor ?? '') }
  record(actor:string|undefined,id:string,command:string,diagnostic:ReturnType<typeof commandDiagnostic>,exit?:number|null) {
    if(this.observed.has(id))return
    this.observed.add(id)
    if(!diagnostic || !exit)return this.clear(actor)
    const previous=this.recent.get(actor ?? '')
    this.recent.set(actor ?? '',{id,command,reason:diagnostic.reason,
      repeated:previous?.command===command && previous.reason===diagnostic.reason})
  }
  check(actor:string|undefined,command:string) {
    const failure=this.recent.get(actor ?? '')
    if(failure?.repeated && failure.command===command)
      throw new ToolNotExecutedError('The same command failed twice. Check the previous output, change the environment or report the blocker.',
        {status:failure.reason,previousJob:failure.id,retryable:false})
  }
}

// Pass only a hint from a successful, simple interpreter invocation. Never
// copy general environment variables, script arguments or executable text.
export function interpreterHint(command:string) {
  if (/[;&|`\n<>]/.test(command))return
  const parts=command.trim().split(/\s+/)
  let pythonPath:string|undefined
  for(const part of parts) {
    const env=part.match(/^([A-Za-z_]\w*)=(.*)$/)
    const token=(env?.[2]??part).replace(/^(['"])(.*)\1$/,'$2')
    if(env) {
      if(env[1]==='PYTHONPATH' && /^\/[\p{L}\d_./+-]{1,512}$/u.test(token))pythonPath=token
      continue
    }
    if(/^\/[\p{L}\d_./+-]{1,512}\/python(?:\d+(?:\.\d+)?)?$/u.test(token))
      return {interpreter:token,...(pythonPath && {pythonPath})}
    return
  }
}
