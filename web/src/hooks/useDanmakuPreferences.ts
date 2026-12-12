import { useSyncExternalStore } from 'react';
import { defaults, parsePreferences, type DanmakuPreferences } from '../utils/danmakuPreferences';

const storageKey = 'syncstage_danmaku_display_v1';
let preferences = defaults;
try { preferences = parsePreferences(localStorage.getItem(storageKey)); } catch { /* session only */ }

const subscribers = new Set<() => void>();
function subscribe(listener: () => void) {
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
}
export const getDanmakuPreferences = () => preferences;
export const useDanmakuPreferences = () => useSyncExternalStore(subscribe, getDanmakuPreferences);

export function adjustDanmaku(patch: Partial<DanmakuPreferences>) {
  preferences = { ...preferences, ...patch };
  try { localStorage.setItem(storageKey, JSON.stringify(preferences)); } catch { /* session only */ }
  subscribers.forEach(listener => listener());
}
