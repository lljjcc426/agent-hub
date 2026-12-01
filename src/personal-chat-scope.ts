import type {Runtime} from './runtime.ts'

/** A fresh personal installation can bind its first Chat before admitting its first trigger. */
export function canBootstrapPersonalChat(host:Pick<Runtime,'config'|'store'>){
 return host.config.personalWorkspace===true && host.config.execution.router?.mode==='host' &&
  host.config.sources.every(source=>source.kind==='local') && host.config.sources.some(source=>source.enabled&&source.allowedActors.length>0) &&
  !host.store.db.prepare(`SELECT 1 FROM records WHERE kind IN (
   'trigger','ticket','worker-assignment','entry-binding','router-route','memory-fact','memory-evidence','scope-migration'
  ) LIMIT 1`).get()
}
