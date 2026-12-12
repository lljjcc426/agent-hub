export const workerDiffStorageKey = 'roppo.chat.worker-file-diffs';

export function read(key: string, fallback = '') {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}

export function write(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Storage may be unavailable. */ }
}

export function clearChatDrafts() {
  const prefixes = ['roppo.chat.draft.', 'roppo.chat.pending.', 'roppo.resources.', 'roppo.chat.panel.', 'roppo.chat.team-panel.'];
  for (const key of Object.keys(localStorage)) {
    if (key === 'roppo.chat.context-usage' || prefixes.some(prefix => key.startsWith(prefix))) localStorage.removeItem(key);
  }
  for (const key of Object.keys(sessionStorage)) {
    if (key.startsWith('roppo.website.')) sessionStorage.removeItem(key);
  }
}
