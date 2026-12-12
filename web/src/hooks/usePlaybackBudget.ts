import { useEffect, useState, useSyncExternalStore } from 'react';
import { recordEvent } from '../utils/playbackReport';

const key = 'syncstage_low_load';
const listeners = new Set<() => void>();
let lowLoad = false;
try { lowLoad = localStorage.getItem(key) === '1'; } catch { /* optional */ }
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const getLowLoad = () => lowLoad;
export const useLowLoad = () => useSyncExternalStore(subscribe, getLowLoad);
export function setLowLoad(value: boolean) {
  lowLoad = value;
  recordEvent(value ? 'economy' : 'normal');
  try { localStorage.setItem(key, value ? '1' : '0'); } catch { /* session only */ }
  listeners.forEach(listener => listener());
}

// Background throttling must never pause a published track or its audio.
export function useBackgroundWindow() {
  const [hidden, setHidden] = useState(document.hidden);
  useEffect(() => {
    let minimized = false;
    const refresh = () => setHidden(minimized || document.hidden);
    const off = window.syncstageDesktop?.onWindowMinimized?.(value => { minimized = value; refresh(); });
    document.addEventListener('visibilitychange', refresh);
    return () => { off?.(); document.removeEventListener('visibilitychange', refresh); };
  }, []);
  return hidden;
}
