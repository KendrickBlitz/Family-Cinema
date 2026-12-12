// Each consumer has at most one outstanding sample. Never queue decoded
// frames behind a slow worker or keep the decoder's frame pool occupied.
export function videoSampler(width: number, height: number) {
  let worker: Worker | undefined;
  let waiting: ((result: Uint8ClampedArray[]) => void) | undefined;
  let failed = typeof VideoFrame === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof Worker === 'undefined';
  let timeout = 0;
  function dispose() {
    failed = true;
    waiting = undefined;
    clearTimeout(timeout);
    worker?.terminate();
    worker = undefined;
  }
  function sample(videos: HTMLVideoElement[], receive: (result: Uint8ClampedArray[]) => void, crop?: number[]) {
    if (failed) return false;
    if (waiting) return true;
    const frames: VideoFrame[] = [];
    try {
      if (!worker) {
        worker = new Worker(new URL('./videoSample.worker.ts',import.meta.url), {type:'module'});
        worker.onerror = dispose;
        worker.onmessageerror = dispose;
        worker.onmessage = ({data}) => {
          clearTimeout(timeout);
          const callback = waiting;
          waiting = undefined;
          if (!data) dispose();
          else callback?.(data);
        };
      }
      for (const video of videos) frames.push(new VideoFrame(video));
      waiting = receive;
      worker.postMessage({frames,width,height,crop},frames);
      timeout = window.setTimeout(dispose, 2000);
      return true;
    } catch {
      for (const frame of frames) frame.close();
      dispose();
      return false;
    }
  }
  return {sample,dispose};
}
