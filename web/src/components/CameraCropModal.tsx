import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { DEFAULT_PIP, type SecondaryPipConfig } from '../types';
import { FULL_FRAME, normalizeCrop, useSecondaryCanvas, type CameraCrop } from '../utils/secondaryCanvas';

const PRESETS: Array<[string, CameraCrop]> = [
  ['右下角', { ...FULL_FRAME, cropTop: 0.67, cropLeft: 0.67 }],
  ['左下角', { ...FULL_FRAME, cropTop: 0.67, cropRight: 0.67 }],
  ['右上角', { ...FULL_FRAME, cropBottom: 0.67, cropLeft: 0.67 }],
  ['全画面', FULL_FRAME],
];

export function CameraCropModal({ videoRef, pip, onApply, onClose }: {
  videoRef: RefObject<HTMLVideoElement | null>;
  pip?: SecondaryPipConfig;
  onApply: (pip: SecondaryPipConfig) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [crop, setCrop] = useState(() => pip?.enabled ? normalizeCrop(pip) : FULL_FRAME);
  const dragging = useRef<{ id: number; x: number; y: number; previous: CameraCrop } | null>(null);
  useSecondaryCanvas(canvas, videoRef, FULL_FRAME);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  const point = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const clamp = (v: number) => Math.max(0, Math.min(1, v));
    return { x: clamp((event.clientX - bounds.left) / bounds.width), y: clamp((event.clientY - bounds.top) / bounds.height) };
  };

  const drawSelection = (event: PointerEvent<HTMLDivElement>) => {
    const start = dragging.current;
    if (!start || start.id !== event.pointerId) return;
    const { x, y } = point(event);
    const left = Math.min(0.85, x, start.x);
    const top = Math.min(0.85, y, start.y);
    setCrop(normalizeCrop({
      cropLeft: left, cropTop: top,
      cropRight: 1 - Math.max(left + 0.05, x, start.x),
      cropBottom: 1 - Math.max(top + 0.05, y, start.y),
    }));
  };

  return (
    <dialog ref={dialog} aria-labelledby="camera-crop-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      className="md-window md-crop m-auto max-h-[92vh] w-[min(92vw,760px)] overflow-auto rounded-2xl border border-zinc-700 bg-zinc-950 p-4 text-zinc-100 backdrop:bg-black/75">
      <h2 id="camera-crop-title" className="text-sm font-semibold">框选摄像头</h2>
      <p className="mb-3 mt-1 text-xs text-zinc-400">在预览中拖动鼠标，框出要保留的画面。</p>
      <div className="flex justify-center rounded-lg bg-black">
        <div className="relative inline-block overflow-hidden">
          <canvas ref={canvas} className="block max-h-[55vh] max-w-full object-contain" />
          <div className="absolute inset-0 cursor-crosshair touch-none select-none"
            onPointerDown={(event) => {
              if (event.button !== 0 || dragging.current) return;
              const start = point(event);
              dragging.current = { ...start, id: event.pointerId, previous: crop };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={drawSelection}
            onPointerUp={(event) => {
              drawSelection(event);
              if (dragging.current?.id === event.pointerId) dragging.current = null;
            }}
            onLostPointerCapture={(event) => {
              if (dragging.current?.id !== event.pointerId) return;
              setCrop(dragging.current.previous);
              dragging.current = null;
            }}>
            <div className="pointer-events-none absolute border-2 border-amber-400"
              style={{
                top: crop.cropTop * 100 + '%', left: crop.cropLeft * 100 + '%',
                right: crop.cropRight * 100 + '%', bottom: crop.cropBottom * 100 + '%',
                boxShadow: '0 0 0 9999px rgb(0 0 0 / 68%)',
              }} />
          </div>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        {PRESETS.map(([label, value]) => (
          <button key={label} type="button" onClick={() => setCrop(value)}
            className="rounded border border-zinc-700 px-2 py-1.5 hover:bg-zinc-800">{label}</button>
        ))}
        <button type="button" onClick={onClose} className="ml-auto rounded px-3 py-1.5 hover:bg-zinc-800">取消</button>
        <button type="button" onClick={() => onApply({ ...(pip || DEFAULT_PIP), ...crop, enabled: true })}
          className="rounded bg-amber-500 px-3 py-1.5 font-semibold text-zinc-950 hover:bg-amber-400">应用</button>
      </div>
    </dialog>
  );
}
