export function setVoiceOutput(element: HTMLMediaElement, device: string): Promise<void> {
  if (typeof element.setSinkId === 'function') return element.setSinkId(device);
  return device ? Promise.reject(new Error('当前 WebView2 无法指定语音输出设备')) : Promise.resolve();
}

// The graph feeds a MediaStream, never ctx.destination. Use a silent clock
// where supported so creating the mixer doesn't open a second hardware sink.
function mixerContext() {
  if ('setSinkId' in AudioContext.prototype) {
    try {
      const options = { sampleRate: 48000, sinkId: { type: 'none' } };
      return new AudioContext(options);
    } catch { /* Older WebView2 builds can reject the silent sink. */ }
  }
  return new AudioContext();
}

// One output per receiving session. Only the media element is audible,
// preserving the echo-cancellation reference for both mono and spatial voice.
export function createVoiceOutput(initial: string, report: (message: string) => void) {
  const ctx = mixerContext();
  // 显式锁定听者朝向（面向 -Z 银幕，+X 严格为右，-X 严格为左），避免不同 Chromium 版本听觉左右偏移
  try {
    const l = ctx.listener;
    if (l.positionX) {
      l.positionX.value = 0;
      l.positionY.value = 0;
      l.positionZ.value = 0;
      l.forwardX.value = 0;
      l.forwardY.value = 0;
      l.forwardZ.value = -1;
      l.upX.value = 0;
      l.upY.value = 1;
      l.upZ.value = 0;
    } else {
      l.setPosition(0, 0, 0);
      l.setOrientation(0, 0, -1, 0, 1, 0);
    }
  } catch {}
  const destination = ctx.createMediaStreamDestination();
  const element = document.createElement('audio');
  element.style.display = 'none';
  element.srcObject = destination.stream;
  document.body.appendChild(element);

  let closed = false;
  let revision = 0;
  let ready = false;
  let pending = Promise.resolve();
  function resume() {
    if (closed) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    if (ready && element.paused) void element.play().catch(() => {});
  }

  // A fresh element already uses the system default. Revalidate subsequent
  // requests even for the same ID (devicechange, fallback or hot plug).
  function select(device: string) {
    const request = ++revision;
    const current = () => !closed && request === revision;
    pending = pending.then(async () => {
      if (!current()) return;
      let message = '';
      try {
        await setVoiceOutput(element, device);
      } catch {
        if (!current()) return;
        await setVoiceOutput(element, '').catch(() => {});
        message = '所选语音输出不可用，正在使用系统默认设备';
      }
      if (!current()) return;
      report(message);
      ready = true;
      resume();
    });
    return pending;
  }
  if (initial) void select(initial);
  else {
    ready = true;
    report('');
  }
  resume();

  function dispose() {
    if (closed) return;
    closed = true;
    element.pause();
    element.srcObject = null;
    element.remove();
    for (const track of destination.stream.getTracks()) track.stop();
    if (ctx.state !== 'closed') void ctx.close().catch(() => {});
  }
  return { ctx, destination, select, resume, dispose };
}
