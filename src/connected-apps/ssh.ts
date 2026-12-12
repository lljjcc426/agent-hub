import { createSshConnection } from '#roppo-harness'
import type { Runtime } from '../runtime.ts'
import { deviceFacts, sshAddress } from '../device-settings.ts'
import { stableDigest } from '../sources.ts'
import type { AppConnection } from './contract.ts'

export function sshConnections(host: Runtime, principal: string) {
  return host.devices.active(principal).map(target => {
    const { id, label, tags, purpose, checkOnly, workspace } = target
    const { signal, isCurrent, password } = host.devices.bind(target)
    const revision = stableDigest(['ssh', id, target])
    const connection = createSshConnection({
      id: 'ssh-' + id, principal, revision, ...sshAddress(target),
      isCurrent, password,
    })
    const provider: AppConnection = {
      ...connection,
      tools: workspace || checkOnly ? connection.tools.filter(tool => tool.effect === 'read') : connection.tools,
      approvalFacts: () => deviceFacts(target),
    }
    const device = {
      connection: 'app:ssh:' + id, name: label, purpose, tags,
      access: checkOnly ? 'check' : !workspace ? 'command' : workspace.shell ? 'workspace-shell' : workspace.write ? 'workspace-write' : 'workspace-read',
      ...(workspace && !checkOnly && { workspace: 'ssh:' + id }),
    }
    return { id: device.connection, label, provider, signal, device }
  })
}
