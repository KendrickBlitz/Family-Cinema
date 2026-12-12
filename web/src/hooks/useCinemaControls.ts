import { useEffect, useRef } from 'react';

// Idle fades only change the overlay. Avoid React renders on pointer movement,
// and keep the WebGL drawing buffer the same size when controls disappear.
export function useCinemaControls(enabled: boolean, knockCount: number) {
  const shell = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = shell.current;
    if (!enabled || !root) return;
    let timeout = 0;
    let deadline = 0;
    const hide = () => {
      const remaining = deadline - performance.now();
      if (remaining > 0) {
        timeout = window.setTimeout(hide, remaining);
        return;
      }
      timeout = 0;
      root.dataset.cinemaIdle = 'true';
    };
    const wake = () => {
      deadline = performance.now() + 2000;
      if (timeout) return;
      delete root.dataset.cinemaIdle;
      timeout = window.setTimeout(hide, 2000);
    };
    const events = ['pointermove', 'pointerdown', 'wheel', 'keydown', 'focusin', 'fullscreenchange'];
    for (const name of events) document.addEventListener(name, wake, { capture: true, passive: true });
    wake();
    return () => {
      window.clearTimeout(timeout);
      delete root.dataset.cinemaIdle;
      for (const name of events) document.removeEventListener(name, wake, true);
    };
  }, [enabled, knockCount]);
  return shell;
}
