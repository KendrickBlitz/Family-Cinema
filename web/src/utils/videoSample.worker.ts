// CPU readback from a hardware-decoded video may wait for the GPU. Never
// perform it in the camera's animation callback when VideoFrame is available.
let context: OffscreenCanvasRenderingContext2D | null = null;
self.onmessage = (event: MessageEvent<{
  frames: VideoFrame[]; width: number; height: number; crop?: number[];
}>) => {
  const { frames, width, height, crop } = event.data;
  try {
    context ??= new OffscreenCanvas(width, height).getContext('2d', {willReadFrequently: true});
    if (!context) throw Error('No sampler canvas');
    const pixels: Uint8ClampedArray[] = [];
    for (const frame of frames) {
      const [x,y,w,h] = crop ?? [0,0,frame.displayWidth,frame.displayHeight];
      context.drawImage(frame,x,y,w,h,0,0,width,height);
      pixels.push(context.getImageData(0,0,width,height).data);
    }
    self.postMessage(pixels, { transfer: pixels.map(p => p.buffer as ArrayBuffer) });
  } catch {
    self.postMessage(null);
  } finally {
    for (const frame of frames) frame.close();
  }
};
export {};
