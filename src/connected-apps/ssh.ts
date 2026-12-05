import { createSshConnection } from '#roppo-harness'
import type { Runtime } from '../runtime.ts'
import { stableDigest } from '../sources.ts'
import type { AppConnection } from './contract.ts'

export function sshConnections(host: Runtime, principal: string) {
  return Object.entries(host.config.sshTargets ?? {})
    .filter(([, target]) => target.owner === principal)
    .map(([id, target]) => {
      const { hostAlias, directory, configFile, label } = target
      const revision = stableDigest(['ssh', id, target])
      const connection = createSshConnection({
        id: 'ssh-' + id,
        principal,
        revision,
        hostAlias,
        directory,
        configFile,
        isCurrent: () => {
          const live = host.config.sshTargets?.[id]
          return host.config.work.network && live?.owner === principal && stableDigest(['ssh', id, live]) === revision
        },
      })
      const provider: AppConnection = {
        ...connection,
        tools: target.workspace ? connection.tools.filter(tool => tool.effect === 'read') : connection.tools,
        approvalFacts: () => ({ host: hostAlias, directory }),
      }
      return { id: 'app:ssh:' + id, label: label ?? 'SSH ' + hostAlias, provider }
    })
}
