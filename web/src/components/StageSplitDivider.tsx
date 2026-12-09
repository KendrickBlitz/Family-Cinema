import type { PointerEvent, RefObject } from 'react';

const clampRatio = (value: number) => Math.min(75, Math.max(25, value));

export function StageSplitDivider({ horizontal, ratio, onRatio, stageRef }: {
  horizontal: boolean;
  ratio: number;
  onRatio: (ratio: number) => void;
  stageRef: RefObject<HTMLElement | null>;
}) {
  const update = (event: PointerEvent<HTMLDivElement>) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return;
    const fraction = horizontal ? (event.clientY - rect.top) / rect.height : (event.clientX - rect.left) / rect.width;
    onRatio(clampRatio(fraction * 100));
  };

  return (
    <div role="separator" tabIndex={0} aria-label="调整分屏比例"
      aria-orientation={horizontal ? 'horizontal' : 'vertical'} aria-valuemin={25} aria-valuemax={75}
      aria-valuenow={Math.round(ratio)}
      style={horizontal ? { top: ratio + '%' } : { left: ratio + '%' }}
      className={`group absolute z-20 flex touch-none items-center justify-center focus-visible:outline focus-visible:outline-amber-400 ${
        horizontal ? 'left-0 right-0 h-4 -translate-y-1/2 cursor-row-resize' : 'bottom-0 top-0 w-4 -translate-x-1/2 cursor-col-resize'
      }`}
      onPointerDown={(event) => {
        if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) update(event); }}
      onPointerUp={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) update(event); }}
      onKeyDown={(event) => {
        const before = horizontal ? 'ArrowUp' : 'ArrowLeft';
        const after = horizontal ? 'ArrowDown' : 'ArrowRight';
        if (![before, after, 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        onRatio(clampRatio(event.key === 'Home' ? 25 : event.key === 'End' ? 75 : ratio + (event.key === before ? -2 : 2)));
      }}>
      <div className={`rounded-full bg-zinc-500 group-hover:bg-amber-300 group-focus:bg-amber-300 ${
        horizontal ? 'h-1 w-10' : 'h-10 w-1'
      }`} />
    </div>
  );
}
