import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { checkSshAccess, sshTargetAddress, SshCredentialError } from '#roppo-harness'
import { deviceProfile, type Config } from './config.ts'
import type { DeviceAuth, DeviceView, DeviceCheck } from './device-contract.ts'
import { binding, deviceCredentials, deviceAuth, login, type Credential } from './device-credentials.ts'
import type { Runtime } from './runtime.ts'
import { SettingsError } from './settings.ts'
import { stableDigest } from './sources.ts'

const kind = 'direct-ssh-devices'
const id = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/)
const version = z.string().min(1).max(128)
const endpoint = sshTargetAddress.omit({ configFile: true })
const profile = deviceProfile.extend({ enabled: z.boolean(), checkOnly: z.boolean() })
const edit = profile.extend(endpoint.shape)
const change = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('save'), version, id: id.optional(), device: edit, auth: deviceAuth.optional() }),
  z.strictObject({ action: z.literal('toggle'), version, id, enabled: z.boolean() }),
  z.strictObject({ action: z.literal('remove'), version, id }),
])
const probe = z.strictObject({ version, id: id.optional(), address: endpoint.optional(), auth: deviceAuth.optional() })
type SshTarget = NonNullable<Config['sshTargets']>[string]
type Saved = { id: string; generation: string } & (
  | { source: 'personal'; device: z.infer<typeof edit>; credential?: Credential }
  | { source: 'host'; baseline: string; device: z.infer<typeof profile> }
)
type Target = SshTarget & z.infer<typeof profile> & { id: string; managed: boolean; generation: string; auth: DeviceAuth }

export function sshAddress({ hostAlias, username, port, directory, configFile }: SshTarget) {
  return { hostAlias, username, port, directory, configFile }
}
export function deviceFacts({ hostAlias, username, port, directory, label }: SshTarget) {
  return { host: hostAlias, directory, ...(username && { username }), ...(port && { port: String(port) }), ...(label && { device: label }) }
}
function publicAddress({ hostAlias, username, port, directory }: z.infer<typeof endpoint>) {
  return { hostAlias, username, port, directory }
}
function deviceDetails({ label, purpose, tags, enabled, checkOnly }: z.infer<typeof profile>) {
  return { label, purpose, tags: [...new Set(tags)], enabled, checkOnly }
}
function publicDevice(target: Target) {
  const { id, managed, workspace, auth } = target
  return { id, managed, auth, ...publicAddress(target), ...deviceDetails(target),
    workspace: workspace && { write: !!workspace.write, shell: !!workspace.shell } }
}
const conflict = () => new SettingsError('settings_conflict', 'Device settings changed. Reload and try again.', 409)

function savedCredential(rows: Saved[], target?: Target) {
  if (!target || target.managed) return
  const row = rows.find(row => row.id === target.id && row.generation === target.generation)
  if (row?.source === 'personal') return row.credential
}

// Both testing and saving must enforce the same rule. A blank password only means
// "keep the saved credential" for this exact account, host/alias, username and port.
function selectCredential(target: Target | undefined, old: Credential | undefined, address: z.infer<typeof endpoint>,
  auth?: z.infer<typeof deviceAuth>): Credential | { password: string } | undefined {
  if (auth?.kind === 'key' || (!auth && !old)) return
  if (target?.managed) throw conflict()
  if (auth?.kind === 'keychain' && auth.password) return { password: auth.password }
  if (auth?.kind === 'onepassword' && auth.reference) return { kind: 'onepassword', reference: auth.reference }
  if (target && old && (!auth || old.kind === auth.kind) && stableDigest(login(address)) === stableDigest(login(target))) return old
  throw new SettingsError('device_credential_required', 'Enter a credential for this SSH login.')
}

/** Personal devices and host-provided SSH grants share the same execution path. Never copy a
 * host config file, workspace grant or credential into an editable personal device. */
export class DeviceSettings {
  private readonly controllers = new Map<string, AbortController>()
  constructor(private readonly host: Runtime) {}

