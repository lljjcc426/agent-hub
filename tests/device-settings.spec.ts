import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { deviceCredentials } from '../src/device-credentials.ts'
import { configSchema } from '../src/config.ts'
import { Runtime } from '../src/runtime.ts'
import { serve } from '../src/server.ts'
import { sshConnections } from '../src/connected-apps/ssh.ts'
import { sshWorkspaceConnection } from '../src/ssh-workspaces.ts'
import { sshLaunch } from '../packages/harness/src/connectors/ssh.ts'
import { prepareAskpass } from '../packages/harness/src/connectors/ssh-password.ts'
import { spawnSync } from 'node:child_process'

const dispose: (() => unknown)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const fn of dispose.splice(0).reverse()) await fn()
})
const owner = 'local-operator'
const device = {
  label: '开发机', purpose: '运行集成测试', tags: ['Linux', '构建', '构建'],
  hostAlias: 'devbox', username: 'builder', port: 2222, directory: '/srv/project',
  enabled: false, checkOnly: false,
}
function fixture(sshTargets = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'roppo-device-test-'))
  dispose.push(() => rmSync(cwd, { force: true, recursive: true }))
  const open = (targets = sshTargets) => {
    const host = new Runtime(configSchema.parse({
      stateDir: join(cwd, 'state'), port: 0, work: { network: true, sandboxDriver: 'disabled' },
      sources: [{ id: 'local', kind: 'local', cwd, allowedActors: ['operator'] }], sshTargets: targets,
    }))
    dispose.push(() => host.close())
    return host
  }
  return { host: open(), open }
}

it('stores personal devices per owner, detects stale saves and revokes old grants across edits and restarts', async () => {
  const { host, open } = fixture()
  const settings = host.devices
  const { version } = settings.inventory(owner)
  const saved = await settings.update(owner, { action: 'save', version, device })
  const id = saved.devices[0]!.id
  expect(saved.devices[0]!.tags).toEqual(['Linux', '构建'])
  expect(settings.inventory('someone-else').devices).toEqual([])
  expect(sshConnections(host, owner)).toHaveLength(0)
  await expect(settings.update(owner, { action: 'remove', id, version })).rejects.toThrow(/changed/)
  const active = await settings.update(owner, { action: 'toggle', version: saved.version, id, enabled: true })
  const old = sshConnections(host, owner)[0]!
  expect(await settings.update(owner, { action: 'save', id, version: active.version, device: { ...device, enabled: true } })).toEqual(active)
  expect(old.signal.aborted).toBe(false)
  expect(old.provider.tools.map(tool => tool.name)).toEqual(['ssh_check', 'ssh_exec'])
  expect(old.provider.approvalFacts?.()).toMatchObject({ device: device.label, username: 'builder', port: '2222' })
  expect(sshConnections(host, 'someone-else')).toHaveLength(0)
  const edited = await settings.update(owner, { action: 'save', id, version: active.version,
    device: { ...device, enabled: true, checkOnly: true, port: 2200 } })
  expect(old.signal.aborted).toBe(true)
  expect(old.provider.isCurrent?.()).toBe(false)
  expect(sshConnections(host, owner)[0]!.provider.tools.map(t => t.name)).toEqual(['ssh_check'])
  await dispose.pop()!()
  const next = open()
  expect(next.devices.inventory(owner)).toEqual(edited)
  const before = sshConnections(next, owner)[0]!
  const off = await next.devices.update(owner, { action: 'toggle', id, enabled: false, version: edited.version })
  expect(sshConnections(next, owner)).toEqual([])
  const on = await next.devices.update(owner, { action: 'toggle', id, enabled: true, version: off.version })
  expect(before.provider.isCurrent?.()).toBe(false)
  expect(sshConnections(next, owner)[0]!.provider.isCurrent?.()).toBe(true)
  expect((await next.devices.update(owner, { action: 'remove', id, version: on.version })).devices).toEqual([])
  expect(sshConnections(next, owner)).toEqual([])
})

