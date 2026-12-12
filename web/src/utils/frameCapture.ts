type Surface = HTMLVideoElement | HTMLCanvasElement;

export function dimensions(source?: Surface | null) {
  const video = source instanceof HTMLVideoElement;
  if (!source || (video && source.readyState < 2)) throw Error('主画面还未就绪');
  const width = video ? source.videoWidth : source.width;
  const height = video ? source.videoHeight : source.height;
  if (!width || !height) throw Error('主画面还未就绪');
  return { width, height };
}

export function saveCapture(blob: Blob, ext: 'png' | 'gif') {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'SyncStage-' + new Date().toISOString().replace(/[:.]/g, '-') + '.' + ext;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

export async function screenshot(source: Surface) {
  const {width,height} = dimensions(source);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('截图失败');
  ctx.drawImage(source,0,0);
  return new Promise<Blob>((resolve,reject) => canvas.toBlob(
    blob => blob ? resolve(blob) : reject(Error('截图失败')), 'image/png'));
}

export function recordGif(source: Surface, progress: (s: number) => void,
  finish: (blob: Blob | null) => void) {
  const {width,height} = dimensions(source);
  const scale = Math.min(1,640/width,480/height);
  const resizeWidth = Math.max(1,Math.round(width * scale));
  const resizeHeight = Math.max(1,Math.round(height * scale));
  const worker = new Worker(new URL('./gif.worker.ts', import.meta.url), {type:'module'});
  const start = performance.now();
  let busy = false, closed = false, stopping = false, submitted = false;
  let interval = 0, watchdog = 0;
  const elapsed = () => Math.min(8000,performance.now() - start);
  function cancel() {
    closed = true;
    window.clearInterval(interval);
    window.clearTimeout(watchdog);
    worker.terminate();
  }
  function done(blob: Blob | null) {
    if (closed) return;
    cancel();
    finish(blob);
  }
  function stop() {
    if (stopping || closed) return;
    stopping = true;
    window.clearInterval(interval);
    progress(-1);
    if (submitted) worker.postMessage({time:elapsed()});
  }
  async function sample() {
    if (closed || stopping) return;
    const time = elapsed();
    if (time >= 8000) return stop();
    progress(Math.floor(time/1000));
    if (busy) return;
    busy = true;
    try {
      dimensions(source);
      const frame = await createImageBitmap(source,{resizeWidth,resizeHeight,resizeQuality:'low'});
      if (closed || (stopping && submitted)) return frame.close();
      worker.postMessage({frame,time},[frame]);
      submitted = true;
      if (stopping) worker.postMessage({time:elapsed()});
    } catch { done(null); }
  }
  worker.onerror = () => done(null);
  worker.onmessage = e => {
    if (e.data.error) done(null);
    else if (e.data.bytes) done(new Blob([e.data.bytes],{type:'image/gif'}));
    else busy = false;
  };
  interval = window.setInterval(sample,100);
  watchdog = window.setTimeout(() => done(null),16_000);
  void sample();
  return {cancel,stop};
}
