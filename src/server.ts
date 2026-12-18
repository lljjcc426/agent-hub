import {siteIcon} from './chat-site-icons.ts'
import { renderWordPreview } from './connected-apps/word-preview.ts'
import {effortSchema,reasoningControlSchema} from './backend-config.ts'
import { appKinds, isCommunication } from './connected-apps/contract.ts'
import { visibleLinearTeams } from './connected-apps/development.ts'
import { SlackLiveSearch, liveSearchRequest } from './connected-apps/slack-live-search.ts'
import { accessOptions } from './connected-apps/communications-permissions.ts'
import {configuredConnections} from './connector-records.ts'
import {maxInlineImagePixels,messageCharacters} from './execution-limits.ts'
import {TerminalPairing,pairingPage} from './terminal/pairing.ts'
import {projectRoot,projectSource} from './terminal/project.ts'
import {terminalTask} from './terminal/tasks.ts'
import {CapabilityLibrary} from './capability-library.ts'
import {ModelCapabilityCatalog} from './model-capabilities.ts'
import {workerProfiles} from './worker-pool.ts'
import {cliMcpPreview} from './cli-mcp-profile.ts'
import {homedir} from 'node:os'
import {workflowEffectSummary} from './effect-receipt.ts'
import {peopleIndex} from './people-index.ts'
import {assertConnectorResourceAccess} from './connector-resource-access.ts'
import {LocalDiagnostics,LocalDiagnosticError} from './local-diagnostics.ts'
import {artifactCatalog,ArtifactCatalogCursorError} from './artifact-catalog.ts'
import {WorkerTemplates,WorkerTemplateError} from './worker-templates.ts'
import {ConnectorManagement,ConnectorError} from './connector-management.ts'
import {GithubError} from './github-errors.ts'
import {FeishuPairing,feishuGroupSelection} from './feishu-pairing.ts'
import {OfficeBotPairing} from './office-bot-pairing.ts'
import {officeBotKinds} from './office-bot-registration.ts'
import {officeGroupActivatedAt,pairedOfficeBot} from './office-groups.ts'
import {OfficeAuthorization,officeAppKinds} from './office-mcp.ts'
import {kaggleSetup} from './kaggle-mcp.ts'
import {DingtalkSource} from './connectors/dingtalk.ts'
import {WecomSource} from './connectors/wecom.ts'
import {ExecutionTrace,TraceError} from './execution-trace.ts'
import {ResourceUsage} from './resource-usage.ts'
import {isUsageTimeZone} from './usage-statistics.ts'
import {CredentialReferences} from './credential-references.ts'
import {BackendRegistry} from './backends/registry.ts'
import {BackendPluginError} from './backends/plugin-contract.ts'
import {memoryWorkspace,changeMemoryWorkspace} from './memory-workspace.ts'
import {personaFiles,importPersonaFile} from './persona.ts'
import {deploymentMaintenance,DeploymentError} from './deployment-maintenance.ts'
import {requestHostOrigin} from './http-deployment.ts'
import {serveDelegation} from './delegation/server.ts'
import {DelegationError} from './delegation/contract.ts'
import {PluginMarket,MarketError} from './plugin-market.ts'
import {PluginGitHub} from './plugin-github.ts'
import {Ajv2020} from 'ajv/dist/2020.js'
import {decisionConfigSchema} from './decision-config.ts'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import {HttpDrain} from './http-drain.ts'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createReadStream, statSync, readFileSync, writeFileSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import {chatScheduleChange} from './chat-schedules.ts'
import {planningAction} from './chat-planning.ts'
import {validTimeZone} from './turn-context.ts'
import { Runtime } from './runtime.ts'
import { incomingSchema } from './sources.ts'
import { deliverDraft } from './delivery.ts'
import {configSchema,type Config} from './config.ts'
import {randomUUID} from 'node:crypto'
import {readSchema} from './resources.ts'
import {promptStatus} from './prompts.ts'
import {previewModes} from './execution-prompts.ts'
import {configurationSnapshot} from './configuration.ts'
import {SettingsError,patchSchema} from './settings.ts'
import {checkMcpConnection,editMcpConnection,discoverMcpConnection,removeMcpConnection} from './mcp-settings.ts'
import {OpenRouterSetup} from './openrouter-setup.ts'
import {removeModelConnection} from './model-connection-removal.ts'
import {Onboarding,OnboardingError} from './onboarding.ts'
import {atomicPrivateFile} from './managed-config.ts'
import {OperatorSessions} from './operator-session.ts'
import {EntrySetup,entryIds} from './entry-setup.ts'
import {clientIds} from './clients.ts'
import {clientStatus} from './client-status.ts'
import {operatorWorkspace,operatorTask} from './operator-workspace.ts'
import {OperatorAttention} from './operator-attention.ts'
import {PersonalAccount,AccountError,setupAccountSchema,loginAccountSchema,recoverAccountSchema,passwordSchema} from './personal-account.ts'
import {accountPage} from './ui/account.ts'
import {workspaceAssetsPath,workspaceUiAsset,workspaceUiPage} from './ui/workspace-ui-page.ts'
import {clearSidebarPreviews} from './chat-sidebar.ts'
import {isOpenRouter} from './agent-options.ts'
import {ChatError} from './chat.ts'
import {goalControl,observationControl} from './roppo-goals.ts'
import {roppoAssistantCreate,roppoRoomRename,roppoUserPost,roppoCreate,roppoMembers} from './chat-roppos.ts'
import {listWorkbenchFiles,readWorkbenchFile} from './chat-workbench-files.ts'
import {chatTerminalRequest,terminalPath} from './chat-terminal-http.ts'
import {openWorkerPatch,sendWorkerPatch,revealLocalFile,revealRetainedDelivery,sendRetainedDelivery} from './chat-file-http.ts'
import {heartbeatChange} from './heartbeat.ts'
import {changeChatPersonalization,chatPersonalizationChange} from './chat-personalization.ts'
import {chatUploadLimits} from './chat-attachments.ts'
import {BrowserError} from './browser-contract.ts'
import {browserRequest} from './browser-http.ts'
import {serveWebhooks} from './webhook-http.ts'
import {WebhookError} from './webhook-protocol.ts'
import {enabledView,viewCatalog,viewArtifactReference,viewVersion} from './workspace-view-package.ts'
import {viewQuerySchema,workspaceViewData} from './workspace-view-data.ts'

const directModelChoice=z.object({backendId:z.string().min(1).max(100),model:z.string().trim().min(1).max(300).optional(),effort:effortSchema.nullable().optional(),reasoningControl:reasoningControlSchema.optional()}).strict()
const chatTimeZone = z.string().max(100).transform(value => validTimeZone(value) ? value : undefined).optional()
const approvalIdSchema = z.union([z.string().uuid(),z.string().regex(/^permission:[a-f0-9]{64}$/)])

// Retired documents must stay absent even before login. Keep POST API routes
// (in particular /router-proactive) separate from the former GET pages.
const retiredPages = new Set(['/configure','/account','/usage','/router-management','/router-proactive',
  '/memory-workbench','/webhook-workbench','/api-usage/view','/chat-assets'])

