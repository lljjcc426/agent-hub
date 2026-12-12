/** Public device fields shared by both settings surfaces. SSH credentials stay on the host. */
export interface DeviceInput {
  label: string
  purpose: string
  tags: string[]
  hostAlias: string
  username?: string
  port?: number
  directory: string
  enabled: boolean
  checkOnly: boolean
}
export type DeviceAuth = 'key' | 'keychain' | 'onepassword'
export interface Device extends DeviceInput {
  id: string
  managed: boolean
  auth: DeviceAuth
  workspace?: { write: boolean; shell: boolean }
}
export interface DeviceView {
  version: string
  network: boolean
  keychain: boolean
  onePassword: boolean
  cleanupFailed?: boolean
  devices: Device[]
}
export type DeviceCheck = { ready: true } | {
  ready: false
  reason: 'host-key' | 'auth' | 'directory' | 'resolve' | 'connect' | 'keychain' | 'onepassword'
}
