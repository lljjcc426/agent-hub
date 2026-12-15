import { useEffect, useRef, useSyncExternalStore } from 'react';
import { preferences } from './api';
import type { Snapshot } from './contracts';
import { working } from './projection';

const defaults = { language: 'zh' as 'zh' | 'en', detailed: false, completion: false, approval: false, sound: false, quiet: false };
const read = () => {
  const incoming = preferences.read('interface', defaults);
  const value = { ...defaults };
  for (const key of ['approval', 'completion', 'detailed', 'sound', 'quiet'] as const) value[key] = incoming[key] === true;
  if (incoming.language === 'en') value.language = 'en';
  return value;
};
let current = read();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());
const sync = (event: StorageEvent) => {
  if (!event.key || event.key === 'roppo-workspace:interface') { current = read(); notify(); }
};
const subscribe = (fn: () => void) => {
  if (!listeners.size) window.addEventListener('storage', sync);
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
    if (!listeners.size) window.removeEventListener('storage', sync);
  };
};
export const useInterfacePreferences = () => useSyncExternalStore(subscribe, () => current);
export function setInterfacePreferences(changes: Partial<typeof defaults>) {
  current = { ...current, ...changes };
  preferences.write('interface', current);
  notify();
}

let audio: AudioContext | undefined;
function primeAudio() {
  audio ??= new AudioContext();
  return audio.resume();
}
function chime() {
  if (!audio || audio.state !== 'running') return;
  const tone = audio.createOscillator();
  const gain = audio.createGain();
  const start = audio.currentTime;
  tone.frequency.value = 660;
  gain.gain.setValueAtTime(0.035, start);
  gain.gain.exponentialRampToValueAtTime(0.001, start + 0.18);
  tone.connect(gain).connect(audio.destination);
  tone.start();
  tone.stop(start + 0.2);
}
export async function changeReminder(key: 'approval' | 'completion' | 'sound' | 'quiet', enabled: boolean) {
  if (enabled && (key === 'completion' || key === 'approval')) {
    if (!('Notification' in window) || await Notification.requestPermission() !== 'granted')
      throw Error('未获得桌面通知权限，请检查浏览器的网站权限。');
  }
  if (enabled && key === 'sound') { await primeAudio(); chime(); }
  setInterfacePreferences({ [key]: enabled });
}

export function useWorkspaceReminders(view?: Snapshot | null) {
  const settings = useInterfacePreferences();
  const previous = useRef<Snapshot | null>(null);
  useEffect(() => {
    document.documentElement.lang = settings.language === 'zh' ? 'zh-CN' : 'en';
  }, [settings.language]);
  useEffect(() => {
    if (!settings.sound) return;
    const unlock = () => { void primeAudio().catch(() => {}); };
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, [settings.sound]);
  useEffect(() => {
    const last = previous.current;
    previous.current = view ?? null;
    if (!view || !last || view.conversation.id !== last.conversation.id) return;
    const hour = new Date().getHours();
    if (settings.quiet && (hour >= 22 || hour < 8)) return;
    const pending = (snapshot: Snapshot) => [...snapshot.approvals.filter(a => (a.state ?? a.status) === 'pending'),
      ...(snapshot.systemPermissions ?? [])];
    const approval = pending(view).find(a => !pending(last).some(old => old.id === a.id));
    const done = view.run && view.run.id === last.run?.id && working(last.run.state) && view.run.state === 'completed';
    if (!approval && !done) return;
    if (settings.sound) chime();
    if (!(approval ? settings.approval : settings.completion) || !('Notification' in window) || Notification.permission !== 'granted') return;
    const title = settings.language === 'zh' ? (approval ? '等待审批' : '任务完成') : (approval ? 'Approval needed' : 'Task completed');
    try {
      const alert = new Notification('Roppo · ' + title, { silent: true, tag: approval?.id ?? view.run?.id });
      alert.onclick = () => { window.focus(); alert.close(); };
    } catch { /* The browser may require a service worker for notifications. */ }
  }, [view, settings]);
}
