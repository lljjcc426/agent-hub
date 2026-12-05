import { remoteWorkspaceProtocol } from './workspace-profile.js'
import { serveRemoteWorkspace } from './workspace-server.js'

const args = process.argv.slice(2)
try {
  if (args.length === 1 && args[0] === '--protocol') console.log(remoteWorkspaceProtocol)
  else await serveRemoteWorkspace(args)
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Remote workspace initialization failed')
  process.exitCode = 1
}
