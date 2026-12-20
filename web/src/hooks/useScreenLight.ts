import { useSyncExternalStore } from 'react';

export const lightDefaults = {
  enabled: true, strength: 65, flash: 75, ambient: 8, reduceFlashes: false,
  people: true, highlights: true, projector: true, quality: '电影' as '电影' | '节能',
};
export type LightSettings = typeof lightDefaults;
const key = 'syncstage_screen_light_v1';
let current = { ...lightDefaults };
try {
  const saved = JSON.parse(localStorage.getItem(key) || '{}');
  for (const field of ['enabled','people','highlights','projector','reduceFlashes'] as const)
    if (typeof saved?.[field] === 'boolean') current[field] = saved[field];
  for (const field of ['strength','flash','ambient'] as const)
    if (Number.isFinite(saved?.[field])) current[field] = Math.max(0, Math.min(100, saved[field]));
  if (saved?.quality === '节能') current.quality = saved.quality;
} catch { /* Defaults also work without storage. */ }

const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export const getScreenLight = () => current;
export const useScreenLight = () => useSyncExternalStore(subscribe, getScreenLight);
export function adjustScreenLight(patch: Partial<LightSettings>) {
  current = { ...current, ...patch };
  try { localStorage.setItem(key, JSON.stringify(current)); } catch { /* Session only. */ }
  listeners.forEach(fn => fn());
}
