export class WorkspaceRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { credentials: 'same-origin', ...init });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) location.assign('/account');
    throw new WorkspaceRequestError(response.status, data.code ?? 'request_failed',
      typeof data.error === 'string' ? data.error : '操作未完成，请稍后重试。');
  }
  return await response.json() as T;
}

export function command<T>(path: string, data: unknown, method = 'POST'): Promise<T> {
  return request<T>(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
}

export const chat = '/api/chat';
export const threadPath = (id: string, route = '') => chat + '/conversations/' + encodeURIComponent(id) + route;

// Idle tabs must not occupy the HTTP/1.1 connections needed by snapshots and settings.
// These streams carry invalidations only. Each subscriber refreshes its snapshot on open.
export function visibleEvents(path: string, subscribe: (stream: EventSource) => void) {
  let stream: EventSource | undefined;
  const close = () => {
    stream?.close();
    stream = undefined;
  };
  const sync = () => {
    if (document.visibilityState !== 'visible') return close();
    if (stream) return;
    stream = new EventSource(path);
    subscribe(stream);
  };
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pagehide', close);
  window.addEventListener('pageshow', sync);
  sync();
  return () => {
    document.removeEventListener('visibilitychange', sync);
    window.removeEventListener('pagehide', close);
    window.removeEventListener('pageshow', sync);
    close();
  };
}

export const preferences = {
  read<T>(name: string, fallback: T): T {
    try { return JSON.parse(localStorage.getItem('roppo-workspace:' + name) ?? 'null') ?? fallback; }
    catch { return fallback; }
  },
  write(name: string, value: unknown) {
    try { localStorage.setItem('roppo-workspace:' + name, JSON.stringify(value)); }
    catch { /* Preferences are optional when storage is restricted. */ }
  },
};
