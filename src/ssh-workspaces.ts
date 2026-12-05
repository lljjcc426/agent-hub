import { remoteWorkspaceTools, sshWorkspaceLaunch } from '#roppo-harness'
import type { Config } from './config.ts'
import type { ToolConnection } from './connector-config.ts'

const prefix = 'ssh:'

export function sshWorkspaceIds(config: Config, owner: string) {
  if (!config.work.network) return []
  return Object.entries(config.sshTargets ?? {})
    .filter(([, target]) => target.owner === owner && target.workspace)
    .map(([id]) => prefix + id)
}

export function sshWorkspaceTarget(config: Config, owner: string, connection: string) {
  if (!config.work.network || !connection.startsWith(prefix)) return
  const target = config.sshTargets?.[connection.slice(prefix.length)]
  if (target?.owner === owner && target.workspace) return { ...target, workspace: target.workspace }
}

export function sshWorkspaceConnection(config: Config, owner: string, connection: string): ToolConnection | undefined {
  const target = sshWorkspaceTarget(config, owner, connection)
  if (!target) return
  const { hostAlias, directory, configFile, workspace } = target
  const launch = sshWorkspaceLaunch({ hostAlias, directory, configFile }, workspace)
  const tools = remoteWorkspaceTools(workspace.write, workspace.shell)
  return {
    enabled: true,
    label: target.label ?? 'SSH ' + hostAlias,
    transport: { kind: 'stdio', ...launch, env: process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: 'SSH_AUTH_SOCK' } : {} },
    allowedTools: tools.allowed,
    readOnlyTools: tools.readOnly,
    assistantReadTools: tools.readOnly.filter(name => name !== 'workspace_info'),
    timeoutMs: 125_000,
  }
}
