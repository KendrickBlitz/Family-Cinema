// Local DVR playlists advance in segment-sized steps. Only unlock for sustained
// drift, never for one manifest refresh or an intentional pause/rate correction.
export function observeDvrDrift(drift: number, since: number | undefined, now: number, playing: boolean) {
  const started = playing && Math.abs(drift) > 4 ? (since ?? now) : undefined;
  return { since: started, recover: started !== undefined && now - started >= 4500 };
}

export function planHlsDelay(
  currentTime: number,
  start: number,
  end: number,
  target: number,
  heldAt: number | null,
  seekForward: boolean,
) {
  const availableBack = end - start;
  if (availableBack <= 0) return { hold: true, time: null, drift: null };

  const anchor = heldAt ?? currentTime;
  const inset = Math.min(0.1, availableBack / 2);
  const time = Math.max(start + inset, Math.min(end - inset, anchor));
  const drift = target - (end - time);
  if (heldAt !== null && heldAt < start && availableBack < target + 1.5) {
    // The anchor has fallen out of a sliding window. Holding any longer could
    // never reach it. Resume inside the retained range instead of freezing.
    return { hold: false, time: start + inset, drift };
  }
  const trimExcess = (seekForward || heldAt !== null) && drift < -0.5;
  if (availableBack >= target + 1.5 && (drift > 2 || trimExcess)) {
    return { hold: false, time: end - target, drift };
  }
  return { hold: drift > (heldAt === null ? 2 : 0.5), time, drift };
}
