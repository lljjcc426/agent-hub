import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatPersonalization, ChatPreferences } from '../../live/contracts';
import { command, request, WorkspaceRequestError } from '../../live/api';

export interface AccountStatus {
  authenticated: boolean;
  user?: { id: string; username: string; displayName: string };
}

export interface DeliverySettings {
  branchPrefix?: string;
  protectedBranches?: string[];
  commitStyle?: 'conventional' | 'plain' | 'chinese';
  workerPublish: boolean;
  authorization: 'per-head' | 'policy';
  autoMerge: boolean;
  method: 'squash' | 'merge' | 'rebase';
  commitName?: string;
  commitEmail?: string;
  requireChecks: boolean;
  requiredReviewers: string[];
  maxChangedLines: number;
}
export interface WorkSettings {
  sandboxDriver: 'codex' | 'seatbelt' | 'bubblewrap' | 'disabled';
  maxAgents: number;
  maxDepth: number;
  backgroundTimeoutMs: number;
  network: boolean;
  autoRecover: boolean;
}
export interface BackendSettings {
  kind: string;
  label?: string;
  model?: string;
  subscription?: { account: string; owner: {source: string; actor: string}; backgroundAuthorized: boolean };
}
export interface DecisionSettings {
  mode: 'off' | 'shadow' | 'advisory';
  provider?: {baseUrl?:string; model?:string; apiKeyEnv?:string; id?:string; kind:string};
  instructions: string;
  parameters?: Record<string, unknown>;
  effort?: string;
}
export interface ConnectionSettings {
  label?: string;
  enabled: boolean;
  transport: { kind: 'stdio'; command: string } | { kind: 'http'; url: string } | { kind: 'cli-mcp' | 'plugin' };
  allowedTools: string[];
  availableTools?: string[];
  readOnlyTools?: string[];
  assistantReadTools?: string[];
}
export interface LiveConfiguration {
  turnTimeoutMs: number;
  directTurnTimeoutMs?: number;
  delivery: DeliverySettings;
  work: WorkSettings;
  decision: DecisionSettings;
  prompts: { shared: string };
  backends: Record<string, BackendSettings>;
  model?: string;
  models: {router?:string; subagent?:string};
  execution: { backend: string; router?: {backend?:string; model?:string}; roles: {router?:string; subagent?:string}; direct?: { assistantMaxDepth?: number; assistantIdleTimeoutMs?: number; browser?: { enabled?: boolean }; toolConnections?: string[] } };
  browser: { enabled: boolean };
  toolConnections: Record<string, ConnectionSettings>;
  sources: Array<{id: string; label?: string; allowedActors: string[]; listenScopes?: string[]; replyModel?: {backend: string; model?: string}; resourceAccess?: {history?: boolean; files?: boolean}}>;
}

export interface ConfigurationRevision {
  revision: number;
  config: LiveConfiguration;
}

export interface ModelConnectionCheck {
  ok: boolean;
  remoteVerified: boolean;
  checks: Array<{ status: string; code: string; detail?: string }>;
}

export interface ConfigurationView {
  current: ConfigurationRevision;
  editableKeys: string[];
  backendCatalog: Array<{ id: string; kind: string; model?: string; managedEligible: boolean }>;
  connectionChecks: Record<string, ModelConnectionCheck>;
  subscriptionOwners: { defaultOwner?: { source: string; actor: string }; choices: Array<{source: string; actor: string; label: string}> };
  toolConnections: Array<{
    id: string;
    label: string;
    enabled: boolean;
    transport: string;
    allowedTools: string[];
  }>;
}

export interface ChatSpaceSettings {
  personalization: ChatPersonalization;
  cleanup?: { status: string; error?: string };
  progressMode: 'completion' | 'autonomous';
}

interface MemoryLearning {
  enabled: boolean;
  editable: boolean;
  available: boolean;
  revision: number;
}

export interface MemoryView {
  initialLearning: MemoryLearning;
  contexts: Array<{
    id: string;
    label: string;
    conversationId?: string;
    enabled: boolean;
    policy: { enabled: boolean; writeMode: string };
    revision: number;
    items: Array<{ id: string; revision: number; state: string; subject: string; content: string; origin?: string; kind?: string }>;
  }>;
}

const errorMessage = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请稍后重试。';

export function useSettingsResource<T>(path: string) {
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{ path: string; version: number; value?: T; error?: string }>();
  const reload = useCallback(() => setVersion(old => old + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    request<T>(path, { signal: controller.signal, cache: 'no-store' })
      .then(value => { if (!controller.signal.aborted) setResult({ path, version, value }); })
      .catch(error => {
        if (!controller.signal.aborted) setResult({ path, version, error: errorMessage(error) });
      });
    return () => controller.abort();
  }, [path, version]);
  const current = result?.path === path ? result : undefined;
  return { value: current?.value, error: current?.error, refreshing: current?.version !== version, reload };
}

export function useSettingsAction() {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (operation: () => Promise<void>, onConflict?: () => void) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await operation();
    } catch (cause) {
      const conflict = cause instanceof WorkspaceRequestError &&
        (cause.status === 409 || cause.code === 'settings_conflict' || /revision conflict/i.test(cause.message));
      setError(conflict && onConflict ? '设置已在别处更新，已重新读取，请确认后再试。' : errorMessage(cause));
      if (conflict) onConflict?.();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return { busy, error, run };
}

export function useConfiguration() {
  return useSettingsResource<ConfigurationView>('/configuration');
}

export function saveConfiguration(revision: number, patch: Partial<LiveConfiguration>) {
  return command<ConfigurationRevision>('/settings', { revision, patch });
}

export function savePersonalization(revision: number, preferences: ChatPreferences) {
  return command<ChatPersonalization>('/api/chat/personalization', { action: 'save', revision, preferences });
}

export type ConfigurationResource = ReturnType<typeof useConfiguration>;
