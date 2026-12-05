import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { quoteSshArgument, sshLaunch } from '../connectors/ssh.js'
import { remoteInstallRoot, remotePackageEntry, remoteReleaseRoot, remoteWorkspaceProtocol } from './workspace-profile.js'

const maxArchiveBytes = 16 * 1024 * 1024

// Runs under the authenticated remote SSH user. The only data on stdin is the package archive.
const installer = String.raw`
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const { isAbsolute, join } = require('node:path');
const { homedir } = require('node:os');
const [sha, length, installRoot, entry, protocol] = process.argv.slice(1);
const expectedBytes = Number(length);
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 19)) {
  console.error('Remote workspace requires Node.js 22.19 or later');
  process.exit(1);
}

async function check(directory) {
  const metadata = JSON.parse(await fs.readFile(join(directory, 'release.json'), 'utf8'));
  if (metadata.release !== sha || metadata.protocol !== protocol) throw new Error('Existing release metadata is invalid');
  const installed = execFileSync(process.execPath, [join(directory, entry), 'serve-workspace', '--protocol'], { encoding: 'utf8', timeout: 10000 });
  if (installed.trim() !== protocol) throw new Error('Archive does not include the required remote workspace protocol');
  return metadata;
}

async function install() {
  const root = isAbsolute(installRoot) ? installRoot : join(homedir(), installRoot);
  const destination = join(root, sha);
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const identity = await fs.lstat(root);
  if (!identity.isDirectory() || identity.mode & 0o077 || identity.uid !== process.getuid?.()) {
    throw new Error('Remote release directory must be private and owned by the SSH user');
  }
  const stage = await fs.mkdtemp(join(root, '.install-'));
  try {
    const archive = join(stage, 'package.tgz');
    const handle = await fs.open(archive, 'wx', 0o600);
    const digest = createHash('sha256');
    let bytes = 0;
    try {
      for await (const chunk of process.stdin) {
        bytes += chunk.length;
        if (bytes > expectedBytes) throw new Error('Archive exceeds its declared length');
        digest.update(chunk);
        await handle.writeFile(chunk);
      }
    } finally {
      await handle.close();
    }
    if (expectedBytes !== bytes || digest.digest('hex') !== sha) throw new Error('Archive failed integrity validation');
    const prior = await fs.lstat(destination).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (prior) {
      if (!prior.isDirectory()) throw new Error('Remote release path is occupied');
      return await check(destination);
    }
    execFileSync('npm', ['install', '--prefix', stage, '--omit=dev', '--ignore-scripts', '--no-save', '--package-lock=false', '--no-audit', '--no-fund', archive], {
      timeout: 180000, stdio: ['ignore', 'ignore', 'inherit'],
    });
    const pkg = JSON.parse(await fs.readFile(join(stage, 'node_modules/@roppo/harness/package.json'), 'utf8'));
    if (pkg.name !== '@roppo/harness') throw new Error('Archive must contain @roppo/harness');
    const receipt = { release: sha, version: pkg.version, protocol };
    await fs.writeFile(join(stage, 'release.json'), JSON.stringify(receipt), { flag: 'wx', mode: 0o600 });
    await check(stage);
    await fs.unlink(archive);
    try {
      await fs.rename(stage, destination);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
      return await check(destination);
    }
    return receipt;
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

install().then(result => console.log(JSON.stringify(result)), error => {
  console.error(error.message);
  process.exitCode = 1;
});
`

export async function installRemoteHarness(args: string[]) {
  const { values } = parseArgs({ args, options: {
    host: { type: 'string' },
    'ssh-config': { type: 'string' },
    archive: { type: 'string' },
    'install-root': { type: 'string' },
  } })
  if (!values.host || !values.archive) throw new Error('install-ssh requires --host and --archive')
  const installRoot = values['install-root'] ? remoteInstallRoot.parse(values['install-root']) : remoteReleaseRoot
  const file = await stat(values.archive)
  if (!file.isFile() || file.size < 1 || file.size > maxArchiveBytes) throw new Error('Supply a Harness archive of at most 16 MiB')
  const archive = await readFile(values.archive)
  if (archive.length !== file.size) throw new Error('Harness archive changed while reading')
  const release = createHash('sha256').update(archive).digest('hex')
  const remote = 'exec node -e ' + quoteSshArgument(installer) + ' -- ' +
    [release, String(archive.length), installRoot, remotePackageEntry, remoteWorkspaceProtocol].map(quoteSshArgument).join(' ')
  const launch = sshLaunch({ hostAlias: values.host, configFile: values['ssh-config'] }, remote)
  const output = await new Promise<string>((resolve, reject) => {
    const client = spawn(launch.command, launch.args, {
      signal: AbortSignal.timeout(240_000),
      stdio: ['pipe', 'pipe', 'inherit'],
      env: { PATH: process.env.PATH, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
        SystemRoot: process.env.SystemRoot, USERPROFILE: process.env.USERPROFILE },
    })
    let text = ''
    client.stdout.setEncoding('utf8').on('data', chunk => {
      text += chunk
      if (text.length > 16384) client.kill()
    })
    client.stdin.once('error', (error: NodeJS.ErrnoException) => { if (error.code !== 'EPIPE') reject(error) })
    client.once('error', reject)
    client.once('close', (code) => code === 0 ? resolve(text) : reject(new Error('SSH installation did not confirm a release')))
    client.stdin.end(archive)
  })
  const receipt = JSON.parse(output) as { release?: string; version?: string; protocol?: string }
  if (receipt.release !== release || receipt.protocol !== remoteWorkspaceProtocol || typeof receipt.version !== 'string') {
    throw new Error('Invalid SSH installation receipt')
  }
  return receipt
}
