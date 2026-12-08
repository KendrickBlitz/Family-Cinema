import React, { useEffect, useRef } from 'react';
import type { SecondaryAudioStream } from '../types';

interface SecondaryPipOverlayProps {
  secondaryStream: SecondaryAudioStream | null;
  secondaryVideoRef: React.RefObject<HTMLVideoElement | null>;
}

/**
 * Fy1Sync 风格副画面 / 主播摄像头裁剪小窗：
 * 将副路解说视频（通过 canvas 镜像绘制，避免移动原隐藏 <video> 导致播放中断）按裁剪区域悬浮显示在影厅角落。
 */
export const SecondaryPipOverlay: React.FC<SecondaryPipOverlayProps> = ({
  secondaryStream,
  secondaryVideoRef,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pip = secondaryStream?.pip;

  useEffect(() => {
    if (!pip?.enabled) return;
    let rafId = 0;

    const renderFrame = () => {
      rafId = requestAnimationFrame(renderFrame);
      const canvas = canvasRef.current;
      const secondaryVideoEl = secondaryVideoRef.current;
      if (
        !canvas ||
        !secondaryVideoEl ||
        secondaryVideoEl.readyState < 2 ||
        secondaryVideoEl.videoWidth <= 0
      ) {
        return;
      }

      const vw = secondaryVideoEl.videoWidth;
      const vh = secondaryVideoEl.videoHeight;
      const sx = vw * Math.max(0, Math.min(0.85, pip.cropLeft));
      const sy = vh * Math.max(0, Math.min(0.85, pip.cropTop));
      const sw = Math.max(16, vw * Math.max(0.1, 1 - pip.cropLeft - pip.cropRight));
      const sh = Math.max(16, vh * Math.max(0.1, 1 - pip.cropTop - pip.cropBottom));

      const targetW = 400;
      const targetH = Math.max(100, Math.round((targetW * sh) / sw));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(secondaryVideoEl, sx, sy, sw, sh, 0, 0, targetW, targetH);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafId);
  }, [
    pip?.enabled,
    pip?.cropTop,
    pip?.cropBottom,
    pip?.cropLeft,
    pip?.cropRight,
    secondaryVideoRef,
  ]);

  if (!secondaryStream || !pip?.enabled) return null;

  const cornerClass =
    pip.corner === 'tl'
      ? 'top-4 left-4'
      : pip.corner === 'tr'
      ? 'top-4 right-4'
      : pip.corner === 'bl'
      ? 'bottom-14 left-4'
      : 'bottom-14 right-4';

  const widthPx = Math.round(Math.max(180, Math.min(440, (pip.scale || 0.26) * 1100)));

  return (
    <div
      style={{ width: `${widthPx}px` }}
      className={`pointer-events-none absolute ${cornerClass} z-20 rounded-xl overflow-hidden border-2 border-amber-500/70 bg-black/90 shadow-2xl`}
    >
      <div className="flex items-center justify-between bg-zinc-950/90 px-2 py-0.5 text-[10px] text-amber-200 border-b border-zinc-800">
        <span className="truncate">🎙️ {secondaryStream.streamTitle || '副路解说小窗'}</span>
        <span className="font-mono text-zinc-400 shrink-0 ml-2">
          {secondaryStream.offsetSec >= 0 ? '+' : ''}
          {secondaryStream.offsetSec}s
        </span>
      </div>
      <canvas ref={canvasRef} className="block w-full h-auto bg-black" />
    </div>
  );
};
