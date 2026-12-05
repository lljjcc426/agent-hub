import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'
import { quoteSshArgument, sshLaunch, sshTargetAddress } from '../connectors/ssh.js'
import { ToolNotExecutedError } from '../contracts/errors.js'
import { remoteWorkspaceOptions, remoteWorkspaceProtocol } from './workspace-profile.js'

const maxArchiveBytes = 80 * 1024 * 1024
const platforms = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'] as const
const platformSchema = z.enum(platforms)
const bundleManifest = z.strictObject({
  format: z.literal(1),
  protocol: z.literal(remoteWorkspaceProtocol),
  node: z.string().regex(/^v\d+\.\d+\.\d+$/),
  archives: z.record(platformSchema, z.strictObject({
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    bytes: z.number().int().positive().max(maxArchiveBytes),
  })),
})

const managedRoot = '.local/share/roppo-harness/managed'
// Keep release files outside the file tools' visible paths even under a custom project directory.
const releasePrefix = '.release-'
const bootstrap = `
set -eu
workspace_path="\${PATH:-/usr/bin:/bin}"
export PATH=/usr/bin:/bin
root="$1"
if [ -z "$root" ]; then root="$HOME/${managedRoot}"; fi
shift
system=$(uname -s)
private_directory() {
  [ ! -L "$1" ] && [ -d "$1" ] && [ -O "$1" ] || return 1
  case "$system" in
    Darwin) mode=$(stat -f '%Lp' "$1") || return 1 ;;
    *) mode=$(stat -c '%a' "$1") || return 1 ;;
  esac
  [ "$mode" = 700 ]
}
ready() {
  private_directory "$root" && private_directory "$destination" &&
  [ ! -L "$destination/node" ] && [ -f "$destination/node" ] && [ -x "$destination/node" ] &&
  [ ! -L "$destination/workspace.mjs" ] && [ -f "$destination/workspace.mjs" ] &&
  [ ! -L "$destination/.ready" ] && [ -f "$destination/.ready" ] &&
  [ "$(cat "$destination/.ready")" = "$digest" ]
}
`

const probe = bootstrap + `
case "$system:$(uname -m)" in
  Darwin:arm64) platform=darwin-arm64; digest="$1" ;;
  Darwin:x86_64) platform=darwin-x64; digest="$2" ;;
  Linux:aarch64|Linux:arm64) platform=linux-arm64; digest="$3" ;;
  Linux:x86_64) platform=linux-x64; digest="$4" ;;
  *) printf 'unsupported\\n'; exit ;;
esac
if [ "$system" = Linux ] && ! getconf GNU_LIBC_VERSION >/dev/null 2>&1; then
  printf 'unsupported\\n'; exit
fi
cd "$5"
destination="$root/${releasePrefix}$digest"
if ready; then
  status=ready
elif { [ -e "$root" ] || [ -L "$root" ]; } && ! private_directory "$root"; then
  status=private-directory-required
elif [ -e "$destination" ] || [ -L "$destination" ]; then
  status=invalid-release
else
  status=missing
fi
printf '%s %s\\n' "$platform" "$status"
`

// The archive is the only input on stdin. A release appears after validation and an atomic rename.
const install = bootstrap + `
umask 077
digest="$1"
bytes="$2"
version="$3"
protocol="$4"
destination="$root/${releasePrefix}$digest"
mkdir -p "$root"
private_directory "$root" || exit 20
stage=$(mktemp -d "$root/.install.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
trap 'exit 21' HUP INT TERM
archive="$stage/archive.tar.gz"
cat > "$archive"
[ "$(wc -c < "$archive")" -eq "$bytes" ] || exit 22
if command -v sha256sum >/dev/null 2>&1; then
  actual=$(sha256sum < "$archive" | cut -d ' ' -f 1)
else
  actual=$(shasum -a 256 < "$archive" | cut -d ' ' -f 1)
fi
[ "$actual" = "$digest" ] || exit 22
if ready; then printf '%s\\n' "$digest"; exit; fi
payload="$stage/payload"
mkdir "$payload"
tar --no-same-owner --no-same-permissions -xzf "$archive" -C "$payload"
unset NODE_OPTIONS NODE_PATH NODE_V8_COVERAGE NODE_COMPILE_CACHE
[ "$("$payload/node" --version)" = "$version" ] || exit 23
[ "$("$payload/node" "$payload/workspace.mjs" --protocol)" = "$protocol" ] || exit 23
printf '%s\\n' "$digest" > "$payload/.ready"
"$payload/node" --input-type=commonjs -e '
  try { require("node:fs").renameSync(process.argv[1], process.argv[2]) }
  catch (error) { if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error }
' "$payload" "$destination"
ready || exit 20
printf '%s\\n' "$digest"
`

