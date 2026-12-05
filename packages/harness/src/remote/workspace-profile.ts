import { z } from 'zod'
import { posix } from 'node:path'
import { quoteSshArgument, sshLaunch, sshTargetAddress } from '../connectors/ssh.js'

export const remoteWorkspaceProtocol = 'roppo-workspace-v1'
export const remoteReleaseRoot = '.local/share/roppo-harness/releases'
export const remotePackageEntry = 'node_modules/@roppo/harness/dist/cli/bin.js'
export const remoteInstallRoot = sshTargetAddress.shape.directory.refine(path => posix.normalize(path) !== '/', 'Choose a private install directory')

export const remoteWorkspaceOptions = z.strictObject({
  release: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  installRoot: remoteInstallRoot.optional(),
  write: z.boolean().optional(),
  shell: z.boolean().optional(),
}).refine(profile => !profile.shell || profile.write, 'Remote commands require a writable workspace grant')

export function remoteWorkspaceTools(write = false, shell = false) {
  const readOnly = ['workspace_info', 'file_list', 'file_read', 'file_search']
  return {
    readOnly,
    allowed: [...readOnly, ...(write ? ['file_edit', 'file_patch'] : []), ...(shell ? ['workspace_run'] : [])],
  }
}

export function sshWorkspaceLaunch(address: z.infer<typeof sshTargetAddress>, settings: z.infer<typeof remoteWorkspaceOptions>) {
  const { directory, ...ssh } = sshTargetAddress.parse(address)
  const { release, installRoot, write, shell } = remoteWorkspaceOptions.parse(settings)
  if (!release) throw new Error('A legacy SSH workspace launch requires a release')
  const entry = installRoot
    ? quoteSshArgument(`${installRoot.replace(/\/+$/, '')}/${release}/${remotePackageEntry}`)
    : `"$HOME/${remoteReleaseRoot}/${release}/${remotePackageEntry}"`
  const command = [
    'exec node', entry, 'serve-workspace', '--workspace', quoteSshArgument(directory),
    ...(write ? ['--write'] : []), ...(shell ? ['--shell'] : []),
  ].join(' ')
  return sshLaunch(ssh, command)
}
