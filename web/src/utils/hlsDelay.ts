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
  const trimExcess = (seekForward || heldAt !== null) && drift < -0.5;
  if (availableBack >= target + 1.5 && (drift > 2 || trimExcess)) {
    return { hold: false, time: end - target, drift };
  }
  return { hold: drift > (heldAt === null ? 2 : 0.5), time, drift };
}