function settingsAuthorizationPage(res:ServerResponse,accepted:boolean){
  res.writeHead(accepted?200:400,{'content-type':'text/html; charset=utf-8','content-security-policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'"})
  const message=accepted?'请关闭此页签，在设置面板查看授权结果。':'授权没有完成，请在设置面板重新发起授权。'
  res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>返回 Roppo 设置</title><main><h1>已回到 Roppo</h1><p>'+message+'</p></main></html>')
}

export async function serve(runtime: Runtime,options:{configurationPreview?:boolean;createRuntime?:(config:Config,activationId?:string,startupSourceIds?:readonly string[])=>Runtime|Promise<Runtime>;pluginGitHub?:PluginGitHub;clientHome?:string;clientName?:string}={}) {
  const tokenPath = join(runtime.config.stateDir, 'access-token')
  const connectionFile=join(runtime.config.stateDir,'connection.json')
  const slackLiveSearch=new SlackLiveSearch(()=>runtime)
  const library=new CapabilityLibrary(options.clientHome)
  runtime.direct.skillCatalog=library
  const modelCapabilities=new ModelCapabilityCatalog()
  const account=new PersonalAccount(runtime.config.stateDir,Date.now,runtime.config.http?.publicOrigin)
  const terminalPairs=new TerminalPairing()
  let changing=false,unavailable=false,runtimeClosed=false,endpoint='',stopping=false,closingRuntime:Promise<void>|undefined
  let delegationServer:Awaited<ReturnType<typeof serveDelegation>>|undefined
  const onboarding=new Onboarding(()=>runtime,options.configurationPreview===true)
  const openRouterSetup=new OpenRouterSetup(onboarding)
  const feishuPairing=new FeishuPairing(()=>runtime,onboarding,join(runtime.config.stateDir,'setup','feishu-pairing.json'))
  const officePairing=new OfficeBotPairing(()=>runtime,onboarding)
  const officeAuthorization=new OfficeAuthorization(()=>runtime.officeMcp,async (signal,save)=>{
    while(changing&&!stopping&&!unavailable)await delay(200,undefined,{signal,ref:false})
    signal.throwIfAborted()
    if(stopping||unavailable||runtimeClosed)throw new OnboardingError('configuration_busy','The host is unavailable.',503)
    save(runtime.officeMcp)
  })
  const sessions=new OperatorSessions(),entries=new EntrySetup(()=>runtime,onboarding,()=>endpoint,options.configurationPreview===true,options.clientHome,options.clientName)
  async function stopRuntime(){if(!runtimeClosed){library.close(runtime);runtimeClosed=true;closingRuntime=(async()=>{await delegationServer?.close();delegationServer=undefined;await runtime.close()})()}await closingRuntime}
  const localDiagnostics=new LocalDiagnostics(()=>runtime)
  const market=new PluginMarket(()=>runtime,options.pluginGitHub)
  const templates=new WorkerTemplates(()=>runtime),connectors=new ConnectorManagement(()=>runtime),trace=new ExecutionTrace(()=>runtime)
  async function rebuild(config:Config,activationId?:string){
    const startupSourceIds=runtime.startupSourceIds
    await stopRuntime()
    if(stopping)throw Error('Host is stopping')
    const next=await (options.createRuntime?options.createRuntime(configSchema.parse(config),activationId,startupSourceIds):Runtime.create(configSchema.parse(config),{pluginActivation:activationId,startupSourceIds}))
    runtime=next;runtime.direct.skillCatalog=library;runtimeClosed=false;closingRuntime=undefined;runtime.endpoint=endpoint;delegationServer=runtime.delegation.enabled?await serveDelegation(runtime.delegation,runtime.delegation.preferredPort):undefined;runtime.start()
  }
  let token: string
  try { token = readFileSync(tokenPath, 'utf8').trim() }
  catch { token = randomBytes(32).toString('hex'); writeFileSync(tokenPath, token, { mode: 0o600, flag: 'wx' }) }
  const watchdogTokenPath=join(runtime.config.stateDir,'watchdog-access-token')
  let watchdogToken:string
  try{watchdogToken=readFileSync(watchdogTokenPath,'utf8').trim()}catch{watchdogToken=randomBytes(32).toString('hex');writeFileSync(watchdogTokenPath,watchdogToken,{mode:0o600,flag:'wx'})}
  const server = createServer((request, response) => { void handle(request, response).catch(error => {
    if(response.headersSent){response.end();return}
    if(error instanceof ConnectorError){send(response,error.status,{code:error.code,error:error.code,...(error.issues?.length?{issues:error.issues}:{})});return}
    if(error instanceof GithubError){send(response,error.code==='conflict'?409:error.code==='rate_limited'?429:400,{code:error.code,error:error.message});return}
    if(error instanceof WorkerTemplateError||error instanceof TraceError||error instanceof LocalDiagnosticError){send(response,error.status,{code:error.code,error:error.code});return}
    if(error instanceof DeploymentError){send(response,error.status,{code:error.code,error:error.message});return}
    if(error instanceof MarketError){if(error.code==='market_recovery_required')unavailable=true;send(response,error.status,{error:error.message,code:error.code});return}
    if(error instanceof WebhookError){send(response,error.status,{code:error.code});return}
    if(error instanceof ChatError||error instanceof BrowserError){send(response,error.status,{error:error.message,code:error.code});return}
    if(error instanceof AccountError){send(response,error.status,{error:error.message,code:error.code});return}
    if(error instanceof OnboardingError){if(error.code==='setup_recovery_required')unavailable=true;send(response,error.status,{error:error.message,code:error.code});return}
    if(error instanceof DelegationError){send(response,error.status,{error:error.code,code:error.code});return}
    if(error instanceof SettingsError){send(response,error.status,{error:error.message,code:error.code,...(error.code==='settings_conflict'?{currentRevision:runtime.settings.current().revision}:{})});return}
    if(error instanceof z.ZodError){send(response,400,{error:'Configuration or request validation failed',code:'validation_error',issues:error.issues.map(issue=>({path:issue.path,message:issue.message}))});return}
    send(response,400,{error:String(error).slice(0,500),code:'request_failed'})
  }) })
  function authorized(request: IncomingMessage, secret = token): boolean {
    const actual = Buffer.from(request.headers.authorization ?? '')
    const expected = Buffer.from('Bearer ' + secret)
    return actual.length === expected.length && timingSafeEqual(actual, expected)
  }
  async function body(request: IncomingMessage): Promise<any> {
    const chunks: Buffer[] = []
    let bytes = 0
    for await (const chunk of request) {
      bytes += chunk.length
      if (bytes > 4 * 1024 * 1024) throw new Error('JSON request exceeds 4 MiB')
      chunks.push(chunk)
    }
    try{return JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{throw Error('Request body must be valid JSON')}
  }
  function communicationCookieName(kind:string,origin:string) {
    return (origin.startsWith('https://')?'__Host-':'')+'roppo-connect-'+kind
  }
  function communicationCookie(kind:string,origin:string,value:string,age:number) {
    return communicationCookieName(kind,origin)+'='+value+'; Path='+(origin.startsWith('https://')?'/':'/api/connected-apps/'+kind+'/callback')+'; HttpOnly; SameSite=Lax; Max-Age='+age+
      (origin.startsWith('https://')?'; Secure':'')
  }
  function requireCurrentOperator(req: IncomingMessage) {
    if(stopping||changing||unavailable)throw new OnboardingError('configuration_busy','The host is changing configuration.',503)
    if(!authorized(req)&&!(account.configured?account.authorized(req):sessions.authorized(req)))throw new AccountError('operator_session_ended','Operator session ended',401)
  }
  function requireApplyOperator(req:IncomingMessage){
    if(stopping||unavailable)throw new OnboardingError('configuration_busy','The host is unavailable.',503)
    if(!authorized(req)&&!(account.configured?account.authorized(req):sessions.authorized(req)))throw new OnboardingError('operator_session_ended','Operator session ended',401)
  }
  const httpDrain=new HttpDrain(server)
  async function operatorBody(req: IncomingMessage) {
    const input=await body(req)
    requireCurrentOperator(req)
    return input
  }
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const path = new URL(req.url!, 'http://localhost').pathname
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('referrer-policy','no-referrer')
    let requestOrigin=''
    try{requestOrigin=requestHostOrigin(req.headers.host,endpoint,runtime.config.http?.publicOrigin)}catch{send(res,403,{error:'Use this host’s local origin',code:'host_origin_required'});return}
    if(['POST','PATCH','DELETE'].includes(req.method??'')&&req.headers.origin&&req.headers.origin!==requestOrigin){send(res,403,{error:'Use this page’s own origin',code:'same_origin_required'});return}
    const browserOperator=account.configured?account.authorized(req):sessions.authorized(req)
    const local=['::1','127.0.0.1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress??'') &&
      ['localhost','127.0.0.1','[::1]'].includes(new URL(requestOrigin).hostname)
    const localDesktop=local&&!options.configurationPreview&&!req.headers.forwarded&&!req.headers['x-forwarded-for']&&!req.headers['x-real-ip']
    const routerCallback=/^\/model-connections\/openrouter\/callback\/([a-f0-9-]{36})$/.exec(path)
    if(routerCallback&&req.method==='GET'){
      // A cross-site redirect lacks the Strict operator cookie. The short-lived Lax
      // cookie only authorizes the exchange. Reading or saving still needs a session.
      const accepted=!options.configurationPreview&&!stopping&&!changing&&!unavailable&&
        await openRouterSetup.callback(req,requestOrigin,routerCallback[1]!)
      settingsAuthorizationPage(res,accepted)
      return
    }
    const appRoute=/^\/api\/connected-apps\/([a-z]+)\/(callback|start|disconnect|bind|remove|client)$/.exec(path)
    const appKind=appKinds.find(k=>k===appRoute?.[1])
    if (appKind && (isCommunication(appKind) || appKind==='github') && appRoute?.[2]==='callback' && req.method==='GET') {
      const params=new URL(req.url!,requestOrigin).searchParams
      const live=!options.configurationPreview && !stopping && !changing && !unavailable
      const key=communicationCookieName(appKind,requestOrigin)
      const cookies=(req.headers.cookie??'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(key+'='))
      const browserNonce=cookies.length===1?cookies[0]!.slice(key.length+1):undefined
      const relay=live && appKind!=='github' && runtime.communicationAccounts.browserRelay(appKind,requestOrigin,params)
      const ok=live && !relay && (appKind==='github'
        ? await runtime.github.oauth.callback(requestOrigin,params,browserNonce,(...args)=>runtime.github.completeOAuth(...args))
        : await runtime.communicationAccounts.callback(appKind,requestOrigin,params,browserNonce))
      if(ok)res.setHeader('set-cookie',communicationCookie(appKind,requestOrigin,'',0))
      // Some providers first return to a public callback and must finish on
      // the initiating origin. Only this protocol relay needs a redirect.
      if(relay){res.writeHead(303,{location:relay,'referrer-policy':'no-referrer'});res.end();return}
      settingsAuthorizationPage(res,ok)
      return
    }
    const officeConnector=/^\/api\/connectors\/(dingtalk|wecom|linear|notion|kaggle)\/(setup(?:\/(?:start|apply|verify|cancel))?|disconnect|callback)$/.exec(path)
    const callbackApp=officeConnector?.[2]==='callback'&&officeAppKinds.find(kind=>kind===officeConnector[1])
    if(callbackApp&&req.method==='GET'){
      const params=new URL(req.url!,requestOrigin).searchParams
      const accepted=!options.configurationPreview&&!stopping&&!changing&&!unavailable&&
        officeAuthorization.callback(callbackApp,requestOrigin,params)
      settingsAuthorizationPage(res,accepted)
      return
    }
    if(path==='/terminal/pair' || path.startsWith('/api/terminal/pair/')){
      if(!local||options.configurationPreview){send(res,403,{code:'local_host_required'});return}
      if(path==='/terminal/pair'&&req.method==='GET'){
        res.writeHead(200,{'content-type':'text/html; charset=utf-8','content-security-policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"})
        res.end(pairingPage);return
      }
      if(req.method==='POST'&&path==='/api/terminal/pair/approve'&&req.headers.origin===requestOrigin){
        const {id}=z.object({id:z.string().regex(/^[a-f0-9]{32}$/)}).strict().parse(await body(req))
        terminalPairs.approve(id,()=>account.issueTerminal(req));send(res,200,{ok:true});return
      }
      if(req.method==='POST'&&!req.headers.origin&&path==='/api/terminal/pair/start'){
        if(!account.configured){send(res,409,{code:'account_setup_required',error:'Set up your local Roppo account first.'});return}
        send(res,201,terminalPairs.start());return
      }
      if(req.method==='POST'&&!req.headers.origin&&path==='/api/terminal/pair/claim'){
        const {id,secret}=z.object({id:z.string().length(32),secret:z.string().length(64)}).strict().parse(await body(req))
        send(res,200,terminalPairs.claim(id,secret));return
      }
      send(res,403,{code:'pair_request_invalid'});return
    }
    if(req.method==='GET'||req.method==='HEAD'){
      const pagePath=path.replace(/\/+$/,'')
      if(retiredPages.has(pagePath)||path.startsWith('/chat-assets/')||
        ((path==='/chat'||path==='/')&&new URL(req.url!,requestOrigin).searchParams.getAll('view').includes('classic'))){
        send(res,404,{code:'not_found'});return
      }
    }
    if((req.method==='GET'||req.method==='HEAD')&&path.startsWith(workspaceAssetsPath)){
      const asset=workspaceUiAsset(path.slice(workspaceAssetsPath.length))
      if(!asset){send(res,404,{code:'not_found'});return}
      res.writeHead(200,{'content-type':asset.type,'cache-control':'public, max-age=31536000, immutable'})
      res.end(req.method==='HEAD'?undefined:asset.bytes);return
    }
    if((req.method==='GET'||req.method==='HEAD')&&(path==='/'||path==='/chat'||path==='/auth')){
      const page=path==='/auth'||!account.authorized(req)?accountPage:workspaceUiPage()
      if(!page){send(res,503,{code:'workspace_unavailable',error:'Build the workspace UI before starting Roppo.'});return}
      res.setHeader('content-security-policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'")
      res.setHeader('content-type','text/html; charset=utf-8')
      res.end(req.method==='HEAD'?undefined:page);return
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && path === '/health') { send(res, 200, { ok: !unavailable, version: '0.11.0',...(changing?{restarting:true}:{}) }); return }
    if(req.method==='GET'&&path==='/connect-info'){
      if(account.configured&&!browserOperator&&!authorized(req)){send(res,401,{code:'account_login_required'});return}
      send(res,200,{connectionFile,preview:options.configurationPreview===true});return
    }
    if(req.method==='GET'&&path==='/session'){send(res,200,{operator:authorized(req)||browserOperator,...(account.configured?{account:account.status(req)}:{})});return}
    if(req.method==='GET'&&path==='/account/status'){send(res,200,account.status(req,authorized(req)||sessions.authorized(req)));return}
    if(req.method==='POST'&&path.startsWith('/account/')){
      if(req.headers.origin!==requestOrigin&&!authorized(req)){send(res,403,{code:'same_origin_required'});return}
      if(path==='/account/setup'){
        if(!authorized(req)&&!sessions.authorized(req))throw new AccountError('account_setup_link_required','Open the setup link printed by the local launcher.',403)
        const result=await account.setup(setupAccountSchema.parse(await body(req)),res)
        sessions.revokeAll();send(res,201,result);return
      }
      if(path==='/account/login'){send(res,200,await account.login(loginAccountSchema.parse(await body(req)),res));return}
      if(path==='/account/recover'){send(res,200,await account.recover(recoverAccountSchema.parse(await body(req)),res));return}
      if(!account.authorized(req))throw new AccountError('account_login_required','Sign in to your account.',401)
      if(path==='/account/logout'||path==='/account/logout-all'){send(res,200,account.logout(req,res,path==='/account/logout-all'));clearSidebarPreviews(runtime);return}
      if(path==='/account/profile'){
        const input=z.object({displayName:z.string().trim().min(1).max(60)}).strict().parse(await body(req));send(res,200,account.updateProfile(req,input.displayName));return
      }
      if(path==='/account/password'){
        const input=z.object({currentPassword:z.string().min(1).max(128),password:passwordSchema}).strict().parse(await body(req));send(res,200,await account.changePassword(req,res,input.currentPassword,input.password));return
      }
      if(path==='/account/recovery-code'){
        const input=z.object({currentPassword:z.string().min(1).max(128)}).strict().parse(await body(req));send(res,200,await account.replaceRecovery(req,input.currentPassword));return
      }
      send(res,404,{code:'not_found'});return
    }
    if(req.method==='POST'&&path==='/pair'){
      if(req.headers.origin!==requestOrigin){send(res,403,{code:'same_origin_required'});return}
      const input=z.object({code:z.string().min(32).max(100)}).strict().parse(await body(req))
      const paired=account.configured?sessions.consume(input.code):sessions.pair(input.code,res)
      send(res,paired?200:401,{operator:paired&&(!account.configured||account.authorized(req)),...(account.configured?{loginRequired:!account.authorized(req)}:{}),...(!paired?{code:'pair_expired'}:{})});return
    }
    if(req.method==='GET'&&path==='/entry-guide'){send(res,200,entries.publicGuide());return}
    if(req.method==='POST'&&path==='/entry-guide'){const input=z.object({invite:z.string().min(20).max(100)}).strict().parse(await body(req));send(res,200,await entries.invitation(input.invite));return}
    // Session revocation stays available while an apply waits for quiescence.
    if(req.method==='POST'&&path==='/logout'){
      if(!authorized(req)&&!browserOperator){send(res,401,{code:'token_required'});return}
      if(!authorized(req)&&req.headers.origin!==requestOrigin){send(res,403,{code:'same_origin_required'});return}
      if(account.configured)account.logout(req,res);else sessions.logout(req,res);clearSidebarPreviews(runtime);send(res,200,{operator:false});return
    }
    if(changing||unavailable){send(res,503,{error:'The host is applying configuration. Please try again shortly.',code:unavailable?'setup_recovery_required':'configuration_restarting'});return}
    const operator=authorized(req)||browserOperator
    if(['POST','PATCH','DELETE'].includes(req.method??'')&&!authorized(req)&&browserOperator&&req.headers.origin!==requestOrigin){send(res,403,{code:'same_origin_required'});return}
    if(options.configurationPreview&&req.method==='POST'&&!['/model-connections/check','/model-connections/models','/settings','/prompt-preview','/setup-check','/onboarding/plan','/onboarding/check','/onboarding/apply','/entry-setup/probe','/entry-setup/plan','/entry-setup/apply','/entry-setup/model/plan','/entry-setup/model/check','/entry-setup/model/apply','/entry-setup/verification','/operator-link','/logout'].includes(path)){
      if(!operator){send(res,401,{error:'Access token required',code:'token_required'});return}
      send(res,403,{error:'This configuration preview cannot execute work or external actions',code:'preview_restricted'});return
    }
    if(req.method==='POST'&&path==='/worker'){
      const input=z.object({name:z.string(),args:z.unknown()}).strict().parse(await body(req))
      const owner=runtime.workerTools.authenticate(req.headers.authorization,input.name,input.args)
      send(res,200,await runtime.workerTools.call(owner,input.name,input.args));return
    }
    // Connector identities may only submit to their configured source.
    if (req.method === 'POST' && path.startsWith('/events/')) {
      const id = decodeURIComponent(path.slice('/events/'.length))
      const receivingRuntime = runtime
      const adapter = receivingRuntime.sources.get(id)
      const source = adapter?.config
      const secret = source?.tokenEnv && process.env[source.tokenEnv]
      if (!source || source.kind === 'local' || !secret || !authorized(req, secret)) { send(res, 401, { error: 'Unauthorized connector' }); return }
      const input = z.object({ actor: z.string().min(1).max(300), human: z.boolean(), event: incomingSchema }).strict().parse(await body(req))
      if((adapter instanceof DingtalkSource||adapter instanceof WecomSource)&&pairedOfficeBot(source)){
        const {event}=input
        if(runtime!==receivingRuntime||changing||unavailable||runtimeClosed||stopping){
          send(res,503,{code:'configuration_restarting'});return
        }
        if(event.addressed||!event.scope||!event.at||!runtime.sourceRegistry.allowsScope(source,event.scope)||!adapter.validThread(event.thread)){
          send(res,400,{code:'office_group_event_invalid'});return
        }
        const at=Date.parse(event.at)
        if(!Number.isFinite(at)||at>Date.now()+60_000){send(res,400,{code:'office_group_event_stale'});return}
        const activeAt=officeGroupActivatedAt(runtime.store,source.id,event.scope)
        if(activeAt===undefined||at<activeAt){
          send(res,202,{disposition:'ignored',reason:'office_group_before_activation'});return
        }
        const outcome=adapter.observe(event,input.actor,input.human)
        send(res,outcome&&typeof outcome==='object'&&'disposition'in outcome&&outcome.disposition==='unavailable'?503:202,outcome)
        return
      }
      send(res, 202, runtime.receive(id, input.actor, input.event, input.human))
      return
    }
    if(path==='/watchdog/snapshot'||path==='/watchdog/recover'||path==='/watchdog/heartbeat'){
      if(!authorized(req,watchdogToken)){send(res,401,{error:'Dedicated watchdog credential required'});return}
      if(req.method==='GET'&&path==='/watchdog/snapshot'){send(res,200,runtime.watchdog.snapshot(true));return}
      if(req.method==='POST'&&path==='/watchdog/recover'){send(res,200,runtime.watchdog.accept(await body(req)));return}
      if(req.method==='POST'&&path==='/watchdog/heartbeat'){
        const value=z.object({at:z.number(),instanceId:z.string(),observed:z.number().int().nonnegative(),unavailable:z.number().int().nonnegative(),reviews:z.number().int().nonnegative(),pending:z.number().int().nonnegative()}).strict().parse(await body(req))
        if(value.instanceId!==runtime.watchdog.instanceId)throw Error('Watchdog heartbeat belongs to an old host')
        runtime.store.put('health','watchdog',{...value,receivedAt:Date.now()});send(res,200,{ok:true});return
      }
      send(res,405,{error:'Method not allowed'});return
    }
    if (!operator) { send(res, 401, { error: 'Operator access required',code:'token_required' }); return }
    if(req.method==='POST'&&path.startsWith('/api/terminal/')){
      const owner=account.status(req).user?.id
      if(!owner){send(res,401,{code:'account_login_required'});return}
      const raw=await operatorBody(req)
      if(path==='/api/terminal/logout'){account.revokeTerminal(req);send(res,200,{ok:true});return}
      if(path==='/api/terminal/tasks'){
        const input=z.object({conversation:z.string().uuid(),ticket:z.string().min(1).max(500),action:z.enum(['diff','stop','approvals','answer']),approval:approvalIdSchema.optional(),answer:z.unknown().optional()}).strict().parse(raw)
        send(res,200,await terminalTask(runtime,owner,input));return
      }
      if(path==='/api/terminal/projects'||path==='/api/terminal/conversations'){
        const {cwd,trust,executionMode}=z.object({executionMode:z.enum(['direct','team']).optional(),cwd:z.string().min(1).max(4096),trust:z.boolean().optional()}).strict().parse(raw)
        const project=await projectRoot(cwd,runtime.config.sources)
        requireCurrentOperator(req)
        const {source,registered}=projectSource(runtime.config,project,id=>runtime.chat.acceptsProjectSource(id,executionMode))
        if(!registered&&trust&&path==='/api/terminal/projects'){
          const plan=onboarding.sourcePlan(runtime.settings.current().revision,source)
          changing=true
          try{await onboarding.apply(plan.id,rebuild)}finally{changing=false}
        }else if(!registered&&path==='/api/terminal/conversations'){send(res,409,{code:'project_not_registered'});return}
        if(path==='/api/terminal/conversations'){send(res,201,runtime.chat.create(owner,{cwd:project.cwd,sourceId:source.id},executionMode));return}
        send(res,200,{...project,registered:registered||trust===true,sandbox:executionMode==='direct'?runtime.direct.workspaces.sandbox:source.sandbox});return
      }
      send(res,404,{code:'not_found'});return
    }
    if(path==='/api/credential-references'){
      requireCurrentOperator(req)
      if(req.method!=='GET'){send(res,405,{code:'method_not_allowed'});return}
      if(req.url!.includes('?')){send(res,400,{code:'credential_references_query_invalid'});return}
      try{send(res,200,new CredentialReferences(()=>runtime).snapshot())}catch{send(res,503,{code:'credential_references_unavailable'})};return
    }
    if(path==='/api/resource-usage'){
      requireCurrentOperator(req)
      if(req.method!=='GET'){send(res,405,{code:'method_not_allowed'});return}
      if(new URL(req.url!,requestOrigin).search!==''){send(res,400,{code:'resource_usage_query_invalid'});return}
      try{send(res,200,new ResourceUsage(()=>runtime).snapshot())}catch{send(res,503,{code:'resource_usage_unavailable'})};return
    }
    if(path==='/api/usage-statistics'){
      requireCurrentOperator(req)
      if(req.method!=='GET'){send(res,405,{code:'method_not_allowed'});return}
      const query=z.object({
        days:z.enum(['7','30']).default('7'),
        overview:z.literal('year').optional(),
        timeZone:z.string().max(100).refine(isUsageTimeZone).default('UTC'),
      }).strict().safeParse(Object.fromEntries(new URL(req.url!,requestOrigin).searchParams))
      if(!query.success){send(res,400,{code:'usage_statistics_query_invalid'});return}
      res.setHeader('cache-control','no-store')
      try{
        send(res,200,runtime.usage.statistics(query.data.days==='30'?30:7,query.data.timeZone,Date.now(),query.data.overview==='year'))
      }catch{send(res,503,{code:'usage_statistics_unavailable'})}
      return
    }
    if(path==='/api/scheduler-status'){
      requireCurrentOperator(req)
      if(req.method!=='GET'){send(res,405,{code:'method_not_allowed'});return}
      try{send(res,200,runtime.schedulerStatus())}catch{send(res,503,{code:'scheduler_status_unavailable'})};return
    }
    if(path==='/api/chat/heartbeat'){
      requireCurrentOperator(req)
      if(req.method==='GET'){send(res,200,runtime.heartbeat.snapshot());return}
      if(req.method==='PATCH'){
        if(options.configurationPreview){send(res,403,{code:'preview_restricted'});return}
        const result=runtime.heartbeat.change(heartbeatChange.parse(await operatorBody(req)))
        if(!result){send(res,409,{code:'schedule_conflict'});return}
        send(res,200,result);return
      }
      send(res,405,{code:'method_not_allowed'});return
    }
    if(path==='/api/worker-templates'||path.startsWith('/api/worker-templates/')){
      requireCurrentOperator(req)
      if(path==='/api/worker-templates'&&req.method==='GET'){send(res,200,templates.snapshot());return}
      if(req.method!=='POST'){send(res,405,{code:'method_not_allowed'});return}
      const input=await operatorBody(req)
      if(path==='/api/worker-templates/compatibility'){if(new URL(req.url!,requestOrigin).search!==''){send(res,400,{code:'template_validation_failed'});return};send(res,200,templates.compatibility(input));return}
      if(path==='/api/worker-templates/preview'){send(res,200,templates.preview(input));return}
      if(path==='/api/worker-templates/install'){send(res,200,templates.install(input));return}
      if(path==='/api/worker-templates/export'){send(res,200,templates.export(input));return}
      if(path==='/api/worker-templates/remove'){send(res,200,templates.remove(input));return}
      if(path==='/api/worker-templates/create'){send(res,200,await templates.create(input));return}
      send(res,404,{code:'not_found'});return
    }
    if(path==='/api/people-index'){
      requireCurrentOperator(req)
      res.setHeader('cache-control','no-store')
      if(options.configurationPreview){send(res,403,{code:'preview_restricted'});return}
      if(req.method!=='GET'){send(res,405,{code:'method_not_allowed'});return}
      const query=new URL(req.url!,requestOrigin).searchParams,entryId=query.get('entryId'),actorId=query.get('actorId')
      if(!entryId||!/^[a-f0-9]{64}$/.test(entryId)||query.getAll('entryId').length!==1||
        query.getAll('actorId').length>1||[...query.keys()].some(key=>key!=='entryId'&&key!=='actorId')||
        actorId!==null&&(actorId.length<1||actorId.length>300)){send(res,400,{code:'people_index_query_invalid'});return}
      send(res,200,peopleIndex(runtime,entryId,actorId??undefined));return
    }
    if(path==='/api/local-diagnostics'||path==='/api/local-diagnostics/probe'){
      requireCurrentOperator(req)
      if(new URL(req.url!,requestOrigin).search!==''){send(res,400,{code:'local_diagnostics_query_invalid'});return}
      if(req.method==='GET'&&path==='/api/local-diagnostics'){send(res,200,localDiagnostics.snapshot());return}
      if(req.method==='POST'&&path==='/api/local-diagnostics/probe'){send(res,200,await localDiagnostics.check(await operatorBody(req),()=>requireCurrentOperator(req)));return}
      send(res,405,{code:'method_not_allowed'});return
    }
    if(path==='/api/settings/devices'||path==='/api/settings/devices/check'){
      if(!localDesktop||!browserOperator){send(res,403,{code:'local_host_required',error:'Manage devices from a signed-in browser on this computer.'});return}
      const owner=account.status(req).user?.id??'local-operator'
      const devices=runtime.devices
      const assertSession=()=>{
        requireCurrentOperator(req)
        if(runtime.devices!==devices||!(account.configured?account.authorized(req):sessions.authorized(req))||
          (account.status(req).user?.id??'local-operator')!==owner)throw new AccountError('operator_session_ended','Operator session ended',401)
      }
      if(req.method==='GET'&&path==='/api/settings/devices'){send(res,200,devices.inventory(owner));return}
      if(req.method!=='POST'){send(res,405,{code:'method_not_allowed'});return}
      if(req.headers.origin!==requestOrigin){send(res,403,{code:'same_origin_required'});return}
      const input=await operatorBody(req)
      assertSession()
      const stop=new AbortController()
      res.once('close',()=>stop.abort())
      if(path.endsWith('/check')){
        const result=await devices.check(owner,input,stop.signal,assertSession)
        assertSession()
        send(res,200,result);return
      }
      const saved=await devices.update(owner,input,assertSession,stop.signal)
      assertSession()
      send(res,200,saved);return
    }
    if(path==='/api/connected-apps' || path.startsWith('/api/connected-apps/')){
      requireCurrentOperator(req)
      const owner=account.status(req).user?.id??'local-operator'
      const apps=runtime.connectedApps
      if(path==='/api/connected-apps' && req.method==='GET'){
        send(res,200,{...apps.inventory(owner),settingsRevision:runtime.settings.current().revision});return
      }
      if (options.configurationPreview){send(res,403,{code:'preview_restricted'});return}
      if (path==='/api/connected-apps/github/repositories' && req.method==='GET'){
        send(res,200,await runtime.github.visibleRepositories(()=>requireCurrentOperator(req),AbortSignal.timeout(15000)));return
      }
      if (path==='/api/connected-apps/linear/teams' && req.method==='GET'){
        const teams=await visibleLinearTeams(runtime,owner,()=>requireCurrentOperator(req),AbortSignal.timeout(15000))
        send(res,200,teams);return
      }
      if(req.method!=='POST'){send(res,405,{code:'method_not_allowed'});return}
      const input=await operatorBody(req)
      if(path==='/api/connected-apps/slack/search'){
        const authorize=()=>{
          requireCurrentOperator(req)
          if(req.headers.origin!==requestOrigin || !(account.configured?account.authorized(req):sessions.authorized(req)) || (account.status(req).user?.id??'local-operator')!==owner)
            throw new OnboardingError('live_browser_required','Open Slack search in your signed-in browser.',403)
        }
        const stop=new AbortController()
        const closed=()=>stop.abort()
        res.once('close',closed)
        try{
          const page=await slackLiveSearch.page(owner,liveSearchRequest.parse(input),authorize,AbortSignal.any([stop.signal,AbortSignal.timeout(70000)]))
          authorize()
          res.setHeader('cache-control','private, no-store')
          send(res,200,page)
        }finally{res.off('close',closed)}
        return
      }
      if(appKind==='github' && appRoute?.[2]==='start'){
        z.object({inSettings:z.boolean().optional()}).strict().parse(input)
        const initiatingRuntime=runtime
        const started=runtime.github.oauth.start(owner,requestOrigin,()=>{
          requireCurrentOperator(req)
          if(runtime!==initiatingRuntime || (account.status(req).user?.id??'local-operator')!==owner)throw new GithubError('auth_required')
        })
        res.setHeader('set-cookie',communicationCookie('github',requestOrigin,started.browserNonce,600))
        send(res,200,{url:started.url});return
      }
      if(appKind==='github' && appRoute?.[2]==='client'){
        runtime.github.oauth.configure(input);send(res,200,{configured:true});return
      }
      if(appKind==='github' && (appRoute?.[2]==='bind' || appRoute?.[2]==='remove')){
        send(res,410,{code:'github_oauth_required'});return
      }
      if(path==='/api/connected-apps/network'){
        const {revision}=z.object({revision:z.number().int().nonnegative()}).strict().parse(input)
        runtime.updateSettings(revision,{work:{...runtime.config.work,network:true}})
      }else if (appKind && appRoute?.[2]==='bind'){
        const {resource,version}=z.object({resource:z.string().trim().max(2048).default(''),version:z.number().int().nonnegative()}).strict().parse(input)
        apps.save(owner,appKind,resource,version)
      }else if(appKind && appRoute?.[2]==='remove'){
        const {id,version}=z.object({id:z.string().max(100),version:z.number().int().nonnegative()}).strict().parse(input)
        if(!apps.settings(owner).bindings.some(b=>b.id===id && b.kind===appKind)){send(res,404,{code:'not_found'});return}
        apps.remove(owner,id,version)
      }else if(appKind && isCommunication(appKind) && appRoute?.[2]==='start'){
        const {allowWrite,...access}=accessOptions.extend({allowWrite:z.boolean().default(false)}).parse(input)
        const version=apps.settings(owner).version
        const enable=()=>{
          if(apps.settings(owner).version===version && runtime.config.work.network) apps.save(owner,appKind,'',version)
        }
        const started=runtime.communicationAccounts.start(appKind,owner,requestOrigin,()=>requireCurrentOperator(req),allowWrite,enable,access)
        res.setHeader('set-cookie',communicationCookie(appKind,requestOrigin,started.browserNonce,600))
        send(res,200,{url:started.url});return
      }else if(appKind && isCommunication(appKind) && appRoute?.[2]==='client'){
        const registration=z.object({clientId:z.string().min(1).max(512),clientSecret:z.string().max(16000).optional(),redirectUri:z.string().url().max(1000).optional()}).strict().parse(input)
        runtime.communicationAccounts.configure(appKind,registration.clientId,registration.clientSecret,registration.redirectUri)
      }else if(appKind && isCommunication(appKind) && appRoute?.[2]==='disconnect'){
        z.object({}).strict().parse(input)
        runtime.communicationAccounts.disconnect(appKind,owner)
      }else{send(res,404,{code:'not_found'});return}
      send(res,200,{...apps.inventory(owner),settingsRevision:runtime.settings.current().revision});return
    }
    if(officeConnector){
      const kind=officeConnector[1],action=officeConnector[2]
      const app=officeAppKinds.find(value=>value===kind),bot=officeBotKinds.find(value=>value===kind)
      requireCurrentOperator(req)
      if(action==='setup'&&req.method==='GET'){
        send(res,200,app?officeAuthorization.status(app):officePairing.status(bot!))
        return
      }
      if(req.method!=='POST'){send(res,405,{code:'method_not_allowed'});return}
      if(options.configurationPreview){send(res,403,{code:'preview_restricted'});return}
      const input=await operatorBody(req)
      const authorize=()=>requireCurrentOperator(req)
      if(app==='kaggle' && action?.startsWith('setup/')){
        if(action==='setup/cancel'){send(res,200,officeAuthorization.cancel(app));return}
        if(action!=='setup/start'&&action!=='setup/verify'){send(res,404,{code:'not_found'});return}
        const owner=account.status(req).user?.id??'local-operator'
        const check=()=>{
          requireApplyOperator(req)
          if(!runtime.config.work.network)throw new OnboardingError('network_disabled','请先开启任务联网。',403)
        }
        if(action==='setup/verify'){
          check()
          send(res,200,await runtime.officeMcp.verify(app,owner,check));return
        }
        const setup={owner,...kaggleSetup.parse(input)}
        send(res,200,officeAuthorization.start(app,requestOrigin,check,setup));return
      }
      if(app&&action==='setup/start'){
        z.object({inSettings:z.boolean().optional()}).strict().parse(input)
        send(res,200,officeAuthorization.start(app,requestOrigin,()=>requireApplyOperator(req)));return
      }
      if(app&&action==='disconnect'){
        z.object({}).strict().parse(input)
        send(res,200,officeAuthorization.disconnect(app));return
      }
      if(bot&&action==='setup/start'){
        const {sourceId,reset}=z.object({sourceId:z.string().regex(/^[a-z][a-z0-9_-]*$/).max(100).optional(),reset:z.boolean().default(false)}).strict().parse(input)
        send(res,200,officePairing.start(bot,sourceId,reset,authorize));return
      }
      if(bot&&action==='setup/apply'){
        const {id,groups}=z.object({id:z.string().uuid(),groups:z.array(z.string().min(1).max(200)).min(1).max(50)}).strict().parse(input)
        changing=true
        try{send(res,200,await officePairing.apply(bot,id,groups,rebuild,()=>requireApplyOperator(req)))}finally{changing=false}
        return
      }
      send(res,404,{code:'not_found'});return
    }
    if(path==='/api/connectors'||path.startsWith('/api/connectors/')){
      requireCurrentOperator(req)
      if(path==='/api/connectors'&&req.method==='GET'){send(res,200,connectors.snapshot());return}
      if(path==='/api/connectors/feishu/setup'&&req.method==='GET'){send(res,200,options.configurationPreview?{stage:'idle'}:feishuPairing.status());return}
      if(path==='/api/connectors/github/setup'&&req.method==='GET'){send(res,200,runtime.github.snapshot());return}
      if(req.method!=='POST'){send(res,405,{code:'method_not_allowed'});return}
      const input=await operatorBody(req)
      if(path==='/api/connectors/github/setup'||path==='/api/connectors/github/task-network'||path==='/api/connectors/github/disconnect'||path==='/api/connectors/github/permissions'){
        if(options.configurationPreview){send(res,403,{code:'preview_restricted'});return}
        const authorize=()=>requireCurrentOperator(req)
        if(path.endsWith('/setup'))send(res,410,{code:'github_oauth_required'})
        else if(path.endsWith('/task-network')){
          const {revision}=z.object({revision:z.number().int().nonnegative()}).strict().parse(input)
          authorize()
          if(runtime.github.snapshot().taskAccess!=='network_disabled'||revision!==runtime.settings.current().revision){send(res,409,{code:'conflict'});return}
          runtime.updateSettings(revision,{work:{...runtime.config.work,network:true}})
          send(res,200,runtime.github.snapshot())
        }
        else if(path.endsWith('/permissions'))send(res,200,await runtime.github.permissions(input,authorize))
        else{z.object({}).strict().parse(input);send(res,200,runtime.github.disconnect(authorize))}
        return
      }
      if(path==='/api/connectors/feishu/setup/start'){z.object({}).strict().parse(input);send(res,200,feishuPairing.start());return}
      if(path==='/api/connectors/feishu/setup/refresh'){const {id}=z.object({id:z.string().uuid()}).strict().parse(input);send(res,200,await feishuPairing.refresh(id));return}
      if(path==='/api/connectors/feishu/setup/apply'){
        const prepared=await feishuPairing.prepare(feishuGroupSelection.parse(input))
        requireCurrentOperator(req)
        changing=true
        try{send(res,200,await feishuPairing.apply(prepared,rebuild,()=>requireApplyOperator(req)))}finally{changing=false}
        return
      }
      if(path==='/api/connectors/repair/read'){send(res,200,connectors.repairRead(input));return}
      if(path==='/api/connectors/repair/plan'){const p=connectors.repairPlan(input);send(res,200,onboarding.sourceRepairPlan(p.revision,p.source,p.credentials,p.revalidate));return}
      if(path==='/api/connectors/validate'){send(res,200,connectors.validate(input));return}
      if(path==='/api/connectors/plan'){const planned=connectors.plan(input);send(res,200,onboarding.sourcePlan(planned.revision,planned.source,planned.credentials));return}
      if(path==='/api/connectors/probe'){send(res,200,await connectors.probe(input));return}
      if(path==='/api/connectors/resource-access'){send(res,200,connectors.setResourceAccess(input));return}
      if(path==='/api/connectors/control'){send(res,200,connectors.control(input));return}
      send(res,404,{code:'not_found'});return
    }
    if(path==='/api/execution-trace'||path.startsWith('/api/execution-trace/')){
      requireCurrentOperator(req)
      if(req.method==='GET'){
        const query=Object.fromEntries(new URL(req.url!,requestOrigin).searchParams)
        if(path==='/api/execution-trace'){send(res,200,trace.snapshot(query));return}
        if(path==='/api/execution-trace/events'){send(res,200,trace.events(query));return}
        if(path==='/api/execution-trace/progress'){send(res,200,trace.progress(query));return}
      }
      if(path==='/api/execution-trace/recovery-package'&&req.method==='POST'){
        if(new URL(req.url!,requestOrigin).search){send(res,400,{code:'trace_query_unsupported'});return}
        const input=await operatorBody(req);requireCurrentOperator(req)
        send(res,200,trace.exportRecoveryPackage(input));return
      }
      if(path==='/api/execution-trace/recover'&&req.method==='POST'){send(res,200,await trace.recover(await operatorBody(req)));return}
      send(res,405,{code:'method_not_allowed'});return
    }
    if(path==='/api/execution-backends/probe'&&req.method==='POST'){
      const input=z.object({id:z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),revision:z.number().int().nonnegative()}).strict().parse(await operatorBody(req))
      if(input.revision!==runtime.settings.current().revision){send(res,409,{code:'settings_conflict'});return}
      const definition=runtime.config.backends[input.id]
      if(!definition||definition.kind!=='plugin'){send(res,400,{code:'backend_probe_unsupported'});return}
      try{
        const result=await new BackendRegistry({...runtime.config,turnTimeoutMs:Math.min(runtime.config.turnTimeoutMs,20000)},runtime.store).probe(input.id)
        requireCurrentOperator(req)
        if(input.revision!==runtime.settings.current().revision){send(res,409,{code:'settings_conflict'});return}
        send(res,200,{id:input.id,revision:input.revision,checkedAt:Date.now(),available:result.available,authenticated:result.authenticated,remoteVerified:false,modelCallVerified:false})
      }catch(error){if(error instanceof AccountError||error instanceof OnboardingError)throw error;send(res,400,{code:error instanceof BackendPluginError?error.code:'backend_probe_failed',modelCallVerified:false})}
      return
    }
    if(req.method==='GET'&&path==='/api-usage'){send(res,200,runtime.apiUsage.snapshot());return}
    if(path==='/deployment/maintenance'&&req.method==='POST'){
      const input=await body(req)
      if(input?.action==='restore-files'){
        if(!local||!authorized(req)||req.headers.forwarded||req.headers['x-forwarded-for']||req.headers['x-real-ip']){
          send(res,403,{code:'local_host_required'});return
        }
        const controller=new AbortController()
        res.once('close',()=>controller.abort())
        send(res,200,await deploymentMaintenance(runtime,input,controller.signal));return
      }
      send(res,200,await deploymentMaintenance(runtime,input));return
    }
    if(path==='/webhooks'&&req.method==='GET'){send(res,200,runtime.webhooks.snapshot());return}
    if(path==='/webhooks/detail'&&req.method==='GET'){send(res,200,runtime.webhooks.detail(new URL(req.url??'/',requestOrigin).searchParams.get('id')??''));return}
    if(path==='/webhooks/goal'&&req.method==='POST'){send(res,200,runtime.webhooks.goalControl(await body(req)));return}
    if(path==='/webhooks/replay'&&req.method==='POST'){send(res,200,runtime.webhooks.replay(await body(req)));return}
    if(path==='/webhooks/rotate'&&req.method==='POST'){send(res,200,runtime.webhooks.rotate(await body(req)));return}
    if(path==='/webhooks/dry-run'&&req.method==='POST'){send(res,200,runtime.webhooks.dryRun(await operatorBody(req)));return}
    if(path==='/webhooks/reconcile'&&req.method==='POST'){runtime.webhooks.reconcile(true);send(res,200,runtime.webhooks.snapshot().reconciliation);return}
    if(path==='/webhooks/grants'&&req.method==='POST'){send(res,201,runtime.webhooks.create(await operatorBody(req)));return}
    if(path==='/webhooks/control'&&req.method==='POST'){send(res,200,runtime.webhooks.control(await operatorBody(req)));return}
    if(path==='/deployments'&&req.method==='GET'){send(res,200,runtime.delegation.snapshot());return}
    if(path==='/deployments/pairing'&&req.method==='POST'){send(res,200,runtime.delegation.pairing(await body(req)));return}
    if(path==='/deployments/connect'&&req.method==='POST'){send(res,200,await runtime.delegation.connect(await body(req)));return}
    if(path==='/deployments/command'&&req.method==='POST'){send(res,200,await runtime.delegation.command(await body(req)));return}
    if(path==='/deployments/recover'&&req.method==='POST'){const result=await runtime.delegation.recover(await body(req));delegationServer=await serveDelegation(runtime.delegation,runtime.delegation.preferredPort);send(res,200,result);return}
    if(path==='/deployments/revoke'&&req.method==='POST'){const input=z.object({id:z.string()}).strict().parse(await body(req));send(res,200,await runtime.delegation.revoke(input.id));return}
    if(path==='/api/capability-library'&&req.method==='GET'){
      const q=new URL(req.url!,'http://localhost').searchParams
      const item=await library.read(runtime,account.status(req).user?.id??'local-operator',endpoint,{id:q.get('id')??undefined,inspect:q.get('inspect')==='1',refresh:q.get('refresh')==='1'})
      send(res,item?200:404,item??{error:'Capability unavailable'});return
    }
    if(path==='/api/plugin-market'&&req.method==='GET'){send(res,200,{...market.snapshot(),platform:process.platform,settingsRevision:runtime.settings.current().revision});return}
    if(path==='/api/plugin-market/preview'&&req.method==='GET'){
      const query=z.object({catalog:z.string().max(80),plugin:z.string().max(64),index:z.coerce.number().int().min(0).max(3)}).strict().parse(Object.fromEntries(new URL(req.url!,'http://localhost').searchParams))
      const preview=await market.preview(query.catalog,query.plugin,query.index);res.writeHead(200,{'content-type':preview.type});res.end(preview.bytes);return
    }
    if(path==='/api/plugin-market/catalogs'&&req.method==='POST'){
      const input=z.object({url:z.string().url().max(800).optional(),tokenEnv:z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(100).optional(),remove:z.string().max(80).optional()}).strict().parse(await body(req))
      send(res,200,await market.catalogs(input));return
    }
    if(path==='/api/plugin-market/plan'&&req.method==='POST'){send(res,200,market.plan(await body(req)));return}
    if(path==='/api/plugin-market/execute'&&req.method==='POST'){
      const input=z.object({planId:z.string().uuid(),requestId:z.string().uuid()}).strict().parse(await body(req))
      const plan=runtime.store.get<any>('plugin-market-plan',input.planId)
      if(plan?.action!=='install')changing=true
      try{send(res,200,await market.execute(input.planId,input.requestId,rebuild))}finally{changing=false}return
    }
    if(path.startsWith('/api/plugin-market/manifest/')&&req.method==='GET'){send(res,200,market.manifest(path.slice('/api/plugin-market/manifest/'.length)));return}
    if(path==='/api/plugin-market/connection/plan'&&req.method==='POST'){
      const input=z.object({pluginId:z.string(),revision:z.number().int().nonnegative(),label:z.string().min(1).max(100),actors:z.array(z.string().min(1).max(200)).min(1).max(100),options:z.record(z.string(),z.unknown()),credentials:z.record(z.string(),z.string().min(1).max(16000)).default({})}).strict().parse(await body(req))
      const manifest=market.manifest(input.pluginId),credentials:Record<string,string>={},values=structuredClone(input.options)
      for(const [key,value]of Object.entries(input.credentials)){
        const path=manifest.credentials[key];if(!path||!/^\/options\/[A-Za-z_][A-Za-z0-9_]*$/.test(path))throw Error('This credential needs advanced source configuration')
        const env='ROPPO_SETUP_PLUGIN_'+randomUUID().replaceAll('-','').toUpperCase()+'_'+key
        values[path.split('/')[2]!]=env;credentials[env]=value
      }
      const source=configSchema.shape.sources.element.parse({id:'app-'+randomUUID().slice(0,8),kind:manifest.kind,label:input.label,options:values,allowedActors:input.actors,cwd:runtime.config.sources[0]!.cwd,sandbox:'read-only'})
      const validator=new Ajv2020({strict:false,validateFormats:false}).compile(manifest.configSchema)
      if(!validator(source))throw Error('Connection fields do not match the plugin schema: '+JSON.stringify(validator.errors?.map(e=>({path:e.instancePath,message:e.message}))))
      send(res,200,onboarding.sourcePlan(input.revision,source,credentials));return
    }
    if(path==='/api/plugin-market/connection/apply'&&req.method==='POST'){
      const input=z.object({id:z.string().uuid()}).strict().parse(await operatorBody(req));changing=true
      try{send(res,200,await onboarding.apply(input.id,rebuild,()=>requireApplyOperator(req)))}finally{changing=false}return
    }
    if(path==='/api/workspace-views'||path.startsWith('/api/workspace-views/')){
      if(req.method!=='GET'){send(res,405,{code:'method_not_allowed'});return}
      if(path==='/api/workspace-views'){send(res,200,{views:viewCatalog(runtime.config)});return}
      const versionMatch=path.match(/^\/api\/workspace-views\/([a-z][a-z0-9_-]{0,63})\/versions\/([a-f0-9]{64})$/)
      if(versionMatch){
        if(new URL(req.url!,'http://localhost').search){send(res,400,{code:'invalid_view_version_query'});return}
        try{send(res,200,viewVersion(runtime.config,versionMatch[1]!,versionMatch[2]!))}catch{send(res,404,{code:'view_unavailable'})}return
      }
      const match=path.match(/^\/api\/workspace-views\/([a-z][a-z0-9_-]{0,63})\/(bundle|runtime)$/)
      if(!match){send(res,404,{code:'view_not_found'});return}
      const params=new URL(req.url!,'http://localhost').searchParams,digest=params.get('digest')
      if(!digest||!/^[a-f0-9]{64}$/.test(digest)){send(res,400,{code:'view_digest_required'});return}
      let pkg
      try{pkg=enabledView(runtime.config,match[1]!,digest)}catch{send(res,404,{code:'view_unavailable'});return}
      if(match[2]==='bundle'){send(res,200,{digest:pkg.digest,code:pkg.code,reference:viewArtifactReference(pkg)});return}
      if(!pkg.manifest.capabilities.includes('workspace.runtime.read')){send(res,403,{code:'view_capability_required'});return}
      params.delete('digest')
      const query=viewQuerySchema.parse(Object.fromEntries(params))
      if(query.source&&!runtime.config.sources.some(s=>s.id===query.source)){send(res,400,{code:'view_source_unknown'});return}
      send(res,200,workspaceViewData(runtime,query,account.status(req).user?.id??'local-operator'));return
    }
    if(req.method==='GET'&&path==='/router-management/catalog'){
      send(res,200,{sources:runtime.config.sources.filter(s=>s.enabled).map(s=>({id:s.id,name:s.label??s.id,kind:s.kind})),workers:runtime.manager.list().workers.map(w=>({id:w.id,label:w.label})),backends:[...new Set(runtime.manager.list().workers.map(w=>w.backend))],tasks:runtime.store.tickets.list().map(t=>({id:t.id,title:t.title})),contexts:runtime.store.list<any>('router-admission').filter(a=>a.state==='accepted'&&runtime.store.triggers.get(a.triggerId)?.human&&!runtime.memory.cleanup.blocked('trigger',a.triggerId)&&runtime.store.get<any>('router-route',a.triggerId)&&!runtime.scopes.binding(runtime.store.get<any>('router-route',a.triggerId).entryId).privateActor&&runtime.scopes.sourceActive(runtime.scopes.binding(runtime.store.get<any>('router-route',a.triggerId).entryId))).map(a=>{const route=runtime.store.get<any>('router-route',a.triggerId),entry=runtime.scopes.binding(route.entryId);return {id:a.triggerId,scopeId:route.scopeId,entryId:entry.id,title:runtime.store.triggers.get(a.triggerId)?.text.slice(0,70),conversationId:runtime.store.get<any>('chat-run',a.triggerId)?.conversationId,label:entry.nativeId+' · '+a.at}})});return
    }
    if(req.method==='GET'&&path==='/router-scopes'){send(res,200,runtime.scopes.snapshot());return}
    if(req.method==='GET'&&path==='/router-proactive/state'){send(res,200,runtime.proactive.snapshot(new URL(req.url!,'http://localhost').searchParams.get('scopeId')??''));return}
    if(path==='/artifact-catalog'){
      if(req.method!=='GET'){send(res,405,{code:'method_not_allowed'});return}
      const params=new URL(req.url!,'http://localhost').searchParams
      if([...params.keys()].some(key=>key!=='cursor')||params.getAll('cursor').length>1){send(res,400,{code:'invalid_catalog_query'});return}
      const cursor=params.get('cursor')??undefined
      if(cursor!==undefined&&!/^[a-f0-9-]{36}$/.test(cursor)){send(res,400,{code:'catalog_cursor_expired'});return}
      try{send(res,200,artifactCatalog(runtime,cursor))}catch(error){if(error instanceof ArtifactCatalogCursorError){send(res,400,{code:'catalog_cursor_expired'});return}throw error}return
    }
    if(path.startsWith('/goal-artifact-versions/')){
      if(req.method!=='GET'){send(res,405,{code:'method_not_allowed'});return}
      try{send(res,200,runtime.artifacts.describe(path.slice('/goal-artifact-versions/'.length)))}
      catch{send(res,404,{code:'artifact_unavailable'})}return
    }
    if(req.method==='GET'&&path.startsWith('/goal-artifacts/')){
      const {artifact,bytes}=runtime.artifacts.download(path.slice('/goal-artifacts/'.length))
      res.writeHead(200,{'content-type':artifact.mime,'content-disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(artifact.path.split('/').at(-1)!),'cache-control':'no-store','x-content-type-options':'nosniff'})
      res.end(bytes);return
    }
    const projectRoute=path.match(/^\/project-reviews\/([a-f0-9]{16})(?:\/(bundle|patch))?$/)
    if(projectRoute){
      const id=projectRoute[1]!,kind=projectRoute[2] as 'bundle'|'patch'|undefined
      if(req.method==='GET'&&kind){
        const goal=runtime.goals.operatorReview(id),file=runtime.projectCode.file(goal,kind)
        const size=statSync(file).size
        res.writeHead(200,{'content-type':'application/octet-stream','content-length':size,'content-disposition':'attachment; filename="'+goal.project!.review!.head+'.'+kind+'"','cache-control':'no-store','x-content-type-options':'nosniff'})
        const stream=createReadStream(file);stream.on('error',e=>res.destroy(e));res.on('close',()=>stream.destroy());stream.pipe(res);return
      }
      if(req.method==='POST'&&!kind){
        const input=z.object({decision:z.enum(['approve','return']),feedback:z.string().trim().min(1).max(4000).optional()}).strict().parse(await operatorBody(req))
        send(res,200,runtime.goals.decideOperator(id,input.decision,account.status(req).user?.id??'local-operator',input.feedback));return
      }
    }
    if(req.method==='POST'&&path==='/workflow-actions'){
      const operatorId=account.status(req).user?.id??'local-operator'
      const result=await runtime.workflows.decide(await body(req),{operatorId,authorize:()=>requireCurrentOperator(req)});send(res,200,{...result,effectSummary:workflowEffectSummary(result)});return
    }
    if(req.method==='POST'&&path==='/router-skills/read'){send(res,200,runtime.skills.read(await operatorBody(req)));return}
    if(req.method==='POST'&&path==='/router-skills'){send(res,200,runtime.skills.command(await operatorBody(req)));return}
    if(req.method==='POST'&&path==='/router-proactive'){send(res,200,runtime.proactive.command(await operatorBody(req)));return}
    if(req.method==='GET'&&path==='/router-cleanup'){send(res,200,{items:runtime.memory.cleanup.receipts()});return}
    if(req.method==='POST'&&path==='/router-scopes'){send(res,200,await runtime.scopeCommand(await body(req)));return}
    if(req.method==='POST'&&path==='/agent-memory'){
      const input=z.object({triggerId:z.string(),command:z.any()}).strict().parse(await body(req))
      const trigger=runtime.store.triggers.get(input.triggerId);if(!trigger)throw Error('Known authorized input required')
      runtime.routerIngress.authority(trigger.id)
      const context=runtime.scopes.context(trigger,trigger.source+':'+trigger.threads[0]!.id);if(!context)throw Error('Configure Router scopes first')
      if(runtime.scopes.binding(context.route.entryId).privateActor)throw Error('Private memory requires the actual member identity')
      send(res,200,input.command?.action==='consolidate'?await runtime.agentMemory.consolidate(context):input.command?.action==='search'?await runtime.agentMemory.tool(context,{...input.command,action:'query'}):runtime.agentMemory.manage(context,input.command));return
    }
    if(req.method==='POST'&&path==='/router-memory'){
      const input=z.object({triggerId:z.string(),query:z.unknown().optional(),command:z.unknown().optional(),suppressions:z.boolean().optional()}).strict().parse(await body(req))
      const trigger=runtime.store.triggers.get(input.triggerId);if(!trigger)throw Error('Known authorized input required')
      runtime.routerIngress.authority(trigger.id)
      const context=runtime.scopes.context(trigger,trigger.source+':'+trigger.threads[0]!.id);if(!context)throw Error('Configure Router scopes first')
      if(runtime.scopes.binding(context.route.entryId).privateActor)throw Error('Private memory requires the actual member identity; operator access cannot impersonate a saved message author')
      runtime.memory.ingest(context)
      send(res,200,input.suppressions?{items:runtime.memory.suppressions(context)}:input.command?runtime.memory.command(context,input.command,true):runtime.memory.query(context,input.query??{}));return
    }
    if(req.method==='POST'&&['/router-knowledge','/router-journal','/router-goals'].includes(path)){
      const input=z.object({triggerId:z.string(),command:z.unknown()}).strict().parse(await body(req))
      const trigger=runtime.store.triggers.get(input.triggerId);if(!trigger)throw Error('Known authorized input required')
      runtime.routerIngress.authority(trigger.id)
      const context=runtime.scopes.context(trigger,trigger.source+':'+trigger.threads[0]!.id);if(!context)throw Error('Configure Router scopes first')
      if(runtime.scopes.binding(context.route.entryId).privateActor)throw Error('Private context requires the actual member identity; operator access cannot impersonate a saved message author')
      const target=path==='/router-knowledge'?runtime.knowledge:path==='/router-journal'?runtime.continuity:runtime.goals
      send(res,200,target.command(input.command,context));return
    }
    if(path==='/api/browser/desktop-access'){
      requireCurrentOperator(req)
      if(req.method==='GET'){
        send(res,200,localDesktop?await runtime.desktop.runtime.access():{state:'unavailable'});return
      }
      if(req.method==='POST'){
        if(!localDesktop){send(res,403,{code:'local_host_required'});return}
        z.object({}).strict().parse(await operatorBody(req))
        send(res,200,await runtime.desktop.runtime.requestAccess(()=>requireCurrentOperator(req)));return
      }
      send(res,405,{code:'method_not_allowed'});return
    }
    if(path==='/api/browser'||path.startsWith('/api/browser/')){
      await browserRequest(runtime,account.status(req).user?.id??'local-operator',req,res,()=>body(req),
        ()=>!changing&&!unavailable&&!stopping&&(authorized(req)||(account.configured?account.authorized(req):sessions.authorized(req))),localDesktop,()=>httpDrain.trackStream(res));return
    }
    if(path.startsWith('/api/chat/')){
      if(options.configurationPreview&&req.method!=='GET'){send(res,403,{code:'preview_restricted'});return}
      const owner=account.status(req).user?.id??'local-operator'
      const chooseModel=async(id?:string)=>{
        const choice=directModelChoice.parse(await operatorBody(req))
        const definition=runtime.config.backends[choice.backendId]
        if(isOpenRouter(definition)&&(choice.reasoningControl!==undefined||choice.effort!=null)){
          const selected=runtime.chat.directModels(id,owner).find(row=>row.backend===choice.backendId)
          if(!selected)throw new ChatError('model_unavailable','This connection is unavailable.')
          const capabilities=await modelCapabilities.read(runtime,choice.backendId,choice.model??selected.selected?.model??selected.model)
          requireCurrentOperator(req)
          const {reasoning}=capabilities
          if(definition!==runtime.config.backends[choice.backendId]||
            (choice.reasoningControl===true&&!reasoning.toggle)||
            (typeof choice.reasoningControl==='number'&&!reasoning.supportsMaxTokens)||
            (choice.effort!=null&&!reasoning.efforts.includes(choice.effort)))
            throw new ChatError('reasoning_effort_unavailable','Refresh the available reasoning settings for this model.',400)
          choice.model=capabilities.model
        }
        return runtime.chat.chooseDirectModel(id,owner,choice)
      }
      const query=new URL(req.url!,'http://localhost').searchParams
      const chatId=/^\/api\/chat\/conversations\/([a-f0-9-]{36})(?:\/|$)/.exec(path)?.[1]
      if(chatId)runtime.chat.assertVisibleConversation(chatId,owner)
      if(path==='/api/chat/workspace-bootstrap'&&req.method==='GET'){
        res.setHeader('cache-control','private, no-store')
        const conversations=runtime.chat.workspaceConversations(owner,query.get('recent')==='1'?40:Infinity)
        const space=runtime.chat.space(owner,false,undefined,conversations)
        send(res,200,{
          conversations,preferredId:space.conversation?.id,
          approvalMode:space.approvalMode,projects:runtime.chat.directProjects(),
          models:runtime.chat.directModels(undefined,owner),user:account.status(req).user,
          roppoRooms:true,
          personalization:space.personalization,
          tools:configuredConnections(runtime.config.toolConnections),
        });return
      }
      if(path==='/api/chat/workspace-previews'&&req.method==='GET'){
        res.setHeader('cache-control','private, no-store')
        send(res,200,{previews:runtime.chat.workspacePreviews(owner)});return
      }
      if(path==='/api/chat/roppos'&&req.method==='GET'){
        res.setHeader('cache-control','private, no-store')
        send(res,200,runtime.chat.roppos.directory(owner));return
      }
      if(path==='/api/chat/roppos/assistants'&&req.method==='POST'){
        const profile=roppoAssistantCreate.parse(await operatorBody(req))
        send(res,201,runtime.chat.createNamedRoppo(owner,{...profile,systemPrompt:'',appearanceSynced:true}));return
      }
      if(path==='/api/chat/roppos'&&req.method==='POST'){
        send(res,201,runtime.chat.roppos.create(owner,roppoCreate.parse(await operatorBody(req))));return
      }
      if(path==='/api/chat/roppos/contacts'&&req.method==='GET'){
        res.setHeader('cache-control','private, no-store')
        send(res,200,runtime.chat.roppos.contacts(owner));return
      }
      const memberRoom=/^\/api\/chat\/roppos\/([a-f0-9-]{36})\/members$/.exec(path)?.[1]
      if(memberRoom&&req.method==='PATCH'){
        send(res,200,runtime.chat.roppos.updateMembers(owner,memberRoom,roppoMembers.parse(await operatorBody(req))));return
      }
      const roomFile=/^\/api\/chat\/roppos\/([a-f0-9-]{36})\/files\/([a-f0-9-]{36})$/.exec(path)
      if(roomFile&&(req.method==='GET'||req.method==='HEAD')){
        const file=runtime.chat.roppos.file(owner,roomFile[1]!,roomFile[2]!)
        res.writeHead(200,{'content-type':'application/octet-stream','content-length':file.data.length,'content-disposition':'attachment; filename="attachment"; filename*=UTF-8\'\''+encodeURIComponent(file.name),'cache-control':'private, no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; sandbox"})
        res.end(req.method==='HEAD'?undefined:file.data);return
      }
      if(path==='/api/chat/roppos/events'&&req.method==='GET'){
        if(!httpDrain.trackStream(res))return
        res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache','connection':'keep-alive','x-accel-buffering':'no'})
        res.flushHeaders()
        const write=(event:string)=>{
          if(res.writableEnded||res.destroyed)return
          if(res.writableLength>131072||changing||unavailable||stopping||
             !authorized(req)&&!(account.configured?account.authorized(req):sessions.authorized(req))){res.end();return}
          res.write(event)
        }
        const unsubscribe=runtime.chat.roppos.subscribe(owner,notice=>write('event: change\ndata: '+JSON.stringify(notice)+'\n\n'))
        const timer=setInterval(()=>write(': keepalive\n\n'),15_000)
        timer.unref()
        res.on('close',()=>{clearInterval(timer);unsubscribe()})
        return
      }
      const roomId=/^\/api\/chat\/roppos\/([a-f0-9-]{36})$/.exec(path)?.[1]
      if(roomId){
        if(req.method==='GET'){
          const before=query.has('before')?z.coerce.number().int().positive().safe().parse(query.get('before')):undefined
          res.setHeader('cache-control','private, no-store')
          send(res,200,runtime.chat.roppos.view(owner,roomId,before));return
        }
        if(req.method==='POST'){
          send(res,202,runtime.chat.roppos.post(owner,roomId,roppoUserPost.parse(await operatorBody(req))));return
        }
        if(req.method==='PATCH'){
          send(res,200,runtime.chat.roppos.rename(owner,roomId,roppoRoomRename.parse(await operatorBody(req))));return
        }
        if(req.method==='DELETE'){
          send(res,200,runtime.chat.roppos.delete(owner,roomId));return
        }
      }
      if(path==='/api/chat/memory'&&req.method==='GET'){send(res,200,memoryWorkspace(runtime,owner));return}
      if(path==='/api/chat/memory'&&req.method==='POST'){send(res,200,await changeMemoryWorkspace(runtime,owner,await body(req)));return}
      if(path==='/api/chat/skills'&&req.method==='GET'){
        const conversation=query.get('conversation')
        const project=runtime.chat.skillProject(owner,conversation===null?undefined:z.string().uuid().parse(conversation))
        send(res,200,library.chatSkills(runtime,endpoint,project));return
      }
      if(path==='/api/chat/readiness'&&req.method==='GET'){
        const mode=z.enum(['direct','team']).optional().parse(query.get('mode')??undefined)
        send(res,200,{...runtime.chat.readiness(mode),...(options.configurationPreview?{ready:false,code:'preview_restricted'}:{}),user:account.status(req).user??null});return
      }
      if(path==='/api/chat/context'&&req.method==='GET'){
        send(res,200,await runtime.chat.initialContextUsage(owner));return
      }
      if(path==='/api/chat/direct-models'){
        if(req.method==='GET'){send(res,200,runtime.chat.directModels(undefined,owner));return}
        if(req.method==='POST'){send(res,201,await chooseModel());return}
      }
      if(path==='/api/chat/personalization'&&req.method==='POST'){
        const input=chatPersonalizationChange.parse(await operatorBody(req))
        send(res,200,changeChatPersonalization(runtime.store,owner,input));return
      }
      if(path==='/api/chat/commit-trail'&&req.method==='GET'){
        const input=z.object({conversation:z.string().uuid().optional(),repository:z.string().max(250).optional(),branch:z.string().max(300).optional()}).parse(Object.fromEntries(query))
        const controller=new AbortController()
        res.once('close',()=>controller.abort())
        res.setHeader('cache-control','private, no-store')
        send(res,200,await runtime.chat.commitHistory(owner,input,()=>requireCurrentOperator(req),controller.signal));return
      }
      if(path==='/api/chat/space'){
        if(req.method==='GET'){send(res,200,runtime.chat.space(owner));return}
        if(req.method==='POST'){
          const mode=z.enum(['direct','team']).optional().parse(query.get('mode')??undefined)
          send(res,200,runtime.chat.space(owner,true,mode));return
        }
        if(req.method==='PATCH'){
          const input=z.union([
            z.object({display:z.enum(['group','agents'])}).strict(),
            z.object({approvalMode:z.enum(['ask','full'])}).strict(),
            z.object({detailMode:z.enum(['detailed','simple'])}).strict(),
            z.object({progressMode:z.enum(['completion','autonomous'])}).strict(),
          ]).parse(await operatorBody(req))
          if('detailMode' in input)send(res,200,runtime.chat.setDetailMode(owner,input.detailMode))
          else if('progressMode' in input)send(res,200,runtime.chat.setProgressMode(owner,input.progressMode))
          else if('approvalMode' in input)send(res,200,runtime.chat.setApprovalMode(owner,input.approvalMode))
          else send(res,200,runtime.chat.display(owner,input.display))
          return
        }
      }
      if(path==='/api/chat/reset'&&req.method==='POST'){
        const input=z.object({operationId:z.string().uuid()}).strict().parse(await body(req))
        send(res,202,runtime.chat.reset(owner,input.operationId));return
      }
      if(path==='/api/chat/projects'){
        if(req.method==='GET'){send(res,200,runtime.chat.directProjects());return}
        if(req.method==='POST'){
          const {sourceId}=z.object({sourceId:z.string().min(1)}).strict().parse(await operatorBody(req))
          send(res,201,runtime.chat.openDirectProject(owner,sourceId));return
        }
      }
      if(path==='/api/chat/conversations'){
        if(req.method==='GET'){send(res,200,{conversations:runtime.chat.list(owner,query.get('archived')==='true')});return}
        if(req.method==='POST'){const mode=z.enum(['direct','team']).optional().parse(query.get('mode')??undefined);const from=query.get('from');send(res,201,from?runtime.chat.createRelated(owner,z.string().uuid().parse(from),mode??'team'):runtime.chat.create(owner,undefined,mode));return}
      }
      const icon=path.match(/^\/api\/chat\/conversations\/([a-f0-9-]{36})\/calls\/([a-f0-9-]{36})\/icons\/([0-7]|web-\d{1,3})$/)
      if(icon && req.method==='GET'){
        const source=icon[3]!
        const web=source.startsWith('web-')
        const target=runtime.chat.toolSite(icon[1]!,owner,icon[2]!,Number(web?source.slice(4):source),web)
        const value=target && await siteIcon(target.host,target.allowFetch)
        if(!value){res.writeHead(404,{'cache-control':target?.allowFetch?'private, max-age=60':'no-store'});res.end();return}
        res.writeHead(200,{'content-type':value.type,'x-content-type-options':'nosniff','cache-control':'private, max-age=600'})
        res.end(value.bytes);return
      }
      const terminal=path.match(terminalPath)
      if(terminal){
        const localTerminal=local&&!options.configurationPreview&&!req.headers.forwarded&&!req.headers['x-forwarded-for']&&!req.headers['x-real-ip']&&
          (req.method==='GET'||req.headers.origin===requestOrigin)
        const result=await chatTerminalRequest(runtime,req,res,terminal,owner,localTerminal,query,()=>operatorBody(req),()=>requireCurrentOperator(req))
        if(!res.destroyed)send(res,200,result)
        return
      }
      const word=path.match(/^\/api\/chat\/conversations\/([a-f0-9-]{36})\/workbench\/word\/([a-f0-9-]{36})(\/document)?$/)
      if(word && req.method==='GET'){
        const key=z.string().regex(/^[a-f0-9]{64}$/).parse(query.get('operation'))
        const original=query.get('view')==='original'
        const group=original && query.has('group') ? z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(5).parse(query.get('group')!.split(',')) : []
        const preview=runtime.chat.wordPreview(word[1]!,owner,word[2]!,key,group)
        if(!word[3]){send(res,200,preview);return}
        const binary=runtime.config.officeCliPath
        if(!binary)throw new ChatError('word_preview_unavailable','Word preview is unavailable.',404)
        const bytes=await runtime.chat.wordPreviewBytes(word[1]!,owner,preview,original)
        const controller=new AbortController()
        const abort=()=>controller.abort()
        res.on('close',abort)
        try{
          const {content,policy}=await renderWordPreview(binary,runtime.config.stateDir,bytes,controller.signal,preview,original || preview.phase !== 'applied',
            original && !!preview.shared && query.get('stream')==='1')
          if(res.destroyed)return
          requireCurrentOperator(req)
          runtime.chat.wordPreview(word[1]!,owner,word[2]!,key)
          res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'private, no-store',
            'content-security-policy':'sandbox allow-scripts; '+policy,
            'x-content-type-options':'nosniff'})
          res.end(content)
        }finally{res.off('close',abort)}
        return
      }
      const workbench=path.match(/^\/api\/chat\/conversations\/([a-f0-9-]{36})\/workbench\/(files|file|reveal|jobs)$/)
      if(workbench){
        const id=workbench[1]!,action=workbench[2]!
        if(req.method!==(action==='reveal'?'POST':'GET')){send(res,405,{code:'method_not_allowed'});return}
        if(action==='jobs'){
          const input=z.object({jobId:z.string().uuid().optional(),page:z.coerce.number().int().min(0).max(1000000).default(0),
            offset:z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0)}).strict().parse(Object.fromEntries(query))
          send(res,200,runtime.chat.workbenchJobs(id,owner,input));return
        }
        if(action==='files'){send(res,200,await listWorkbenchFiles(await runtime.chat.prepareWorkbench(id,owner)));return}
        if(action==='reveal'&&(!local||process.platform!=='darwin'||req.headers.origin!==requestOrigin||req.headers.forwarded||req.headers['x-forwarded-for']||req.headers['x-real-ip'])){
          send(res,403,{code:'local_host_required'});return
        }
        const input=z.object({path:z.string().min(1).max(4096),patch:z.string().uuid().optional()}).strict()
          .parse(action==='reveal'?await operatorBody(req):Object.fromEntries(query))
        const file=await runtime.chat.workbenchFile(id,owner,input.path,input.patch)
        if(action==='reveal'){await revealLocalFile(file);send(res,200,{revealed:true})}
        else send(res,200,await readWorkbenchFile(file))
        return
      }
      const patch=path.match(/^\/api\/chat\/conversations\/([a-f0-9-]{36})\/patches\/([a-f0-9-]{36})(\/open)?$/)
      if(patch){
        if(patch[3]){
          if(req.method!=='POST'){send(res,405,{code:'method_not_allowed'});return}
          if(!local||process.platform!=='darwin'||req.headers.origin!==requestOrigin||req.headers.forwarded||req.headers['x-forwarded-for']||req.headers['x-real-ip']){
            send(res,403,{code:'local_host_required'});return
          }
          z.object({}).strict().parse(await operatorBody(req))
          await openWorkerPatch(runtime.chat.workerPatch(patch[1]!,owner,patch[2]!).text)
          send(res,200,{opened:true});return
        }
        if(!['GET','HEAD'].includes(req.method??'')){send(res,405,{code:'method_not_allowed'});return}
        sendWorkerPatch(req,res,runtime.chat.workerPatch(patch[1]!,owner,patch[2]!),query.get('download')==='1')
        return
      }
      const delivery=path.match(/^\/api\/chat\/conversations\/([a-f0-9-]{36})\/deliveries\/([a-f0-9-]{36})(\/reveal)?$/)
      if(delivery?.[3]){
        if(req.method!=='POST'){send(res,405,{code:'method_not_allowed'});return}
        if(!local||process.platform!=='darwin'||req.headers.origin!==requestOrigin||req.headers.forwarded||req.headers['x-forwarded-for']||req.headers['x-real-ip']){
          send(res,403,{code:'local_host_required'});return
        }
        z.object({}).strict().parse(await operatorBody(req))
        await revealRetainedDelivery(await runtime.chat.retainedDelivery(delivery[1]!,owner,delivery[2]!,true))
        send(res,200,{revealed:true});return
      }
      if(delivery&&(req.method==='GET'||req.method==='HEAD')){
        const acceptance=z.string().min(1).max(500).optional().parse(query.get('acceptance')??undefined)
        const retained=!acceptance&&await runtime.chat.retainedDelivery(delivery[1]!,owner,delivery[2]!)
        if(retained){
          try{await sendRetainedDelivery(req,res,retained,query.get('preview')==='1')}catch(error){if(!res.headersSent)throw error;res.destroy()}
          return
        }
        const {item,bytes}=runtime.chat.delivery(delivery[1]!,owner,delivery[2]!,acceptance)
        const inline=query.get('preview')==='1'&&!!item.preview
        res.writeHead(200,{'content-type':inline || item.mime==='application/pdf'?item.mime:'application/octet-stream','content-length':item.size,'content-disposition':(inline?'inline':'attachment')+"; filename*=UTF-8''"+encodeURIComponent(item.name),'content-security-policy':"default-src 'none'; sandbox",'x-content-type-options':'nosniff','cache-control':'private, no-store'})
        res.end(req.method==='HEAD'?undefined:bytes);return
      }
      const processImage=path.match(/^\/api\/chat\/conversations\/([a-f0-9-]{36})\/process-images\/([a-f0-9-]{36})$/)
      if(processImage){
        if(!['GET','HEAD'].includes(req.method??'')){send(res,405,{code:'method_not_allowed'});return}
        const [conversationId,imageId]=z.tuple([z.string().uuid(),z.string().uuid()]).parse(processImage.slice(1))
        const file=runtime.chat.processImage(conversationId,owner,imageId)
        if(!file){send(res,404,{code:'image_unavailable'});return}
        const thumb=query.get('thumbnail')==='1'
        let thumbnail:Buffer|undefined
        if(thumb){
          try{
            const {default:sharp}=await import('sharp')
            thumbnail=await sharp(file.path,{limitInputPixels:maxInlineImagePixels}).autoOrient()
              .resize({width:320,height:240,fit:'inside',withoutEnlargement:true}).webp({quality:76}).toBuffer()
          }catch{send(res,404,{code:'image_thumbnail_unavailable'});return}
        }
        const inline=thumb||query.get('preview')==='1'
        res.writeHead(200,{'content-type':thumbnail?'image/webp':file.mime,'content-length':thumbnail?.length??file.bytes,
          'content-disposition':(inline?'inline':'attachment')+"; filename*=UTF-8''"+encodeURIComponent(file.name),
          'cache-control':'private, no-store','content-security-policy':"default-src 'none'; sandbox",'x-content-type-options':'nosniff'})
        if(req.method==='HEAD'){res.end();return}
        if(thumbnail){res.end(thumbnail);return}
        try{await pipeline(createReadStream(file.path),res)}catch(error){res.destroy(error instanceof Error?error:undefined)}
        return
      }
      const versionAttachment=path.match(/^\/api\/chat\/conversations\/([a-f0-9-]{36})\/attachments\/([a-f0-9-]{36})\/versions\/([a-f0-9]{64})$/)
      if(versionAttachment){
        if(!['GET','HEAD'].includes(req.method??'')){send(res,405,{code:'method_not_allowed'});return}
        const {file,content}=runtime.chat.uploads.downloadVersion(versionAttachment[1]!,owner,versionAttachment[2]!,versionAttachment[3]!)
        res.writeHead(200,{'content-type':'application/octet-stream','content-length':content.length,'content-disposition':'attachment; filename="attachment"; filename*=UTF-8\'\''+encodeURIComponent(file.name),'cache-control':'no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; sandbox"})
        res.end(req.method==='HEAD'?undefined:content);return
      }
      const attachment=path.match(/^\/api\/chat\/(?:conversations|roppos)\/([a-f0-9-]{36})\/attachments(?:\/([a-f0-9-]{36}))?$/)
      if(attachment){
        const uploads=path.startsWith('/api/chat/roppos/')?runtime.chat.roppos.uploads:runtime.chat.uploads
        const conversationId=z.string().uuid().parse(attachment[1]),id=attachment[2]?z.string().uuid().parse(attachment[2]):undefined
        if(!id&&req.method==='GET'){send(res,200,{attachments:uploads.drafts(conversationId,owner)});return}
        if(id&&req.method==='POST'){
          if(Number(req.headers['content-length'])>chatUploadLimits.maxBytes){req.resume();send(res,413,{code:'attachment_too_large'});return}
          const name=z.string().trim().min(1).max(255).refine(s=>!/[\x00-\x1f\x7f/\\]/.test(s),'Invalid filename').parse(query.get('name'))
          const mimeType=z.string().max(150).regex(/^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/).parse((req.headers['content-type']??'application/octet-stream').split(';')[0])
          send(res,201,await uploads.upload(conversationId,owner,id,{name,mimeType},req,()=>requireCurrentOperator(req)));return
        }
        if(id&&req.method==='DELETE'){send(res,200,uploads.remove(conversationId,owner,id));return}
        if(id&&(req.method==='GET'||req.method==='HEAD')){
          const file=uploads.download(conversationId,owner,id),preview=query.get('preview')==='1'&&!!file.previewType
          res.writeHead(200,{'content-type':preview?file.previewType!:'application/octet-stream','content-length':file.bytes,'content-disposition':(preview?'inline':'attachment')+'; filename="attachment"; filename*=UTF-8\'\''+encodeURIComponent(file.name),'content-security-policy':"default-src 'none'; sandbox"})
          res.end(req.method==='HEAD'?undefined:readFileSync(file.path));return
        }
      }
      const match=path.match(/^\/api\/chat\/conversations\/([a-f0-9-]{36})(?:\/(checkpoints|checkpoint-origin|assistants|model|messages|events|cancel|pause|resume|files|memory|reactions|schedules|goals|experience|context|team-context|references|planning|task-detail|task-acceptance|close-expired-review|approval-history|approvals|decisions|harness-cards|system-permissions|file-reviews))?$/)
      if(match){
        const id=match[1]!,action=match[2]
        if (action==='system-permissions' && req.method==='POST') {
          if (!localDesktop) { send(res,403,{code:'local_host_required'});return }
          const input=z.strictObject({id:z.string().uuid(),action:z.enum(['open','check','deny'])}).parse(await operatorBody(req))
          send(res,200,await runtime.chat.systemPermission(id,owner,input.id,input.action,()=>requireCurrentOperator(req)))
          return
        }
        if(action==='checkpoints'){
          const point=z.string().min(3).max(640)
          if(req.method==='GET'){
            send(res,200,runtime.chat.checkpoints(id,owner,point.optional().parse(query.get('before')??undefined)));return
          }
          if(req.method==='POST'){
            const input=z.object({point,operationId:z.string().uuid()}).strict().parse(await operatorBody(req))
            send(res,201,await runtime.chat.forkCheckpoint(id,owner,input.point,input.operationId));return
          }
        }
        if(action==='checkpoint-origin'&&req.method==='GET'){send(res,200,runtime.chat.checkpointOrigin(id,owner));return}
        if(action==='assistants'&&req.method==='POST'){
          const input=z.object({runId:z.string().min(1).max(600),jobId:z.string().min(1).max(200)}).strict().parse(await operatorBody(req))
          send(res,200,await runtime.chat.stopAssistant(id,owner,input.runId,input.jobId));return
        }
        if(action==='model'&&req.method==='GET'){send(res,200,runtime.chat.directModels(id,owner));return}
        if(action==='model'&&req.method==='POST'){
          send(res,200,await chooseModel(id));return
        }
        if(action==='approval-history'&&req.method==='GET'){
          const item=z.string().min(1).max(500),selected=query.get('item')
          if(selected!==null){send(res,200,runtime.chat.approvalRecord(id,owner,item.parse(selected)));return}
          const cursor=query.has('before')||query.has('beforeId')?{
            at:z.coerce.number().int().nonnegative().safe().parse(query.get('before')??undefined),
            id:item.parse(query.get('beforeId')),
          }:undefined
          const result=z.enum(['approved','denied','answered','closed']).optional().parse(query.get('result')??undefined)
          const search=z.string().trim().max(120).optional().parse(query.get('q')??undefined)
          send(res,200,runtime.chat.approvalHistory(id,owner,cursor,{query:search,result}));return
        }
        if(action==='team-context'&&req.method==='GET'){
          const run=z.string().min(1).max(600).optional().parse(query.get('run')??undefined)
          if (run && query.get('timeline') === '1') {
            send(res,200,runtime.chat.timelineContext(id,owner,run));return
          }
          send(res,200,runtime.chat.teamContext(id,owner,run));return
        }
        if(action==='references'&&req.method==='GET'){
          const search=z.string().trim().max(200).parse(query.get('q')??'')
          send(res,200,runtime.chat.references(id,owner,search));return
        }
        if(action==='planning'&&req.method==='POST'){
          const input=planningAction.parse(await operatorBody(req))
          if(input.action==='cancel'){send(res,200,await runtime.chat.cancelPlanning(id,owner,input.planId));return}
          send(res,202,runtime.chat.confirmPlanning(id,owner,input.messageId,(skillId,project)=>library.chatSkill(runtime,endpoint,project,skillId)));return
        }
        if(action==='task-detail'&&req.method==='GET'){
          const task=z.string().min(1).max(500).parse(query.get('task'))
          res.setHeader('cache-control','no-store')
          send(res,200,runtime.chat.taskDetail(id,owner,task));return
        }
        if(action==='task-acceptance'&&req.method==='POST'){
          const input=z.object({task:z.string().min(1).max(500),revision:z.number().int().nonnegative().safe()}).strict().parse(await operatorBody(req))
          const result=runtime.chat.retryTaskAcceptance(id,owner,input.task,input.revision)
          send(res,result.state==='held'?200:202,result);return
        }
        if(action==='close-expired-review'&&req.method==='POST'){
          const input=z.object({ticketId:z.string().min(1).max(500),reviewId:z.string().min(1).max(500)}).strict().parse(await operatorBody(req))
          send(res,200,await runtime.chat.closeExpiredReview(id,owner,input.ticketId,input.reviewId));return
        }
        if(action==='context'&&req.method==='GET'){send(res,200,await runtime.chat.contextUsageWithCatalog(id,owner,query.get('activity')??undefined));return}
        if(action==='file-reviews'){
          const messageId=z.string().min(1).max(500)
          if(req.method==='GET'){send(res,200,runtime.chat.fileReviewText(id,owner,messageId.parse(query.get('message'))));return}
          if(req.method==='POST'){
            const input=z.object({messageId,state:z.enum(['approved','denied'])}).strict().parse(await body(req))
            send(res,200,runtime.chat.answerFileReview(id,owner,input.messageId,input.state));return
          }
        }
        if(action==='approvals'&&req.method==='POST'){
          const input=z.object({id:approvalIdSchema,value:z.union([z.enum(['accept','decline']),z.record(z.string(),z.object({answers:z.array(z.string().min(1).max(8000)).min(1).max(10)}).strict())])}).strict().parse(await operatorBody(req))
          send(res,200,runtime.chat.answerApproval(id,owner,input.id,input.value));return
        }
        if(action==='decisions'&&req.method==='POST'){
          const input=z.union([
            z.object({messageId:z.string().min(1).max(500),answer:z.string().trim().min(1).max(8000),locale:z.string().max(100).optional(),timeZone:chatTimeZone}).strict(),
            z.object({action:z.enum(['answer','renew']),id:z.string().min(1).max(1000),version:z.string().regex(/^[a-f0-9]{64}$/),requestId:z.string().uuid(),text:z.string().trim().min(1).max(10000).optional()}).strict()
          ]).parse(await operatorBody(req))
          if('action' in input){send(res,200,runtime.chat.decide(id,owner,input));return}
          send(res,202,runtime.chat.answerDecision(id,owner,input.messageId,input.answer,input.locale,input.timeZone));return
        }
        if(action==='harness-cards'&&req.method==='POST'){
          const input=z.object({runId:z.string().min(1).max(500),id:z.string().regex(/^[0-9a-f]{64}$/),kind:z.enum(['question','approval']),answer:z.string().trim().min(1).max(8000).optional(),decision:z.enum(['allow','deny']).optional()}).strict().parse(await operatorBody(req))
          send(res,200,runtime.chat.answerHarnessCard(id,owner,input));return
        }
        if(action==='experience'&&req.method==='GET'){
          send(res,200,{library:runtime.chat.roppos.memory.experience.view(owner,id)});return
        }
        if(action==='experience'&&req.method==='PATCH'){
          const input=await operatorBody(req)
          send(res,200,{library:runtime.chat.roppos.memory.experience.control(owner,id,input)});return
        }
        if(action==='goals'&&req.method==='GET'){
          send(res,200,{goals:runtime.chat.personalGoals.list(owner,id),observations:runtime.chat.personalGoals.options(owner,id)});return
        }
        if(action==='goals'&&req.method==='PATCH'){
          const input=observationControl.parse(await operatorBody(req))
          send(res,200,await runtime.chat.personalGoals.configure(owner,id,input));return
        }
        if(action==='goals'&&req.method==='POST'){
          const {goalId,...input}=goalControl.extend({goalId:z.string().uuid()}).parse(await operatorBody(req))
          send(res,200,await runtime.chat.personalGoals.control(owner,id,goalId,input));return
        }
        if(action==='schedules'&&req.method==='PATCH'){
          const input=chatScheduleChange.parse(await body(req))
          send(res,200,runtime.chat.changeSchedule(id,owner,input));return
        }
        if(action==='memory'&&req.method==='GET'){send(res,200,runtime.chat.memory(id,owner));return}
        if(action==='memory'&&req.method==='POST'){
          const input=z.object({kind:z.enum(['manage','memory']),command:z.unknown()}).strict().parse(await body(req))
          send(res,200,runtime.chat.memory(id,owner,input));return
        }
        if(!action&&req.method==='PATCH'){
          const patch=z.object({title:z.string().trim().min(1).max(100).optional(),archived:z.boolean().optional(),appearance:roppoAssistantCreate.shape.appearance.optional()}).strict().parse(await body(req))
          send(res,200,runtime.chat.update(id,owner,patch));return
        }
        if(!action&&req.method==='DELETE'){
          send(res,200,runtime.chat.delete(id,owner));return
        }
        if((!action||action==='messages')&&req.method==='GET'){
          const before=query.has('before')?z.coerce.number().int().positive().parse(query.get('before')):undefined
          const participant=query.has('participant')?z.string().min(1).max(300).parse(query.get('participant')):undefined
          const around=query.has('around')?z.string().min(1).max(500).parse(query.get('around')):undefined
          const decisionsFrom=query.has('decisionsFrom')?z.coerce.number().int().positive().parse(query.get('decisionsFrom')):undefined
          const toolCommands=query.get('toolCommands')==='1'
          if(toolCommands)res.setHeader('cache-control','private, no-store')
          const view=runtime.chat.view(id,owner,before,participant,around,query.get('run')||undefined,decisionsFrom,query.get('withPending')==='1',toolCommands)
          if (!localDesktop) delete view.systemPermissions
          if(query.get('workspacePreview')==='1')
            send(res,200,{...view,conversation:{...view.conversation,preview:runtime.chat.workspacePreview(id,owner)}})
          else send(res,200,view)
          return
        }
        if(action==='files'&&req.method==='GET'){
          const input=z.object({ticket:z.string().min(1).optional(),path:z.string().max(1800).optional(),kind:z.enum(['directory','files']).optional(),offset:z.coerce.number().int().nonnegative().optional(),cursor:z.string().uuid().optional()}).strict().parse(Object.fromEntries(query))
          send(res,200,await runtime.chat.files(id,owner,input));return
        }
        if(action==='reactions'&&req.method==='POST'){
          const input=z.object({messageId:z.string().min(1).max(500),emoji:z.string().min(1).max(32),active:z.boolean(),timeZone:chatTimeZone}).strict().parse(await body(req))
          send(res,200,runtime.chat.react(id,owner,input));return
        }
        if(action==='messages'&&req.method==='POST'){
          const input=z.object({teamTemplate:z.string().optional(),resumeAssistantId:z.string().uuid().optional(),allowSubagents:z.literal(true).optional(),text:z.string().trim().max(messageCharacters),quote:z.object({messageId:z.string().min(1).max(500),excerpt:z.string().trim().min(1).max(8000).optional()}).strict().optional(),attachments:z.array(z.string().uuid()).max(chatUploadLimits.maxFiles).optional(),clientMessageId:z.string().uuid(),skillId:z.string().regex(/^[A-Za-z0-9_-]{28}$/).optional(),startPlan:z.literal(true).optional(),planningId:z.string().uuid().optional(),timeZone:chatTimeZone,openingLocale:z.enum(['en','zh-CN']).optional(),locale:z.string().min(2).max(100).refine(value=>{try{return Intl.getCanonicalLocales(value).length===1}catch{return false}},'Invalid language tag').optional()}).strict().parse(await body(req))
          send(res,202,runtime.chat.send(id,owner,{...input,...(localDesktop&&{localUi:true as const})},
            (skillId,project)=>library.chatSkill(runtime,endpoint,project,skillId)));return
        }
        if((action==='pause'||action==='resume')&&req.method==='POST'){
          const input=z.object({runId:z.string().min(1).max(500)}).strict().parse(await operatorBody(req))
          send(res,200,runtime.chat.controlPendingWork(id,owner,input.runId,action));return
        }
        if(action==='cancel'&&req.method==='POST'){
          const input=z.union([z.object({runId:z.string().min(1).max(500)}).strict(),
            z.object({clientMessageId:z.string().uuid()}).strict()]).parse(await body(req))
          send(res,200,'runId' in input ? await runtime.chat.cancel(id,owner,input.runId) : await runtime.chat.cancelMessage(id,owner,input.clientMessageId));return
        }
        if(action==='events'&&req.method==='GET'){
          runtime.chat.revision(id,owner)
          if(!httpDrain.trackStream(res))return
          res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache','connection':'keep-alive','x-accel-buffering':'no'});res.flushHeaders()
          let last=String(req.headers['last-event-id']??''),heartbeat=0
          const update=()=>{
            if(res.writableEnded||res.destroyed)return
            if(res.writableLength>131072){res.end();return}
            if(changing||unavailable||stopping||!authorized(req)&&!(account.configured?account.authorized(req):sessions.authorized(req))){res.write('event: reconnect\ndata: {}\n\n');res.end();return}
            try{
              const revision=String(runtime.chat.revision(id,owner))
              if(revision!==last){last=revision;res.write('id: '+revision+'\nevent: change\ndata: '+JSON.stringify({revision})+'\n\n')}
              else if(++heartbeat%20===0)res.write(': keepalive\n\n')
            }catch(error){if(error instanceof ChatError&&error.code==='conversation_reset')res.write('event: reset\ndata: {}\n\n');res.end()}
          }
          const unsubscribe=runtime.chat.subscribe(id,owner,update)
          const timer=setInterval(update,750);timer.unref();res.on('close',()=>{clearInterval(timer);unsubscribe()});update();return
        }
      }
      send(res,404,{code:'not_found'});return
    }
    if(req.method==='POST'&&path==='/integrations/cli-mcp'){send(res,200,cliMcpPreview(await operatorBody(req),homedir(),workerProfiles(runtime.config).map(w=>w.id)));return}
    if(req.method==='GET'&&path==='/integrations'){send(res,200,{adapters:runtime.sourceRegistry.catalog(),sources:runtime.config.sources.map(s=>({id:s.id,kind:s.kind,enabled:s.enabled,capabilities:s.capabilities})),tools:configuredConnections(runtime.config.toolConnections)});return}
    if(req.method==='POST'&&path==='/workers'){send(res,200,await runtime.manager.call(await body(req)));return}
    if(req.method==='GET'&&path==='/workers'){send(res,200,runtime.manager.list());return}
    if(req.method==='GET'&&path==='/subscription/accounts'){send(res,200,runtime.subscriptions.list());return}
    if(req.method==='POST'&&path==='/subscription/login'){const input=z.object({account:z.string().optional()}).strict().parse(await body(req)),id=input.account??'account-'+randomUUID();send(res,200,{...await runtime.subscriptions.begin(id),account:id});return}
    if(req.method==='POST'&&path==='/subscription/status'){const input=z.object({attempt:z.string()}).strict().parse(await body(req));send(res,200,runtime.subscriptions.status(input.attempt));return}
    if(req.method==='POST'&&path==='/subscription/logout'){const input=z.object({account:z.string()}).strict().parse(await body(req));send(res,200,await runtime.subscriptions.logout(input.account));return}
    if(req.method==='POST'&&path==='/subscription/models'){const input=z.object({account:z.string()}).strict().parse(await body(req));send(res,200,await runtime.subscriptions.models(input.account));return}
    if(req.method==='POST'&&path==='/operator-link'){send(res,200,{url:sessions.link(runtime.config.http?.publicOrigin??endpoint),expiresIn:600});return}

    if(req.method==='GET'&&path==='/entry-setup'){send(res,200,await entries.info());return}
    if(path==='/entry-workspace/attention/read'){
      requireCurrentOperator(req)
      if(req.method!=='POST'){send(res,405,{code:'method_not_allowed'});return}
      if(req.headers.origin!==requestOrigin&&!authorized(req)){send(res,403,{code:'same_origin_required'});return}
      const input=z.object({id:z.string().regex(/^[a-z_]+:[a-f0-9]{64}$/),observed:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(await operatorBody(req))
      const reader=account.status(req).user?.id??'local-operator'
      const ok=new OperatorAttention(()=>runtime).markRead(reader,input.id,input.observed)
      send(res,ok?200:409,ok?{read:true}:{code:'operator_attention_changed'});return
    }
    if(path==='/entry-workspace/attention'){
      requireCurrentOperator(req)
      if(req.method!=='GET'){send(res,405,{code:'method_not_allowed'});return}
      const query=new URL(req.url!,requestOrigin).searchParams
      const inbox=query.getAll('inbox')
      if(inbox.length>1||inbox.length===1&&inbox[0]!=='1'){send(res,400,{code:'operator_attention_query_invalid'});return}
      query.delete('inbox')
      if([...query].some(([key,value])=>!['offset','limit'].includes(key)||query.getAll(key).length!==1||!/^(0|[1-9][0-9]*)$/.test(value))){send(res,400,{code:'operator_attention_query_invalid'});return}
      const input=z.object({offset:z.coerce.number().int().min(0).max(1_000_000).default(0),limit:z.coerce.number().int().min(1).max(100).default(25)}).strict().safeParse(Object.fromEntries(query))
      if(!input.success){send(res,400,{code:'operator_attention_query_invalid'});return}
      try{send(res,200,new OperatorAttention(()=>runtime).snapshot(input.data.offset,input.data.limit,Date.now(),inbox.length?account.status(req).user?.id??'local-operator':undefined))}catch{send(res,503,{code:'operator_attention_unavailable'})};return
    }
    if(req.method==='GET'&&path==='/entry-workspace'){
      const query=new URL(req.url!,'http://localhost').searchParams,input=z.object({offset:z.coerce.number().int().min(0).default(0),limit:z.coerce.number().int().min(1).max(100).default(25),
        state:z.enum(['attention','running','replied','ready','closed','queued']).optional(),search:z.string().max(200).optional()}).parse(Object.fromEntries(query))
      try{send(res,200,runtime.scopes.readOnly(()=>runtime.memory.readOnly(()=>operatorWorkspace(runtime,input.offset,input.limit,{state:input.state,search:input.search}))))}catch{send(res,503,{code:'operator_workspace_unavailable'})};return
    }
    if(req.method==='GET'&&path.startsWith('/entry-workspace/task/')){
      const id=decodeURIComponent(path.slice('/entry-workspace/task/'.length))
      try{const task=runtime.scopes.readOnly(()=>runtime.memory.readOnly(()=>operatorTask(runtime,id)));send(res,task?200:404,task??{code:'task_missing',error:'This work is no longer available.'})}catch{send(res,503,{code:'operator_workspace_unavailable'})};return
    }
    if(req.method==='POST'&&path==='/entry-setup/probe'){const input=z.object({entryId:z.enum(entryIds),credentials:z.object({appId:z.string().trim().min(1).max(16000).optional(),appSecret:z.string().trim().min(1).max(16000).optional()}).strict().optional()}).strict().parse(await body(req));send(res,200,await entries.probe(input.entryId,input.credentials));return}
    if(req.method==='POST'&&path==='/entry-setup/plan'){send(res,200,entries.plan(await body(req)));return}
    if(req.method==='POST'&&path==='/entry-setup/model/plan'){send(res,200,onboarding.connectionPlan(await body(req)));return}
    if(req.method==='POST'&&path==='/entry-setup/model/check'){const input=z.object({id:z.string().uuid()}).strict().parse(await body(req));send(res,200,await onboarding.check(input.id));return}
    const routerAction=/^\/model-connections\/openrouter\/(start|status|models|plan|cancel)$/.exec(path)
    if(req.method==='POST'&&routerAction){
      if(!browserOperator||req.headers.origin!==requestOrigin)throw new OnboardingError('browser_required','请在已登录的 Roppo 浏览器中授权。',403)
      const input=await operatorBody(req)
      const owner=account.status(req).user?.id??'local-operator'
      send(res,200,await openRouterSetup.handle(routerAction[1]!,req,res,requestOrigin,owner,input));return
    }
    if(req.method==='POST'&&path==='/model-connections/opencode/test'){
      send(res,200,await onboarding.testLocalOpenCode(await operatorBody(req)));return
    }
    if(req.method==='POST'&&path==='/model-connections/remove'){
      const input=await operatorBody(req)
      send(res,200,removeModelConnection(runtime,input));return
    }
    if(req.method==='POST'&&path==='/model-connections/check'){send(res,200,await onboarding.checkConnection(await body(req)));return}
    if(req.method==='POST'&&path==='/model-connections/models'){send(res,200,await onboarding.models(await body(req)));return}
    if(req.method==='GET'&&path==='/model-connections/capabilities'){
      const query=new URL(req.url!,requestOrigin).searchParams
      const input=z.object({backend:z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),model:z.string().trim().min(1).max(300).optional(),refresh:z.literal('1').optional()}).strict().parse(Object.fromEntries(query))
      res.setHeader('cache-control','no-store')
      send(res,200,await modelCapabilities.read(runtime,input.backend,input.model,options.configurationPreview===true,input.refresh==='1'));return
    }
    if(req.method==='POST'&&(path==='/entry-setup/apply'||path==='/entry-setup/model/apply')){
      const input=z.object({id:z.string().uuid()}).strict().parse(await operatorBody(req));changing=true
      try{send(res,200,await entries.apply(input.id,rebuild,()=>requireApplyOperator(req)))}finally{changing=false}return
    }
    if(req.method==='POST'&&path==='/entry-setup/install'){const input=z.object({entryId:z.enum(entryIds)}).strict().parse(await body(req));send(res,200,await entries.install(input.entryId));return}
    if(req.method==='GET'&&path==='/entry-setup/client-config'){const id=new URL(req.url!,'http://localhost').searchParams.get('entryId');send(res,200,entries.clientConfig(z.enum(entryIds).parse(id)));return}
    if(req.method==='POST'&&path==='/entry-setup/verification'){const input=z.object({entryId:z.enum(entryIds),sourceId:z.string().optional(),language:z.enum(['en','zh']).default('en')}).strict().parse(await body(req));send(res,200,entries.beginVerification(input.entryId,input.sourceId,input.language));return}
    if(req.method==='GET'&&path.startsWith('/entry-setup/verification/')){send(res,200,entries.verification(path.slice('/entry-setup/verification/'.length)));return}
    if(req.method==='POST'&&path==='/entry-setup/allow'){const input=z.object({revision:z.number().int(),sourceId:z.string(),actor:z.string()}).strict().parse(await body(req));send(res,200,entries.allow(input.revision,input.sourceId,input.actor));return}
    if(req.method==='POST'&&path==='/entry-setup/share'){const input=z.object({entryIds:z.array(z.enum(entryIds)).min(1).max(20)}).strict().parse(await body(req));send(res,200,await entries.share(input.entryIds));return}
    if(req.method==='GET'&&path==='/onboarding'){send(res,200,onboarding.info());return}
    if(req.method==='POST'&&path==='/onboarding/plan'){send(res,200,onboarding.plan(await body(req)));return}
    if(req.method==='POST'&&path==='/onboarding/check'){const input=z.object({id:z.string().uuid()}).strict().parse(await body(req));send(res,200,await onboarding.check(input.id));return}
    if(req.method==='POST'&&path==='/onboarding/apply'){
      const input=z.object({id:z.string().uuid()}).strict().parse(await operatorBody(req));if(changing)throw new OnboardingError('configuration_busy','Another setup is being applied.',409);changing=true
      try{send(res,200,await onboarding.apply(input.id,rebuild,()=>requireApplyOperator(req)))}finally{changing=false}
      return
    }
    if(req.method==='POST'&&path==='/decision/probe'){
      const input=z.object({config:decisionConfigSchema,text:z.string().min(1).max(4000)}).strict().parse(await body(req))
      if(options.configurationPreview){send(res,403,{code:'preview_restricted'});return}
      send(res,200,await runtime.decision.probe(input.config,input.text));return
    }
    if(req.method==='GET'&&path==='/decision/calls'){send(res,200,runtime.decision.records());return}
    if(req.method==='GET'&&path==='/configuration'){send(res,200,{...configurationSnapshot(runtime),preview:options.configurationPreview===true});return}
    if(req.method==='POST'&&path==='/merge-authorize'){
      const input=z.object({id:z.string(),source:z.string(),number:z.number().int().positive(),head:z.string().regex(/^[a-f0-9]{40}$/)}).strict().parse(await body(req))
      send(res,200,await runtime.merger.authorize(input.id,input.source,input.number,input.head));return
    }
    if(req.method==='POST'&&path==='/merge-revoke'){
      const input=z.object({source:z.string(),number:z.number().int().positive()}).strict().parse(await body(req))
      runtime.merger.revoke(input.source,input.number);send(res,200,{ok:true});return
    }
    if(req.method==='POST'&&path==='/setup-check'){send(res,200,await runtime.setup.check());return}
    if(req.method==='POST'&&path==='/members-preview'){const input=z.object({source:z.string(),scope:z.string().optional()}).strict().parse(await body(req));send(res,200,await runtime.setup.previewMembers(input.source,input.scope));return}
    if(req.method==='POST'&&path==='/members-apply'){const input=z.object({id:z.string()}).strict().parse(await body(req));send(res,200,runtime.setup.applyMembers(input.id));return}
    if(req.method==='POST'&&path==='/read'){const {ticketId,...input}=readSchema.extend({ticketId:z.string().optional()}).parse(await body(req));send(res,200,await runtime.resources.read(input,ticketId?{ticketId}:{}));return}
    if(req.method==='POST'&&path==='/prompt-preview'){
      const input=z.object({role:z.enum(['router','worker']),mode:z.enum(previewModes).optional(),sourceId:z.string().optional(),workerId:z.string().optional(),prompts:patchSchema.shape.prompts,execution:patchSchema.shape.execution,backends:patchSchema.shape.backends}).strict().parse(await body(req)),id=randomUUID()
      const previewConfig={...runtime.config,...(input.prompts?{prompts:input.prompts}:{}),...(input.execution?{execution:input.execution}:{}),...(input.backends?{backends:input.backends}:{})}
      const result={id,...runtime.previewPrompt(input,previewConfig),revision:runtime.settings.current().revision,at:Date.now()};runtime.store.put('prompt-preview',id,result);send(res,200,{...result,resource:'prompt-preview/'+id});return
    }
    if(req.method==='GET'&&path==='/prompts'){send(res,200,{parts:promptStatus(runtime.config),history:runtime.store.list('prompt-use')});return}
    if(req.method==='POST'&&path==='/source-replay'){
      const input=z.object({source:z.string(),scope:z.string().optional(),since:z.string().datetime()}).strict().parse(await body(req))
      const source=runtime.sources.get(input.source)
      if(!source)throw Error('Unknown source')
      if(!source.replay)throw Error('This adapter does not support polling replay; resend original event IDs through its event transport')
      const cursor=source.replay(input.scope,input.since)
      runtime.store.put('source-cursor',cursor.key,{since:cursor.since})
      send(res,200,{ok:true});return
    }
    if(req.method==='POST'&&path==='/retry-delivery'){
      const input=z.object({id:z.string()}).strict().parse(await body(req))
      runtime.store.retryDelivery(input.id);send(res,200,{ok:true});return
    }
    if(req.method==='POST'&&path==='/deliver-pr'){
      const input=z.object({id:z.string(),source:z.string(),title:z.string().min(1),body:z.string()}).strict().parse(await body(req))
      send(res,200,await deliverDraft(runtime,input.id,input.source,input.title,input.body));return
    }
    if(req.method==='POST'&&path==='/domain'){
      const input=z.object({action:z.enum(['reevaluate','attach','bind','context','unrelated','unsubscribe','note','dismiss']),id:z.string(),source:z.string().optional(),thread:z.string().optional(),triggerId:z.string().optional(),text:z.string().optional()}).strict().parse(await body(req))
      if(input.action==='reevaluate')runtime.engine.reevaluate(input.id)
      else if(input.action==='dismiss')runtime.engine.dismiss(input.id)
      else if(input.action==='unsubscribe')runtime.engine.unsubscribe(input.id)
      else if(input.action==='note')runtime.engine.note(input.id,input.text??'')
      else if(input.action==='attach'){if(!input.triggerId)throw Error('triggerId required');runtime.engine.attach(input.id,input.triggerId)}
      else {
        if(!input.source||!input.thread)throw Error('source and thread required')
        const source=runtime.sources.get(input.source);if(!source)throw Error('Unknown source')
        if(source.validThread&&!source.validThread(input.thread))throw Error('Thread is outside configured source')
        if(input.action==='bind')runtime.engine.bindThread(input.id,{source:input.source,id:input.thread},true)
        else if(input.action==='context')runtime.engine.followForContext(input.id,{source:input.source,id:input.thread})
        else runtime.engine.markUnrelated(input.id,input.source+':'+input.thread,input.text??'Unrelated')
      }
      send(res,200,{ok:true});return
    }
    if(path==='/agent-persona'&&req.method==='GET'){send(res,200,personaFiles(runtime,Object.fromEntries(new URL(req.url!,'http://localhost').searchParams)));return}
    if(path==='/agent-persona'&&req.method==='POST'){send(res,200,importPersonaFile(runtime,await body(req)));return}
    if(req.method==='POST'&&(path==='/api/settings/mcp'||path==='/api/settings/mcp/check'||path==='/api/settings/mcp/discover'||path==='/api/settings/mcp/remove')){
      if(!localDesktop||!browserOperator){send(res,403,{code:'local_host_required',error:'在本机已登录的浏览器中管理 MCP 连接。'});return}
      const input=await operatorBody(req)
      const result=path.endsWith('/check')?await checkMcpConnection(runtime,input)
        :path.endsWith('/discover')?await discoverMcpConnection(runtime,input)
        :path.endsWith('/remove')?removeMcpConnection(runtime,input):editMcpConnection(runtime,input)
      send(res,200,result);return
    }
    if(req.method==='GET'&&path==='/settings'){send(res,200,{current:runtime.settings.current(),history:runtime.settings.history()});return}
    if(req.method==='POST'&&path==='/settings'){
      const input=z.object({revision:z.number().int(),patch:z.unknown()}).strict().parse(await body(req))
      send(res,200,runtime.updateSettings(input.revision,input.patch));return
    }
    if(req.method==='POST'&&path==='/approval'){
      const input=z.object({id:z.string(),answer:z.unknown()}).strict().parse(await body(req))
      const approval=runtime.store.get<import('./approvals.ts').Approval>('approval',input.id)
      if(approval?.chat)runtime.chat.answerApproval(approval.chat.conversationId,account.status(req).user?.id??'local-operator',input.id,input.answer)
      else runtime.approvals.answer(input.id,input.answer)
      send(res,200,{ok:true});return
    }
    if(req.method==='POST'&&path==='/steer'){
      const input=z.object({id:z.string(),text:z.string().min(1).max(10000)}).strict().parse(await body(req))
      await runtime.steer(input.id,input.text);send(res,200,{accepted:true});return
    }
    if(req.method==='POST'&&path==='/watchdog'){
      const input=z.object({at:z.number(),uncertain:z.array(z.string()),stalled:z.array(z.string()).default([])}).strict().parse(await body(req))
      runtime.store.put('health','watchdog',input);send(res,200,{ok:true});return
    }
    if(req.method==='POST'&&path==='/context'){
      const input=z.object({source:z.string(),thread:z.string()}).strict().parse(await body(req))
      if(input.source==='$agent'){send(res,200,await runtime.resources.read({resource:input.thread}));return}
      const source=runtime.sources.get(input.source)
      if(!source?.context||!source.config.enabled||!source.config.capabilities.resources)throw Error('Source does not provide enabled context reading')
      assertConnectorResourceAccess(source.config,'conversation')
      const context=await source.context(input.thread)
      const current=runtime.sources.get(input.source);if(!current)throw Error('Source is unavailable')
      assertConnectorResourceAccess(current.config,'conversation')
      send(res,200,context);return
    }
    if (req.method === 'GET' && path === '/status') {
      const client=String(req.headers['x-roppo-client']??req.headers['x-agenthub-client']??''),bridge=String(req.headers['x-roppo-bridge']??req.headers['x-agenthub-bridge']??''),query=new URL(req.url!,'http://localhost').searchParams
      const filter=z.object({discussion:z.string().min(1).max(300).optional(),requestId:z.string().min(1).max(200).optional()}).strict().parse(Object.fromEntries(['discussion','requestId'].filter(k=>query.has(k)).map(k=>[k,query.get(k)])))
      const bridgeClient=clientIds.includes(client as any)
      if(!bridgeClient&&!filter.discussion&&!filter.requestId){send(res,200,runtime.status());return}
      const view=clientStatus(runtime,filter)
      if(bridgeClient&&bridge.length<=100){
        const sentReply=runtime.store.db.prepare("SELECT 1 FROM outbox WHERE status='sent' AND json_extract(body,'$.kind')='reply' AND json_extract(body,'$.ticketId')=? LIMIT 1")
        for(const ticket of view.tickets){
          const request=runtime.store.get<any>('entry-client-event',ticket.origin.triggerId)
          if(request?.client===client&&request.bridge===bridge&&ticket.run?.phase==='idle'&&ticket.run.result&&!ticket.run.replyTruncated&&ticket.run.result.length<=4000&&sentReply.get(ticket.id))runtime.store.put('entry-client-receipt',ticket.id,{client,bridge,legacyBridge:!bridge,at:Date.now()})
        }
      }
      send(res,200,view);return
    }
    if(req.method==='POST'&&path==='/request'){
      if(runtime.config.execution.router?.mode==='client'){send(res,409,{code:'client_router_use_worker_manage',error:'This CLI conversation is the Router. Use worker_manage list/assign/result in this conversation; no second Router model is started.'});return}
      const input=z.object({text:z.string().min(1).max(messageCharacters),discussion:z.string().min(1).max(300).optional(),requestId:z.string().min(1).max(200).optional()}).strict().parse(await body(req))
      const source=runtime.config.sources.find(s=>s.kind==='local'&&s.enabled);if(!source)throw new OnboardingError('local_entry_missing','Add a local operator source before connecting a client.')
      const discussion=input.discussion??randomUUID(),requestId=input.requestId??randomUUID(),result=runtime.receive(source.id,source.allowedActors[0]!,{id:requestId,thread:discussion,text:input.text,addressed:true}) as any
      const client=String(req.headers['x-roppo-client']??req.headers['x-agenthub-client']??''),bridge=String(req.headers['x-roppo-bridge']??req.headers['x-agenthub-bridge']??'').slice(0,100);if(clientIds.includes(client as any))runtime.store.put('entry-client-event',result.triggerId,{client,bridge,at:Date.now()})
      send(res,202,{...result,discussion,requestId,next:{tool:'agent_status',arguments:{discussion,requestId}}});return
    }
    if (req.method === 'POST' && path === '/send') {
      const input = z.object({ source: z.string(), event: incomingSchema }).strict().parse(await body(req))
      const source = runtime.sources.get(input.source)
      if (!source || source.config.kind !== 'local') throw new Error('Use the authenticated connector for external events')
      const result=runtime.receive(input.source, source.config.allowedActors[0]!, input.event) as any,client=String(req.headers['x-roppo-client']??req.headers['x-agenthub-client']??'')
      if(clientIds.includes(client as any))runtime.store.put('entry-client-event',result.triggerId,{client,bridge:String(req.headers['x-roppo-bridge']??req.headers['x-agenthub-bridge']??'').slice(0,100),at:Date.now()})
      send(res, 202, result)
      return
    }
    if (req.method === 'POST' && path === '/action') {
      const input = z.object({ action: z.enum(['pause', 'resume', 'stop', 'retry', 'takeover', 'return']), id: z.string().optional() }).strict().parse(await body(req))
      if (input.action === 'pause' || input.action === 'resume') runtime.pause(input.action === 'pause')
      else {
        if (!input.id) throw new Error('Select the work to control')
        if (input.action === 'stop') await runtime.stop(input.id)
        else if (input.action === 'retry') runtime.retry(input.id)
        else if (input.action === 'return') {
          runtime.returnControl(input.id)
          send(res,200,{ok:true,threadId:runtime.store.get<any>('run',input.id)?.threadId,next:'Release the desktop writer before retry. In Codex desktop, archive this worker chat with the official set_thread_archived tool and leave it archived, preserving history. The host unarchives it for each activation and archives it afterward. In CLI, exit codex resume. Then agent_retry resumes the same native thread.'});return
        }
        else { send(res, 200, await runtime.takeover(input.id)); return }
      }
      send(res, 200, { ok: true })
      return
    }
    send(res, 404, { error: 'Unknown endpoint' })
  }
  server.requestTimeout = 5 * 60_000
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(runtime.config.port, runtime.config.http?.listenHost??'127.0.0.1', resolve) })
  let webhookListener:Awaited<ReturnType<typeof serveWebhooks>>|undefined
  try{if(runtime.config.webhooks&&!options.configurationPreview)webhookListener=await serveWebhooks(()=>runtime,runtime.config.webhooks.port,()=>!changing&&!unavailable&&!runtimeClosed)}catch(error){server.close();throw error}
  server.once('close',()=>{feishuPairing.close();officePairing.close();officeAuthorization.close();void webhookListener?.close().catch(()=>{})})
  const address = server.address() as { port: number }
  runtime.endpoint='http://'+(runtime.config.http?.listenHost==='::1'?'[::1]':'127.0.0.1')+':'+address.port
  endpoint=runtime.endpoint
  sessions.bindOrigin(runtime.config.http?.publicOrigin??endpoint)
  try{atomicPrivateFile(connectionFile,JSON.stringify({application:'roppo',version:1,url:endpoint,accessToken:token},null,2)+'\n')}catch(error){await new Promise<void>(r=>server.close(()=>r()));throw error}
  try{delegationServer=runtime.delegation.enabled?await serveDelegation(runtime.delegation,runtime.delegation.preferredPort):undefined}catch(error){await new Promise<void>(resolve=>server.close(()=>resolve()));await runtime.close();throw error}
  runtime.start()
  async function closeRuntime(){
    stopping=true;feishuPairing.close();officePairing.close();officeAuthorization.close()
    await webhookListener?.close().catch(()=>{});await stopRuntime()
  }
  let shutdownPromise:Promise<void>|undefined
  function shutdown(){
    shutdownPromise??=httpDrain.close().then(closeRuntime)
    return shutdownPromise
  }
  return {server,url:endpoint,webhookUrl:webhookListener?.url,operatorUrl:sessions.link(runtime.config.http?.publicOrigin??endpoint),tokenPath,connectionFile,get runtime(){return runtime},closeRuntime,shutdown}
}
function send(response: ServerResponse, status: number, value: unknown) {
  if (!response.headersSent) response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(value))
}