  private snapshot(owner: string) {
    const rows = this.host.store.get<Saved[]>(kind, owner) ?? []
    const targets = new Map<string, Target>()
    const startup = this.host.config.sshTargets ?? {}
    for (const [id, target] of Object.entries(startup)) {
      if (target.owner !== owner) continue
      const baseline = stableDigest(target)
      const row = rows.find(item => item.source === 'host' && item.id === id)
      // A replaced startup address cannot inherit the previous machine's tags or access.
      const current = row?.source === 'host' && row.baseline === baseline ? row : undefined
      targets.set(id, {
        ...target, id, managed: true, auth: 'key', label: target.label ?? 'SSH ' + target.hostAlias,
        purpose: target.purpose ?? '', tags: target.tags ?? [], enabled: !row, checkOnly: false,
        ...current?.device, generation: current?.generation ?? stableDigest([id, baseline]),
      })
    }
    for (const row of rows) {
      if (row.source !== 'personal' || Object.hasOwn(startup, row.id)) continue
      targets.set(row.id, { ...row.device, id: row.id, managed: false, owner, generation: row.generation,
        auth: row.credential?.kind ?? 'key' })
    }
    return { rows, targets, version: stableDigest([...targets.values()]) }
  }

  inventory(owner: string): DeviceView {
    const { targets, version } = this.snapshot(owner)
    return { version, network: this.host.config.work.network, ...deviceCredentials.availability(), devices: [...targets.values()].map(publicDevice) }
  }

  active(owner: string) {
    if (!this.host.config.work.network) return []
    return [...this.snapshot(owner).targets.values()].filter(target => target.enabled)
  }

  signal(target: Target) {
    let controller = this.controllers.get(target.generation)
    if (!controller) {
      controller = new AbortController()
      this.controllers.set(target.generation, controller)
    }
    return controller.signal
  }
  // Personal edits synchronously abort the previous generation. Keep checking the
  // deployment separately without rebuilding the entire inventory for every tool.
  bind(target: Target) {
    const signal = this.signal(target)
    const startup = () => this.host.config.sshTargets?.[target.id]
    const baseline = target.managed ? stableDigest(startup()) : undefined
    return {
      signal,
      password: target.auth === 'key' ? undefined : async (stop: AbortSignal) => {
        const credential = savedCredential(this.snapshot(target.owner).rows, target)
        if (!credential || signal.aborted || stop.aborted || !target.enabled) throw conflict()
        return deviceCredentials.read(binding(target.owner, target.id, target), credential, AbortSignal.any([stop, signal]))
      },
      isCurrent: () => !signal.aborted && this.host.config.work.network &&
        (baseline ? !!startup() && stableDigest(startup()) === baseline : !startup()),
    }
  }
  close() {
    for (const controller of this.controllers.values()) controller.abort()
    this.controllers.clear()
  }

