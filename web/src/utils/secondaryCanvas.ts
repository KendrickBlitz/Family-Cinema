import { useEffect, type RefObject } from 'react';
import type { SecondaryPipConfig } from '../types';
import { useBackgroundWindow, useLowLoad } from '../hooks/usePlaybackBudget';

export type CameraCrop = Pick<SecondaryPipConfig, 'cropTop' | 'cropRight' | 'cropBottom' | 'cropLeft'>;
export const FULL_FRAME: CameraCrop = { cropTop: 0, cropRight: 0, cropBottom: 0, cropLeft: 0 };

export function normalizeCrop(crop: CameraCrop): CameraCrop {
  const edge = (value: number, max: number) => Math.min(max, Math.max(0, Number.isFinite(value) ? value : 0));
  const cropLeft = edge(crop.cropLeft, 0.85);
  const cropTop = edge(crop.cropTop, 0.85);
  return {
    cropLeft, cropTop,
    cropRight: edge(crop.cropRight, Math.min(0.85, 0.95 - cropLeft)),
    cropBottom: edge(crop.cropBottom, Math.min(0.85, 0.95 - cropTop)),
  };
}

export function useSecondaryCanvas(
  canvasRef: RefObject<HTMLCanvasElement | null>,
  videoRef: RefObject<HTMLVideoElement | null>,
  crop: CameraCrop,
) {
  const { cropLeft, cropTop, cropRight, cropBottom } = normalizeCrop(crop);
  const lowLoad = useLowLoad();
  const background = useBackgroundWindow();
  useEffect(() => {
    if (background) return;
    const canvas = canvasRef.current;
    const video = videoRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !video || !context) return;
    let frame = 0;
    let lastTime = -1;
    let lastWidth = 0;
    let lastHeight = 0;
    const clear = () => {
      context.clearRect(0, 0, canvas.width, canvas.height);
      lastTime = -1;
    };
    let lastDraw = -Infinity;
    const videoFrames = typeof video.requestVideoFrameCallback === 'function';
    const schedule = () => {
      frame = videoFrames ? video.requestVideoFrameCallback(draw) : requestAnimationFrame(draw);
    };
    const draw = (now: number) => {
      schedule();
      if (lowLoad && now - lastDraw < 1000 / 24 - 1 && !video.paused) return;
      const { videoWidth, videoHeight, currentTime } = video;
      if (video.readyState < 2 || videoWidth <= 0 || videoHeight <= 0) return;
      if (lastTime === currentTime && lastWidth === videoWidth && lastHeight === videoHeight) return;
      lastTime = currentTime;
      lastDraw = now;
      lastWidth = videoWidth;
      lastHeight = videoHeight;
      const width = videoWidth * (1 - cropLeft - cropRight);
      const height = videoHeight * (1 - cropTop - cropBottom);
      const scale = Math.min(1, (lowLoad ? 640 : 960) / Math.max(width, height));
      const targetWidth = Math.max(1, Math.round(width * scale));
      const targetHeight = Math.max(1, Math.round(height * scale));
      if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
        canvas.width = targetWidth;
        canvas.height = targetHeight;
      }
      context.drawImage(video, videoWidth * cropLeft, videoHeight * cropTop,
        width, height, 0, 0, targetWidth, targetHeight);
    };
    video.addEventListener('emptied', clear);
    draw(performance.now());
    return () => {
      if (videoFrames) video.cancelVideoFrameCallback(frame);
      else cancelAnimationFrame(frame);
      video.removeEventListener('emptied', clear);
    };
  }, [canvasRef, videoRef, cropLeft, cropTop, cropRight, cropBottom, background, lowLoad]);
}
