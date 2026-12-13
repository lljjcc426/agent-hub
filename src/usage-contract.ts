/** Browser-safe numeric accounting. No provider payloads, prompts or native history. */
export function contextWindowSize(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}
/** Provenance for display-only readings. These must never become execution limits. */
export type ContextWindowSource = 'catalog' | 'input-limit' | 'muse-code'
export type ContextCompaction='running'|'completed'|'unchanged'|'failed'
export type UsageField='inputTokens'|'cachedInputTokens'|'cacheWriteInputTokens'|'outputTokens'|'reasoningOutputTokens'|'totalTokens'
export type TokenCounts=Record<UsageField,number|null>
export interface TimelineUsage {
  windows: Array<{
    role: 'direct' | 'subagent'
    agentId: string | null
    inputTokens: number | null
    cachedInputTokens: number | null
    capacity: number | null
    reportedAt: number | null
  }>
  totalTokens: number | null
  uncachedInputTokens: number | null
  cachePercent: number | null
  partial: boolean
}
export type UsagePurpose='direct'|'router'|'worker'|'subagent'|'verification'|'replanning'|'plan_review'|'memory'|'auxiliary'|'watchdog'
export interface UsageGroup {purpose:UsagePurpose;calls:number;reportedCalls:number;unknownCalls:number;partialCalls:number;steps:number;tokens:TokenCounts}
export interface UsageSummary {since:number|null;calls:number;reportedCalls:number;unknownCalls:number;partialCalls:number;steps:number;tokens:TokenCounts;fieldReported:Record<UsageField,number>;groups:UsageGroup[];legacyUntrackedCalls:number;watchdogUnavailable?:boolean}

export type UsagePeriod = 7 | 30
export interface UsageVolume {
  calls: number
  incompleteCalls: number
  tokens: {total: number; input: number; output: number; unsplit: number} | null
}
export interface ModelUsageVolume extends UsageVolume {model: string | null}
export interface UsageDay extends UsageVolume {date: string; models: ModelUsageVolume[]}
export interface UsageDetail {
  model: string | null
  backend: string | null
  purpose: UsagePurpose
  calls: number
  total: number | null
  cached: number
  input: number
  output: number
  unsplit: number
}
export interface UsageOverview {
  activity: { date: string; calls: number; tokens: number | null }[]
  longestTurnMs: number | null
  breakdown: Record<string, UsageDetail[]>
}
export interface UsageStatistics {
  overview?: UsageOverview
  total: UsageVolume
  days: UsageDay[]
  models: ModelUsageVolume[]
  watchdogUnavailable?: boolean
}