it('keeps host SSH files and workspace grants out of the editor and disables both tool paths together', async () => {
  const target = { owner, hostAlias: 'lab', directory: '/lab', configFile: join(tmpdir(), 'ssh-config'),
    username: 'gpu', port: 2022, workspace: { write: true, shell: true } }
  const { host, open } = fixture({ lab: target, private: { ...target, owner: 'private' } })
  const view = host.devices.inventory(owner)
  expect(view.devices).toHaveLength(1)
  expect(JSON.stringify(view)).not.toContain('configFile')
  expect(sshConnections(host, owner)[0]!.device.workspace).toBe('ssh:lab')
  expect(sshWorkspaceConnection(host, owner, 'ssh:lab')).toMatchObject({
    sshWorkspace: { address: { username: 'gpu', port: 2022, configFile: target.configFile } },
  })
  const { id, managed, workspace, auth, ...base } = view.devices[0]!
  expect(managed && workspace?.shell).toBe(true)
  await expect(host.devices.update(owner, { action: 'save', id, version: view.version, device: base,
    auth: { kind: 'keychain', password: 'not-allowed' } })).rejects.toThrow()
  await expect(host.devices.update(owner, { action: 'remove', id, version: view.version })).rejects.toThrow()
  await expect(host.devices.update(owner, { action: 'save', id, version: view.version, device: { ...base, hostAlias: 'elsewhere' } })).rejects.toThrow()
  const check = await host.devices.update(owner, { action: 'save', id, version: view.version, device: { ...base, tags: ['GPU'], checkOnly: true } })
  expect(sshConnections(host, owner)[0]!.device.workspace).toBeUndefined()
  expect(sshConnections(host, owner)[0]!.device).toMatchObject({ tags: ['GPU'], access: 'check' })
  const off = await host.devices.update(owner, { action: 'toggle', id, enabled: false, version: check.version })
  expect(sshWorkspaceConnection(host, owner, 'ssh:lab')).toBeUndefined()
  expect(sshConnections(host, owner)).toHaveLength(0)
  expect(host.config.sshTargets!.lab).toMatchObject(target)
  await dispose.pop()!()
  const replaced = open({ lab: { ...target, hostAlias: 'replacement' } })
  expect(replaced.devices.inventory(owner).devices[0]).toMatchObject({ enabled: false, tags: [], hostAlias: 'replacement' })
  await expect(replaced.devices.update(owner, { action: 'toggle', id, enabled: true, version: off.version })).rejects.toThrow()
})

it('rejects credentials, raw client options, invalid endpoints and out-of-account mutations', async () => {
  const { host } = fixture()
  const { version } = host.devices.inventory(owner)
  for (const patch of [
    { owner }, { configFile: '/tmp/config' }, { workspace: {} }, { password: 'example' },
    { port: 0 }, { port: 65536 }, { port: 2.5 }, { hostAlias: '-v' }, { hostAlias: 'user@host' },
    { username: '-o' }, { directory: 'relative' }, { tags: ['a\nb'] }, { purpose: 'a\nb' },
  ]) await expect(host.devices.update(owner, { version, action: 'save', device: { ...device, ...patch } })).rejects.toThrow()
  expect(host.devices.inventory(owner).version).toBe(version)
  const saved = await host.devices.update(owner, { action: 'save', version, device: { ...device, enabled: true } })
  const id = saved.devices[0]!.id
  await expect(host.devices.update('other', { action: 'toggle', version, id, enabled: true })).rejects.toThrow()
  await expect(host.devices.check('other', { version, id }, new AbortController().signal)).rejects.toThrow(/changed/)
  const open = sshConnections(host, owner)[0]!
  host.updateSettings(host.settings.current().revision, { work: { ...host.config.work, network: false } })
  expect(open.signal.aborted).toBe(true)
  expect(host.devices.active(owner)).toEqual([])
  await expect(host.devices.check(owner, { version: saved.version, id }, new AbortController().signal)).rejects.toThrow(/network/)
})

it('preserves SSH alias defaults and passes explicit usernames and ports as distinct arguments', () => {
  const defaults = sshLaunch({ hostAlias: 'qa-lab' }, 'pwd').args
  expect(defaults).not.toContain('-l')
  expect(defaults).not.toContain('-p')
  expect(defaults).toContain('-oStrictHostKeyChecking=yes')
  const args = sshLaunch({ hostAlias: '2001:db8::1', port: 2222, username: 'user' }, 'pwd').args
  expect(args.slice(args.indexOf('-l'), args.indexOf('-l') + 4)).toEqual(['-l', 'user', '-p', '2222'])
  expect(args.slice(-3)).toEqual(['--', '2001:db8::1', 'pwd'])
  expect(defaults).toContain('-oBatchMode=yes')
  const password = sshLaunch({ hostAlias: 'qa-lab' }, 'pwd', true)
  expect(password.args).toEqual(expect.arrayContaining(['-oBatchMode=no', '-oStrictHostKeyChecking=yes',
    '-oPreferredAuthentications=password', '-oNumberOfPasswordPrompts=1', '-oProxyCommand=none', '-oProxyJump=none']))
})