const launchWorkspace = bootstrap + `
digest="$1"
destination="$root/${releasePrefix}$digest"
shift
ready || exit 20
export PATH="$workspace_path"
unset NODE_OPTIONS NODE_PATH NODE_V8_COVERAGE NODE_COMPILE_CACHE
exec "$destination/node" "$destination/workspace.mjs" "$@"
`

type Address = z.infer<typeof sshTargetAddress>

function launch({ hostAlias, configFile }: Address, program: string, args: string[]) {
  return sshLaunch({ hostAlias, configFile },
    '/bin/sh -c ' + [program, 'roppo-ssh-workspace', ...args].map(quoteSshArgument).join(' '))
}

function exchange(address: Address, program: string, args: string[], signal: AbortSignal, archive?: { path: string; bytes: number }) {
  signal.throwIfAborted()
  const { command, args: sshArgs } = launch(address, program, args)
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(archive ? 300_000 : 20_000)])
  let child!: ReturnType<typeof execFile>
  const result = new Promise<string>((resolve, reject) => {
    child = execFile(command, sshArgs, {
      signal: deadline, maxBuffer: 8192, windowsHide: true,
      // Login helpers and ProxyCommand get the same environment during provisioning and MCP use.
      env: { ...getDefaultEnvironment(), SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK },
    }, (error, stdout) => {
      if (signal.aborted) reject(signal.reason)
      else if (error) reject(new ToolNotExecutedError(archive
        ? 'The remote workspace bundle could not be verified and installed'
        : 'Cannot connect to the SSH workspace. Check the host key, login and project directory.'))
      else resolve(stdout.trim())
    })
  })
  const stdin = child.stdin!
  if (!archive) {
    stdin.end()
    return result
  }
  const upload = pipeline(createReadStream(archive.path, { end: archive.bytes - 1 }), stdin, { signal: deadline })
  return Promise.all([result, upload]).then(([receipt]) => receipt).catch(error => {
    child.kill()
    signal.throwIfAborted()
    if (error instanceof ToolNotExecutedError) throw error
    throw new ToolNotExecutedError('The SSH workspace upload was interrupted')
  })
}

export async function provisionSshWorkspace(
  address: Address, settings: z.infer<typeof remoteWorkspaceOptions>, bundleDirectory: string, signal: AbortSignal,
) {
  address = sshTargetAddress.parse(address)
  const { installRoot, write, shell } = remoteWorkspaceOptions.parse(settings)
  const root = installRoot ? posix.normalize(installRoot).replace(/\/+$/, '') : ''
  signal.throwIfAborted()
  const bundles = await readFile(join(bundleDirectory, 'manifest.json'), 'utf8')
    .then(raw => bundleManifest.parse(JSON.parse(raw)))
    .catch(() => { throw new ToolNotExecutedError('Roppo’s bundled SSH workspace runtime is missing or invalid') })
  const response = await exchange(address, probe, [
    root, ...platforms.map(platform => bundles.archives[platform].sha256), address.directory,
  ], signal)
  const [reportedPlatform, state] = response.split(' ')
  const platform = platformSchema.safeParse(reportedPlatform)
  if (response === 'unsupported')
    throw new ToolNotExecutedError('SSH workspaces require macOS or glibc Linux on x64 or arm64')
  if (!platform.success || response !== platform.data + ' ' + state)
    throw new ToolNotExecutedError('The SSH workspace returned an invalid installation status')
  if (state === 'private-directory-required')
    throw new ToolNotExecutedError('The SSH workspace install directory must be private and owned by the SSH user')
  if (state === 'invalid-release')
    throw new ToolNotExecutedError('The cached SSH workspace release is incomplete or invalid')
  if (state !== 'ready' && state !== 'missing')
    throw new ToolNotExecutedError('The SSH workspace returned an invalid installation status')
  const { sha256, bytes } = bundles.archives[platform.data]
  if (state === 'missing') {
    const path = join(bundleDirectory, sha256 + '.tar.gz')
    const archive = await stat(path).catch(() => undefined)
    if (!archive?.isFile() || archive.size !== bytes)
      throw new ToolNotExecutedError('Roppo’s SSH workspace archive is missing or incomplete')
    const installed = await exchange(address, install,
      [root, sha256, String(bytes), bundles.node, bundles.protocol], signal, { path, bytes })
    if (installed !== sha256) throw new ToolNotExecutedError('The remote workspace did not confirm installation')
  }
  signal.throwIfAborted()
  return {
    release: sha256,
    launch: launch(address, launchWorkspace, [
      root, sha256, '--workspace', address.directory,
      ...(write ? ['--write'] : []), ...(shell ? ['--shell'] : []),
    ]),
  }
}
