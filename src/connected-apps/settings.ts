import { randomUUID } from 'node:crypto'
import { ToolNotExecutedError } from '#roppo-harness'
import type { Runtime } from '../runtime.ts'
import { OnboardingError } from '../onboarding.ts'
import { appKinds, isCommunication, isDevelopment, type AppConnection, type AppKind } from './contract.ts'
import { githubRepository } from '../github-read.ts'
import { officeResource } from './development-office.ts'
import { chinaBindingId, chinaConnection, chinaResources, chinaSources, chinaResourceKey } from './china.ts'
import { developmentBindingId, developmentConnection } from './development.ts'
import { communicationConnection } from './communications.ts'

export interface AppBinding {
  id: string
  kind: AppKind
  resource: string
  credential: string
  generation: string
}
interface Settings {
  version: number
  bindings: AppBinding[]
}

export class ConnectedApps {
  private readonly controllers = new Map<string, AbortController>()
  constructor(private readonly host: Runtime) {}
  settings(principal: string): Settings {
    return this.host.store.get<Settings>('direct-app-settings', principal) ?? { version: 0, bindings: [] }
  }
  private credential(kind: AppKind, owner: string, resource: string) {
    if (isDevelopment(kind)) return developmentBindingId(this.host, kind, owner)
    if (isCommunication(kind)) return this.host.communicationAccounts.bind(kind, owner)?.revision
    return chinaBindingId(this.host, kind, resource)
  }
  private provider(kind: AppKind, owner: string, resource: string): AppConnection | undefined {
    if (isDevelopment(kind)) return developmentConnection(this.host, kind, owner, resource)
    if (isCommunication(kind)) return communicationConnection(this.host.communicationAccounts, kind, owner)
    return chinaConnection(this.host, kind, owner, resource)
  }
  inventory(owner: string) {
    const settings = this.settings(owner)
    const github = this.host.github.snapshot()
    return {
      version: settings.version,
      network: this.host.config.work.network,
      apps: appKinds.map((kind) => {
        const bots = isDevelopment(kind) || isCommunication(kind) ? [] : chinaSources(this.host, kind)
        const resources =
          isDevelopment(kind) || isCommunication(kind) ? [] : chinaResources(this.host, kind, bots)
        const connection = isCommunication(kind)
          ? this.host.communicationAccounts.status(kind, owner)
          : kind === 'github'
            ? { status: github.status, account: github.account }
            : isDevelopment(kind)
              ? this.host.officeMcp.status(kind)
              : { status: bots.length ? 'connected' : 'disconnected' }
        const sources = bots.filter((s) => s.documents).map(({ id, label }) => ({ id, label }))
        return {
          kind,
          connection,
          resources,
          sources,
          bindings: settings.bindings
            .filter((row) => row.kind === kind)
            .map((row) => ({
              id: row.id,
              resource: row.resource,
              current: this.credential(kind, owner, row.resource) === row.credential,
            })),
        }
      }),
    }
  }
  save(owner: string, kind: AppKind, resource: string, version: number) {
    if (isCommunication(kind) && resource)
      throw new OnboardingError('app_resource_invalid', 'This app uses the connected account.', 400)
    if (kind === 'github') resource = githubRepository(resource) ?? resource
    else if (kind === 'notion' || kind === 'linear') resource = officeResource(kind, resource) ?? resource
    else if (!isCommunication(kind)) resource = chinaResourceKey(kind, resource)
    const credential = this.credential(kind, owner, resource)
    if (!credential)
      throw new OnboardingError('app_login_required', 'Connect this account or source first.', 409)
    const provider = this.provider(kind, owner, resource)
    if (!provider?.tools.length)
      throw new OnboardingError('app_resource_invalid', 'Choose a supported resource.', 400)
    const settings = this.settings(owner)
    this.checkVersion(settings, version)
    const old = settings.bindings.find((row) => row.kind === kind && row.resource === resource)
    if (old?.credential === credential) return
    const id =
      old?.id ??
      'app:' +
        kind +
        (settings.bindings.some((row) => row.id === 'app:' + kind) ? ':' + randomUUID().slice(0, 12) : '')
    const row: AppBinding = { id, kind, resource, credential, generation: randomUUID() }
    this.host.store.put('direct-app-settings', owner, {
      version: version + 1,
      bindings: [...settings.bindings.filter((b) => b.id !== id), row],
    })
    if (old) this.invalidate(old)
  }
  /** Called in the same transaction that replaces the verified GitHub credential. */
  setGithubAccount(owner: string, revision?: string) {
    const settings = this.settings(owner)
    const previous = settings.bindings.filter(row => row.kind === 'github')
    if (!revision && !previous.length) return
    const bindings = settings.bindings.filter(row => row.kind !== 'github')
    if (revision) bindings.push({ id: 'app:github', kind: 'github', resource: '', credential: revision, generation: revision })
    this.host.store.put('direct-app-settings', owner, {version: settings.version + 1, bindings})
    for (const row of previous) this.invalidate(row)
  }
  remove(owner: string, id: string, version: number) {
    const settings = this.settings(owner)
    this.checkVersion(settings, version)
    const old = settings.bindings.find((row) => row.id === id)
    if (!old) return
    this.host.store.put('direct-app-settings', owner, {
      version: version + 1,
      bindings: settings.bindings.filter((row) => row.id !== id),
    })
    this.invalidate(old)
  }
  private checkVersion(settings: Settings, version: number) {
    if (settings.version !== version)
      throw new OnboardingError('conflict', 'App access changed. Refresh and try again.', 409)
  }
  private invalidate(row: AppBinding) {
    this.controllers.get(row.generation)?.abort(new ToolNotExecutedError('Connected app access ended'))
    this.controllers.delete(row.generation)
  }
  checkpoint(owner: string) {
    const { bindings } = this.settings(owner)
    return bindings.length
      ? bindings.map((b) => [b.generation, this.credential(b.kind, owner, b.resource)])
      : undefined
  }
  open(owner: string, row: AppBinding) {
    const stored = this.settings(owner).bindings.find(
      (b) => b.id === row.id && b.generation === row.generation,
    )
    return stored && this.acquire(owner, stored)
  }
  *openAll(owner: string) {
    for (const row of this.settings(owner).bindings) {
      const opened = this.acquire(owner, row)
      if (opened) yield { grant: row, ...opened }
    }
  }
  private acquire(owner: string, row: AppBinding) {
    if (!this.host.config.work.network || this.credential(row.kind, owner, row.resource) !== row.credential)
      return
    const provider = this.provider(row.kind, owner, row.resource)
    if (!provider) return
    let controller = this.controllers.get(row.generation)
    if (!controller) {
      controller = new AbortController()
      this.controllers.set(row.generation, controller)
    }
    const signal = controller.signal
    const isCurrent = () =>
      !signal.aborted && this.host.config.work.network && (provider.isCurrent?.() ?? true)
    return { provider, signal, isCurrent }
  }
  close() {
    for (const controller of this.controllers.values()) controller.abort()
    this.controllers.clear()
  }
}