it('keeps passwords out of the database and model, binds logins, rotates and revokes stored credentials', async () => {
  const { host, open } = fixture()
  let count = 0
  const save = vi.spyOn(deviceCredentials, 'save').mockImplementation(async () => ({ kind: 'keychain', nonce: 'test-' + ++count }))
  const read = vi.spyOn(deviceCredentials, 'read').mockResolvedValue(Buffer.from('fake-secret'))
  const remove = vi.spyOn(deviceCredentials, 'remove').mockResolvedValue(undefined)
  const auth = { kind: 'keychain', password: 'test-password-only' }
  const enabled = { ...device, enabled: true }
  const first = await host.devices.update(owner, { action: 'save', version: host.devices.inventory(owner).version, device: enabled, auth })
  const id = first.devices[0]!.id
  const stored = JSON.stringify(host.store.get('direct-ssh-devices', owner))
  expect(stored).not.toContain(auth.password)
  expect(stored).toContain('test-1')
  expect(JSON.stringify([first, sshConnections(host, owner)])).not.toMatch(/test-password-only|test-1/)
  expect(read).not.toHaveBeenCalled()
  await dispose.pop()!()
  const next = open()
  const settings = next.devices
  expect(settings.inventory(owner)).toEqual(first)
  const signal = new AbortController().signal
  const base = { action: 'save', id, version: first.version, auth: { kind: 'keychain' } }
  for (const change of [{ hostAlias: 'different' }, { username: 'different' }, { port: 23 }]) {
    await expect(settings.update(owner, { ...base, device: { ...enabled, ...change } })).rejects.toMatchObject({ code: 'device_credential_required' })
    const { hostAlias, port, username, directory } = { ...device, ...change }
    await expect(settings.check(owner, { id, version: first.version, address: { hostAlias, port, username, directory } }, signal))
      .rejects.toMatchObject({ code: 'device_credential_required' })
  }
  expect(read).not.toHaveBeenCalled()
  const edit = await settings.update(owner, { ...base, device: { ...enabled, purpose: 'changed' } })
  expect(save).toHaveBeenCalledTimes(1)
  const before = settings.bind(settings.active(owner)[0]!)
  expect((await before.password!(signal)).toString()).toEqual('fake-secret')
  expect(read.mock.calls[0]![0]).toBe(save.mock.calls[0]![0])
  const rotated = await settings.update(owner, { ...base, device: enabled, version: edit.version, auth: { ...auth, password: 'different' } })
  expect(before.signal.aborted).toBe(true)
  await expect(before.password!(signal)).rejects.toThrow()
  expect(remove).toHaveBeenCalledWith(save.mock.calls[0]![0], 'test-1')
  await settings.update(owner, { action: 'remove', id, version: rotated.version })
  expect(remove).toHaveBeenCalledWith(save.mock.calls[1]![0], 'test-2')
  expect(settings.inventory(owner).devices).toEqual([])
})

it('removes uncommitted Keychain entries after a racing change and leaves the winning settings intact', async () => {
  const { host } = fixture()
  const { version } = host.devices.inventory(owner)
  const remove = vi.spyOn(deviceCredentials, 'remove').mockResolvedValue(undefined)
  vi.spyOn(deviceCredentials, 'save').mockImplementation(async () => {
    await host.devices.update(owner, { action: 'save', version, device })
    return { kind: 'keychain', nonce: 'uncommitted' }
  })
  await expect(host.devices.update(owner, { action: 'save', version, device, auth: { kind: 'keychain', password: 'fake' } }))
    .rejects.toMatchObject({ code: 'settings_conflict' })
  expect(remove).toHaveBeenCalledWith(expect.any(String), 'uncommitted')
  expect(host.devices.inventory(owner).devices.map(x => x.auth)).toEqual(['key'])
})

