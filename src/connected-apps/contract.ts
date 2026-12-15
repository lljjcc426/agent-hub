import type { ConnectorConnection, Json, JsonObject, ToolContext } from '#roppo-harness'

export interface AppConnection extends ConnectorConnection {
  approvalFacts?(): Record<string, string>
  /** Durable conversations can retain only a re-runnable query for these interactive reads. */
  liveViews?: Readonly<Record<string, 'slack-search'>>
  /** Opaque, host-only proof for the visible projection. Never sent to the model. */
  accessResource?(tool: string, args: JsonObject, result?: Json, context?: Pick<ToolContext,'taskId'>): string | undefined
  verifyResource?(tool: string, key: string, signal: AbortSignal): Promise<void>
}
export const appKinds = [
  'github',
  'linear',
  'slack',
  'gmail',
  'outlook',
  'notion',
  'feishu',
  'dingtalk',
  'wecom',
  'wechat',
  'qq',
] as const
export type AppKind = (typeof appKinds)[number]
export const isCommunication = (kind: AppKind): kind is 'slack' | 'gmail' | 'outlook' =>
  kind === 'slack' || kind === 'gmail' || kind === 'outlook'
export const isDevelopment = (kind: AppKind): kind is 'github' | 'linear' | 'notion' =>
  kind === 'github' || kind === 'linear' || kind === 'notion'
