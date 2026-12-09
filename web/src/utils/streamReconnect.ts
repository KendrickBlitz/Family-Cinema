// Each attachment owns its retry budget and can cancel pending reconnects on source changes.
export function monitorStream({
  video, reconnect, exhausted, shouldPlay, nativeDelay,
}: {
  video: HTMLVideoElement;
  reconnect: () => void;
  exhausted: (detail: string) => void;
  shouldPlay: () => boolean;
  nativeDelay: number;
}) {
  let retries = 0;
  let retryTimer: number | undefined;
  let lastTime = 0;
  let lastProgress = performance.now();
  let healthySince: number | undefined;
  let starting = true;
  let active = true;

  function fail(detail: string) {
    if (!active || retryTimer !== undefined) return;
    if (retries >= 2) {
      dispose();
      exhausted(detail);
      return;
    }
    const backoff = 1000 * 2 ** retries;
    retries += 1;
    retryTimer = window.setTimeout(() => {
      retryTimer = undefined;
      lastTime = 0;
      lastProgress = performance.now();
      healthySince = undefined;
      starting = true;
      reconnect();
    }, backoff);
  }

  const watchdog = window.setInterval(() => {
    if (retryTimer !== undefined) return;
    const now = performance.now();
    const moved = video.currentTime > lastTime + 0.04;
    lastTime = video.currentTime;
    if (moved && !video.seeking && !video.paused) {
      starting = false;
      lastProgress = now;
      healthySince ??= now;
      if (now - healthySince >= 30_000) retries = 0;
      return;
    }
    healthySince = undefined;
    if (!shouldPlay() || video.ended || video.seeking || (video.paused && video.readyState >= 2)) {
      lastProgress = now;
      return;
    }
    // The relay needs the configured delay and a complete GOP before its first frame.
    const timeout = starting ? 18_000 + nativeDelay * 1000 : 10_000;
    if (now - lastProgress >= timeout) fail('播放停滞');
  }, 1000);

  function dispose() {
    active = false;
    window.clearTimeout(retryTimer);
    window.clearInterval(watchdog);
  }

  return { fail, dispose };
}
