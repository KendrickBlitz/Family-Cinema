import { useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import type { SecondaryAudioStream, SecondaryPipConfig } from '../types';
import { FULL_FRAME, useSecondaryCanvas } from '../utils/secondaryCanvas';

export type PipPlacement = Pick<SecondaryPipConfig, 'freeX' | 'freeY'> & { scale?: number };
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function SecondaryVideoCanvas({ videoRef, pip, className }: {
  videoRef: RefObject<HTMLVideoElement | null>;
  pip?: SecondaryPipConfig;
  className: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useSecondaryCanvas(canvas, videoRef, pip?.enabled ? pip : FULL_FRAME);
  return <canvas ref={canvas} aria-label="副路画面" className={className} />;
}

export function SecondaryPipOverlay({
  secondaryStream, secondaryVideoRef, stageRef, placement, onPlacement, onCrop,
}: {
  secondaryStream: SecondaryAudioStream & { pip: SecondaryPipConfig };
  secondaryVideoRef: RefObject<HTMLVideoElement | null>;
  stageRef: RefObject<HTMLElement | null>;
  placement: PipPlacement;
  onPlacement: (next: PipPlacement) => void;
  onCrop: () => void;
}) {
  const pip = secondaryStream.pip;
  const box = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<PipPlacement | null>(null);
  const latest = useRef<PipPlacement | null>(null);
  const frame = useRef(0);
  const stagePlacement = preview ?? placement;
  const schedule = (value: PipPlacement) => {
    latest.current = value;
    if (!frame.current) frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      setPreview(latest.current);
    });
  };
  const [bounds, setBounds] = useState({ width: 0, height: 0, boxHeight: 0 });
  const gesture = useRef<{
    id: number; kind: 'move' | 'resize'; x: number; y: number; left: number; top: number; width: number;
  } | null>(null);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    const element = box.current;
    if (!stage || !element) return;
    const measure = () => setBounds({ width: stage.clientWidth, height: stage.clientHeight, boxHeight: element.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    observer.observe(element);
    const cancel = () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      gesture.current = latest.current = null;
      setPreview(null);
    };
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('blur', cancel);
      cancelAnimationFrame(frame.current);
      observer.disconnect();
    };
  }, [stageRef]);

  const minWidth = Math.min(140, bounds.width);
  const maxWidth = Math.max(minWidth, bounds.width * 0.75);
  const width = clamp((stagePlacement.scale ?? pip.scale) * bounds.width, minWidth, maxWidth);
  const travelX = Math.max(0, bounds.width - width);
  const travelY = Math.max(0, bounds.height - bounds.boxHeight);
  const freeX = stagePlacement.freeX ?? pip.freeX;
  const freeY = stagePlacement.freeY ?? pip.freeY;
  const left = freeX === undefined
    ? clamp(pip.corner.endsWith('r') ? travelX - 12 : 12, 0, travelX) : clamp(freeX, 0, 1) * travelX;
  const top = freeY === undefined
    ? clamp(pip.corner.startsWith('b') ? travelY - 44 : 12, 0, travelY) : clamp(freeY, 0, 1) * travelY;

  const start = (event: PointerEvent<HTMLElement>, kind: 'move' | 'resize') => {
    if (event.button !== 0 || gesture.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { id: event.pointerId, kind, x: event.clientX, y: event.clientY, left, top, width };
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    const drag = gesture.current;
    if (!drag || drag.id !== event.pointerId || !bounds.width) return;
    if (drag.kind === 'resize') {
      const dx = event.clientX - drag.x;
      const dy = (event.clientY - drag.y) * drag.width / Math.max(1, bounds.boxHeight);
      const nextWidth = clamp(drag.width + (Math.abs(dx) >= Math.abs(dy) ? dx : dy), minWidth, maxWidth);
      schedule({ ...placement, scale: nextWidth / bounds.width });
    } else {
      schedule({
        ...placement,
        freeX: travelX > 0 ? clamp((drag.left + event.clientX - drag.x) / travelX, 0, 1) : 0,
        freeY: travelY > 0 ? clamp((drag.top + event.clientY - drag.y) / travelY, 0, 1) : 0,
      });
    }
  };
  const cancelDrag = (event: PointerEvent<HTMLElement>) => {
    if (gesture.current?.id !== event.pointerId) return;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    gesture.current = latest.current = null;
    setPreview(null);
  };
  const stop = (event: PointerEvent<HTMLElement>) => {
    if (gesture.current?.id !== event.pointerId) return;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    if (latest.current) onPlacement(latest.current);
    gesture.current = latest.current = null;
    setPreview(null);
  };

  return (
    <section ref={box} aria-label="副路小窗"
      style={{ width, left, top, maxHeight: bounds.height }}
      className="group absolute z-20 overflow-hidden rounded-xl border border-amber-500/70 bg-black shadow-2xl">
      <div className="flex items-center bg-zinc-950 text-[10px] text-amber-200">
        <div className="min-w-0 flex-1 cursor-move touch-none select-none truncate px-2 py-1"
          onPointerDown={(event) => start(event, 'move')} onPointerMove={move} onPointerCancel={cancelDrag} onLostPointerCapture={stop}>
          {secondaryStream.streamTitle || '副路解说小窗'}
        </div>
        <span className="px-1 font-mono text-zinc-400">{secondaryStream.offsetSec > 0 ? '+' : ''}{secondaryStream.offsetSec}s</span>
      </div>
      <SecondaryVideoCanvas videoRef={secondaryVideoRef} pip={pip} className="block h-auto max-h-[55vh] w-full bg-black object-contain" />
      <div className="absolute bottom-1 left-1 flex gap-1 opacity-0 focus-within:opacity-100 group-hover:opacity-100">
        <button type="button" onClick={onCrop}
          className="rounded bg-zinc-950/90 px-2 py-1 text-[10px] hover:bg-zinc-800">框选摄像头</button>
        <button type="button" onClick={() => onPlacement({})}
          className="rounded bg-zinc-950/90 px-2 py-1 text-[10px] hover:bg-zinc-800">重置到角落</button>
      </div>
      <span aria-hidden="true" onPointerDown={(event) => start(event, 'resize')}
        onPointerMove={move} onPointerCancel={cancelDrag} onLostPointerCapture={stop}
        className="absolute bottom-0 right-0 h-4 w-4 cursor-nwse-resize touch-none rounded-tl border-l border-t border-amber-400 bg-zinc-950/90" />
    </section>
  );
}
