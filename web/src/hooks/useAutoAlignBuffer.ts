import { useEffect, useRef, type RefObject } from 'react';
import { createVisualSampler, VISUAL_INTERVAL_MS, VisualFingerprintRing, visualTick } from '../utils/autoAlign';

export function useAutoAlignBuffer(
  primaryRef: RefObject<HTMLVideoElement>,
  secondaryRef: RefObject<HTMLVideoElement>,
  primaryUrl: string,
  secondaryUrl: string,
  offsetSec: number,
) {
  const ring = useRef<VisualFingerprintRing>();
  ring.current ??= new VisualFingerprintRing();
  const history = ring.current;

  useEffect(() => {
    if (!primaryUrl || !secondaryUrl) return;
    const fingerprint = createVisualSampler();
    let lastTick = -1;
    let previous: { tick: number; p: number; s: number } | undefined;

    const sample = () => {
      const tick = visualTick();
      if (tick === lastTick) return;
      lastTick = tick;
      const primary = primaryRef.current;
      const secondary = secondaryRef.current;
      if (!primary || !secondary || primary.paused || secondary.paused || primary.seeking || secondary.seeking) {
        previous = undefined;
        return;
      }

      const p = primary.currentTime;
      const s = secondary.currentTime;
      if (previous) {
        const elapsed = (tick - previous.tick) * VISUAL_INTERVAL_MS / 1000;
        const dp = p - previous.p;
        const ds = s - previous.s;
        // Only wipe the 90s ring buffer on a real backward seek (>2s) or huge (>10s) discontinuity,
        // NOT on routine live network jitter or small micro-stalls.
        if (dp < -2.0 || ds < -2.0 || Math.abs(dp - elapsed) > 10.0 || Math.abs(ds - elapsed) > 10.0) {
          history.clear();
        } else if (dp <= 0.01 || ds <= 0.01) {
          return;
        }
      }
      history.append(tick, fingerprint(primary), fingerprint(secondary));
      previous = { tick, p, s };
    };

    sample();
    const timer = window.setInterval(sample, VISUAL_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
      history.clear();
    };
  }, [primaryRef, secondaryRef, primaryUrl, secondaryUrl, offsetSec, history]);

  return history;
}
