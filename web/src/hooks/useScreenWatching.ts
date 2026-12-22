import { useEffect, useState, useSyncExternalStore } from 'react';
import { effectiveMode, type WatchMode } from '../utils/screenAudience';
import { useBackgroundWindow } from './usePlaybackBudget';

const defaults = {
  autoWatch: true, pauseVideo: true, keepSound: true, resume: true, pausePreview: true, standby: true,
  background: 'covered' as 'covered' | 'blur' | 'minimized',
};
export {defaults as screenPreferenceDefaults};
type Preferences = typeof defaults;
const key = 'syncstage_screen_preferences_v1';
let current = { ...defaults };
try {
  const stored = JSON.parse(localStorage.getItem(key) || '{}');
  for (const field of Object.keys(defaults) as (keyof Preferences)[]) {
    if (field === 'background') {
      if (['covered','blur','minimized'].includes(stored[field])) current[field] = stored[field];
    } else if (typeof stored[field] === 'boolean') current[field] = stored[field];
  }
} catch { /* storage is optional */ }
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function setScreenPreferences(changes: Partial<Preferences>) {
  current = { ...current, ...changes };
  try { localStorage.setItem(key, JSON.stringify(current)); } catch { /* session only */ }
  listeners.forEach(fn => fn());
}
export const useScreenPreferences = () => useSyncExternalStore(subscribe, () => current);

function useObscured(active: boolean, policy: Preferences['background']) {
  const hidden = useBackgroundWindow();
  const [covered, setCovered] = useState(false);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    let disposed = false;
    let version = 0;
    const poll = async () => {
      const epoch = ++version;
      if (!active || policy === 'minimized' || document.hasFocus()) {
        setCovered(false);
        return;
      }
      const next = policy === 'blur' || await window.syncstageDesktop?.getWindowCovered?.().catch(() => false);
      if (!disposed && epoch === version) setCovered(!!next);
    };
    void poll();
    if (!active || policy === 'minimized') return;
    window.addEventListener('focus', poll);
    window.addEventListener('blur', poll);
    const timer = window.setInterval(poll, 450);
    return () => {
      disposed = true;
      clearInterval(timer);
      window.removeEventListener('focus', poll);
      window.removeEventListener('blur', poll);
    };
  }, [active, policy]);
  const background = active && (hidden || covered);
  useEffect(() => {
    if (!background) { setPaused(false); return; }
    const timer = window.setTimeout(() => setPaused(true), 1500);
    return () => clearTimeout(timer);
  }, [background]);
  return background && paused;
}

export function useScreenWatching(owner: string | null | undefined, sharing: boolean, canRelay: boolean) {
  const prefs = useScreenPreferences();
  const hidden = useObscured(!!owner || sharing, prefs.background);
  const [manual, choose] = useState<WatchMode | null>(null);
  const intent = manual ?? (prefs.autoWatch ? 'video' : 'off');
  const [volunteer, setVolunteer] = useState(true);
  const active = !!owner && !sharing;
  const mode = active ? effectiveMode(intent, hidden && prefs.pauseVideo, prefs.keepSound) : 'video';
  useEffect(() => {
    if (!owner || sharing) choose(null);
    else if (!prefs.resume && mode !== intent) choose(mode);
  }, [owner, sharing, mode, intent, prefs.resume]);
  return {
    active, mode, choose, canRelay, volunteer, setVolunteer, background: hidden, standby: prefs.standby,
    previewPaused: sharing && hidden && prefs.pausePreview,
  };
}