  async update(owner: string, value: unknown, assertSession = () => {}, signal?: AbortSignal): Promise<DeviceView> {
    const input = change.parse(value)
    const { targets, version, rows } = this.snapshot(owner)
    const previous = input.id ? targets.get(input.id) : undefined
    if (input.version !== version || (input.id && !previous)) throw conflict()
    const key = input.id ?? 'd-' + randomUUID().slice(0, 16)
    const index = rows.findIndex(row => row.id === key)
    const next = rows.filter(row => row.id !== key)
    const old = savedCredential(rows, previous)
    let credential: Credential | undefined
    let added: { binding: string; nonce: string } | undefined
    const insert = (row: Saved) => next.splice(index < 0 ? next.length : index, 0, row)
    if (input.action === 'remove') {
      if (previous?.managed) throw new SettingsError('restart_required', 'Remove host-managed devices in the startup configuration.')
    } else {
      const device = input.action === 'save' ? input.device : { ...previous!, enabled: input.enabled }
      const details = deviceDetails(device)
      const sameAddress = previous && stableDigest(publicAddress(previous)) === stableDigest(publicAddress(device))
      const selected = selectCredential(previous, old, device, input.action === 'save' ? input.auth : undefined)
      if (previous && sameAddress && selected === old && stableDigest(deviceDetails(previous)) === stableDigest(details)) return this.inventory(owner)
      const generation = randomUUID()
      if (previous?.managed) {
        if (!sameAddress) throw conflict()
        insert({ id: key, source: 'host', generation, baseline: stableDigest(this.host.config.sshTargets![key]), device: details })
      } else {
        if (Object.hasOwn(this.host.config.sshTargets ?? {}, key)) throw conflict()
        if (selected && 'password' in selected) {
          const account = binding(owner, key, device)
          credential = await deviceCredentials.save(account, selected.password, signal)
          added = { binding: account, nonce: credential.nonce }
        } else credential = selected
        insert({ id: key, source: 'personal', generation, device: { ...publicAddress(device), ...details }, credential })
      }
    }
    try {
      // Touch ID / Keychain access can yield to another settings write or logout.
      signal?.throwIfAborted()
      assertSession()
      if (added && this.snapshot(owner).version !== version) throw conflict()
      this.host.store.put(kind, owner, next)
    } catch (error) {
      if (added) await deviceCredentials.remove(added.binding, added.nonce).catch(() => {})
      throw error
    }
    if (previous) {
      this.controllers.get(previous.generation)?.abort()
      this.controllers.delete(previous.generation)
    }
    const view = this.inventory(owner)
    if (previous && old?.kind === 'keychain' && old !== credential) {
      try { await deviceCredentials.remove(binding(owner, key, previous), old.nonce) }
      catch { view.cleanupFailed = true }
    }
    return view
  }

  async check(owner: string, value: unknown, signal: AbortSignal, assertSession = () => {}): Promise<DeviceCheck> {
    const input = probe.parse(value)
    const { targets, version, rows } = this.snapshot(owner)
    const existing = input.id ? targets.get(input.id) : undefined
    if (version !== input.version || (input.id && !existing)) throw conflict()
    if (!this.host.config.work.network) throw new SettingsError('restart_required', 'Task network access is disabled.')
    if (existing && existing.managed && input.address &&
      stableDigest(publicAddress(existing)) !== stableDigest(input.address)) throw conflict()
    const address = existing && (existing.managed || !input.address)
      ? sshAddress(existing) : endpoint.parse(input.address)
    // OpenSSH rechecks this after the credential provider returns. Do not start an
    // operation on behalf of a signed-out browser even if the device is unchanged.
    const current = () => {
      try { assertSession() } catch { return false }
      return this.host.config.work.network && this.snapshot(owner).version === version
    }
    const selected = selectCredential(existing, savedCredential(rows, existing), address, input.auth)
    const password = selected && ((stop: AbortSignal) => 'password' in selected
      ? Promise.resolve(Buffer.from(selected.password))
      : deviceCredentials.read(binding(owner, existing?.id ?? '', address), selected, stop))
    try {
      const result = await checkSshAccess(address, signal, current, password)
      if (!current()) throw conflict()
      if (result.ready) return { ready: true as const }
      // Do not forward remote banners, local file paths or raw ssh diagnostics to the UI.
      const reason = result.exitCode !== 255 ? 'directory'
        : /host key verification|identification has changed|host key is known/i.test(result.stderr) ? 'host-key'
        : /permission denied|authentication failed/i.test(result.stderr) ? 'auth'
        : /could not resolve hostname/i.test(result.stderr) ? 'resolve' : 'connect'
      return { ready: false as const, reason }
    } catch (error) {
      assertSession()
      if (!current()) throw conflict()
      if (signal.aborted) throw error
      if (error instanceof SshCredentialError) return { ready: false, reason: selected && 'kind' in selected ? selected.kind : 'keychain' }
      return { ready: false as const, reason: 'connect' }
    }
  }
}
