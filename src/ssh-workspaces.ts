import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { provisionSshWorkspace, remoteWorkspaceTools, sshWorkspaceLaunch } from '#roppo-harness'
import type { Runtime } from './runtime.ts'
import { sshAddress } from './device-settings.ts'
import type { ToolConnection } from './connector-config.ts'

const prefix = 'ssh:'

type ManagedSshConnection = Omit<ToolConnection, 'transport'> & {
  sshWorkspace: {
    address: Parameters<typeof provisionSshWorkspace>[0]
    options: Parameters<typeof provisionSshWorkspace>[1]
  }
}

export type DirectConnectorConfig = ToolConnection | ManagedSshConnection

export function sshWorkspaceTarget(host: Runtime, owner: string, connection: string) {
  if (!connection.startsWith(prefix)) return
  const target = host.devices.active(owner).find(item => item.id === connection.slice(prefix.length))
  if (target?.workspace && !target.checkOnly) return { ...target, workspace: target.workspace }
}

export function sshWorkspaceConnection(host: Runtime, owner: string, connection: string): DirectConnectorConfig | undefined {
  const target = sshWorkspaceTarget(host, owner, connection)
  if (!target) return
  const { workspace } = target
  const address = sshAddress(target)
  const tools = remoteWorkspaceTools(workspace.write, workspace.shell)
  const grants = {
    enabled: true,
    label: target.label,
    deviceGeneration: target.generation,
    allowedTools: tools.allowed,
    readOnlyTools: tools.readOnly,
    assistantReadTools: tools.readOnly.filter(name => name !== 'workspace_info'),
    timeoutMs: 125_000,
  }
  if (!workspace.release) return { ...grants, sshWorkspace: { address, options: workspace } }
  return {
    ...grants,
    transport: {
      kind: 'stdio', ...sshWorkspaceLaunch(address, workspace),
      env: process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: 'SSH_AUTH_SOCK' } : {},
    },
  }
}

export async function openManagedSshWorkspace({ address, options }: ManagedSshConnection['sshWorkspace'], signal: AbortSignal) {
  const checkout = fileURLToPath(new URL('../dist/ssh-workspace/', import.meta.url))
  const embedded = process.platform === 'darwin'
    ? ['/Applications', join(homedir(), 'Applications')].map(apps =>
        join(apps, 'Roppo.app/Contents/Resources/ssh-workspace'))
    : []
  const directory = [checkout, ...embedded].find(path => existsSync(join(path, 'manifest.json'))) ?? checkout
  const agent = process.env.SSH_AUTH_SOCK
  const { release, launch } = await provisionSshWorkspace(address, options, directory, signal)
  return {
    release,
    transport: { kind: 'stdio' as const, ...launch, env: agent ? { SSH_AUTH_SOCK: agent } : undefined },
  }
}
