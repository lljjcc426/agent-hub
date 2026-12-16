import {randomUUID} from 'node:crypto'
import {z} from 'zod'
import {isApiBackend} from './backend-config.ts'
import {managedConnections, managedSecrets, prepareManagedConfig} from './managed-config.ts'
import {OnboardingError} from './onboarding.ts'
import type {Runtime} from './runtime.ts'

const removal = z.strictObject({id:z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),revision:z.number().int().nonnegative()})

function assignedTo(host:Runtime,id:string) {
  const {execution,decision}=host.config
  if(execution.backend===id) return '系统默认模型'
  if(execution.direct?.backend===id) return '普通模式默认模型'
  if(execution.router?.backend===id || execution.roles.router===id) return '路由模型'
  if(execution.roles.subagent===id) return '快速子任务模型'
  if(execution.roles.worker===id) return '工作智能体默认模型'
  if(execution.management?.backends?.includes(id)) return '工作智能体可用连接列表'
  const worker=execution.workers?.find(item=>item.backend===id)
  if(worker) return '工作智能体「'+(worker.label??worker.id)+'」'
  if(decision.provider?.kind==='backend' && decision.provider.id===id) return '决策层模型'
  const db=host.store.db
  if(db.prepare("SELECT 1 FROM records WHERE kind='management-scope' AND json_extract(body,'$.router.backend')=? LIMIT 1").get(id)) return '团队路由模型'
  if(db.prepare("SELECT 1 FROM records WHERE kind='worker-template' AND json_extract(body,'$.removedAt') IS NULL AND json_extract(body,'$.manifest.backendId')=? LIMIT 1").get(id)) return '已安装的智能体模板'
}

function hasPendingWork(host:Runtime,id:string) {
  const db=host.store.db
  // Read the model pinned to the request, even if the user has since switched models.
  return db.prepare(`SELECT 1 FROM jobs j JOIN records r
    ON r.kind='chat-run' AND r.id=json_extract(j.payload,'$.triggerId')
    WHERE j.kind IN ('direct','router') AND j.state IN ('pending','running','background','paused','blocked','uncertain')
    AND json_extract(r.body,'$.router.backendId')=? LIMIT 1`).get(id)
    || db.prepare(`SELECT 1 FROM records WHERE kind='run' AND json_extract(body,'$.phase') IN ('starting','running','background','merging','uncertain')
      AND json_extract(body,'$.backendId')=? LIMIT 1`).get(id)
    || db.prepare(`SELECT 1 FROM records INDEXED BY work_live_assignment WHERE kind='work' AND json_extract(body,'$.state') IN ('starting','running')
      AND json_extract(body,'$.kind')='agent' AND CASE WHEN json_valid(json_extract(body,'$.prompt'))
      THEN json_extract(json_extract(body,'$.prompt'),'$.backendId') END=? LIMIT 1`).get(id)
}

/** Keep historical bindings intact. Only an explicit model choice may move a conversation. */
export function removeModelConnection(host:Runtime,input:unknown) {
  const {id,revision}=removal.parse(input)
  if(host.settings.current().revision!==revision) throw new OnboardingError('settings_conflict','连接列表已更新，请重新确认。',409)
  const {config,store}=host
  const definition=config.backends[id]
  if(id==='codex'||definition?.kind==='plugin') throw new OnboardingError('connection_protected','内置连接和部署插件无法在这里删除。')
  if(!Object.hasOwn(config.backends,id)||!definition) throw new OnboardingError('connection_missing','连接不存在。',404)
  const assignment=assignedTo(host,id)
  if(assignment) throw new OnboardingError('connection_assigned',assignment+'正在使用此连接，请先更改设置。')
  if(hasPendingWork(host,id)) throw new OnboardingError('connection_busy','有未结束的任务正在使用此连接，请先完成或停止任务。')

  const backends={...config.backends}
  delete backends[id]
  const overlay=managedConnections(config.stateDir),secrets=managedSecrets(config.stateDir)
  const managed=Object.hasOwn(overlay.backends,id)
  delete overlay.backends[id]
  // Only setup-generated model keys belong to this library. Environment variables,
  // provider accounts and credentials shared with other services must survive.
  const key=isApiBackend(definition)?definition.apiKeyEnv:undefined
  const unused=key && /^(?:ROPPO|AGENTHUB)_SETUP_[A-F0-9]{32}$/.test(key) && secrets[key]
    && !JSON.stringify({...config,backends}).includes(key) && !JSON.stringify(overlay).includes(key)
    ? key : undefined
  const secret=unused && secrets[unused]
  if(unused) delete secrets[unused]
  const change=randomUUID()
  const files=managed||unused ? prepareManagedConfig(config.stateDir,change,overlay,secrets) : undefined
  const previous={...config}
  try {
    store.atomic(()=>{
      host.updateSettings(revision,{backends})
      store.db.prepare("DELETE FROM records WHERE kind='connection-check' AND id=?").run(id)
      // Same commit marker as onboarding, so startup can recover an interrupted file update.
      store.put('onboarding-deployment',change,{revision:revision+1,removed:id})
    })
  } catch(error) {
    Object.assign(config,previous)
    try { files?.rollback() } catch {
      throw new OnboardingError('setup_recovery_required','未能还原连接文件，请重启服务以恢复。',503)
    }
    throw error
  }
  if(unused && process.env[unused]===secret) delete process.env[unused]
  try { files?.finish() } catch {
    // The database commit is durable. Never roll it back on a journal cleanup failure.
    throw new OnboardingError('setup_recovery_required','连接已删除，请重启服务以完成清理。',503)
  }
  return {removed:id,revision:revision+1}
}