it('accepts only structured references and resolves 1Password on demand without exposing provider errors', async () => {
  const { host } = fixture()
  const version = host.devices.inventory(owner).version
  const save = { action: 'save', version, device: { ...device, enabled: true } }
  for (const auth of [
    { kind: 'onepassword', reference: 'op://Vault/Item' }, { kind: 'onepassword', reference: 'op://Vault/Item/password?otp' },
    { kind: 'onepassword', password: 'plaintext' }, { kind: 'keychain', password: 'multiple\nlines' },
    { kind: 'keychain', password: '密'.repeat(257) }, { kind: 'keychain', nonce: 'forged' },
  ]) await expect(host.devices.update(owner, { ...save, auth })).rejects.toThrow()
  const auth = { kind: 'onepassword', reference: 'op://Research Lab/Test server/password' }
  const read = vi.spyOn(deviceCredentials, 'read').mockRejectedValue(new Error('private diagnostics'))
  const view = await host.devices.update(owner, { ...save, auth })
  const id = view.devices[0]!.id
  const app = sshConnections(host, owner)[0]!
  expect(JSON.stringify([view, host.devices.active(owner), app, app.provider.approvalFacts?.()])).not.toContain(auth.reference)
  expect(read).not.toHaveBeenCalled()
  const signal = new AbortController().signal
  expect(await host.devices.check(owner, { id, version: view.version }, signal)).toEqual({ ready: false, reason: 'onepassword' })
  const context = { signal, principal: owner, runId: 'fixture', taskId: 'check', operationId: 'probe' }
  await expect(app.provider.tools[0]!.execute({}, context)).rejects.toThrow('SSH password unavailable')
  if (process.platform !== 'win32') expect(read).toHaveBeenCalledWith(expect.any(String), auth, expect.anything())
  await host.devices.update(owner, { ...save, id, version: view.version, auth: { kind: 'key' } })
  expect(app.signal.aborted).toBe(true)
  expect(JSON.stringify(host.store.get('direct-ssh-devices', owner))).not.toContain(auth.reference)
})

it('rejects a browser session that ends while unlocking credentials and cleans up the new entry', async () => {
  const { host } = fixture()
  const { version } = host.devices.inventory(owner)
  const remove = vi.spyOn(deviceCredentials, 'remove').mockResolvedValue(undefined)
  vi.spyOn(deviceCredentials, 'save').mockResolvedValue({ kind: 'keychain', nonce: 'session-ended' })
  const ended = () => { throw new Error('Session ended') }
  await expect(host.devices.update(owner, { action: 'save', version, device,
    auth: { kind: 'keychain', password: 'test-only' } }, ended)).rejects.toThrow('Session ended')
  expect(remove).toHaveBeenCalledWith(expect.any(String), 'session-ended')
  expect(host.devices.inventory(owner).devices).toEqual([])
  const read = vi.spyOn(deviceCredentials, 'read')
  const address = { hostAlias: 'test', directory: '/tmp' }
  await expect(host.devices.check(owner, { version, address, auth: { kind: 'onepassword', reference: 'op://Vault/Test/password' } },
    new AbortController().signal, ended)).rejects.toThrow('Session ended')
  expect(read).not.toHaveBeenCalled()
})

it.skipIf(process.platform === 'win32')('delivers a single password via a private FIFO and cleans it up', async () => {
  const value = " 密码 ' $ test "
  const source = Buffer.from(value)
  const helper = await prepareAskpass(async () => source, new AbortController().signal)
  const path = helper.env.SSH_ASKPASS
  try {
    expect(JSON.stringify(helper.env)).not.toContain(value)
    expect(readFileSync(path, 'utf8')).not.toContain(value)
    const invoke = (prompt: string) => spawnSync(path, [prompt], { timeout: 8000, encoding: 'utf8' })
    expect(invoke('Confirm host?')).toMatchObject({ status: 1, stdout: '' })
    expect(invoke("user@fixture's password: ")).toMatchObject({ status: 0, stdout: value + '\n' })
  } finally { helper.close() }
  expect(source.every(byte => !byte)).toBe(true)
  expect(() => readFileSync(path)).toThrow()
})

it('binds the settings API to a signed-in local browser and protects changes from stale revisions', async () => {
  const { host } = fixture()
  const server = await serve(host)
  dispose.pop()
  dispose.push(() => server.shutdown())
  const origin = server.url
  const path = origin + '/api/settings/devices'
  expect((await fetch(path)).status).toBe(401)
  const authorization = 'Bearer ' + readFileSync(server.tokenPath, 'utf8').trim()
  expect((await fetch(path, { headers: { authorization } })).status).toBe(403)
  const pair = await fetch(origin + '/pair', { method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ code: new URL(server.operatorUrl).hash.slice(6) }) })
  const cookie = pair.headers.get('set-cookie')!.split(';')[0]!
  expect((await fetch(path, { headers: { cookie, 'x-forwarded-for': '192.0.2.1' } })).status).toBe(403)
  const view = await fetch(path, { headers: { cookie } }).then(r => r.json())
  const post = (from: string) => fetch(path, { method: 'POST', headers: { cookie, origin: from, 'content-type': 'application/json' },
    body: JSON.stringify({ version: view.version, action: 'save', device }) })
  expect((await post('https://example.invalid')).status).toBe(403)
  expect((await post(origin)).status).toBe(200)
  expect((await post(origin)).status).toBe(409)
  expect(host.devices.inventory(owner).devices[0]!.label).toBe(device.label)
})
