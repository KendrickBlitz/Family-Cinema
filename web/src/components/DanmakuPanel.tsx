import { useEffect, useRef, type CSSProperties } from 'react';
import { RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { adjustDanmaku, useDanmakuPreferences } from '../hooks/useDanmakuPreferences';
import { defaults, densities, speeds } from '../utils/danmakuPreferences';
import './DanmakuPanel.css';

function Slider({ field, label, value, min, max, step, marks = false }: {
  field: 'area' | 'opacity' | 'size' | 'speed';
  label: string; value: number; min: number; max: number; step: number; marks?: boolean;
}) {
  const text = field === 'speed' ? speeds[value] : value + '%';
  return <label className="dm-adjust-row">
    <span>{label}</span>
    <span className="dm-adjust-rail" style={{ '--fill': (value - min) / (max - min) * 100 + '%' } as CSSProperties}>
      {marks && <span className="dm-adjust-marks" aria-hidden="true"><i/><i/><i/><i/><i/></span>}
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} aria-valuetext={text}
        onChange={e => adjustDanmaku({ [field]: e.currentTarget.valueAsNumber })} />
    </span>
    <span className="dm-adjust-value">{text}</span>
  </label>;
}

export function DanmakuPanel({ enabled, onToggle }: { enabled: boolean; onToggle: (next: boolean) => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const prefs = useDanmakuPreferences();
  function place() {
    const panel = dialog.current;
    if (!panel?.open || !button.current) return;
    const rect = button.current.getBoundingClientRect();
    const below = rect.bottom + 8;
    const y = below + panel.offsetHeight <= innerHeight ? below : rect.top - 8 - panel.offsetHeight;
    panel.style.left = Math.max(8, Math.min(rect.right - panel.offsetWidth, innerWidth - panel.offsetWidth - 8)) + 'px';
    panel.style.top = Math.max(8, Math.min(y, innerHeight - panel.offsetHeight - 8)) + 'px';
  }
  useEffect(() => {
    const panel = dialog.current;
    const close = () => panel?.close();
    window.addEventListener('resize', place);
    document.addEventListener('fullscreenchange', close);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('fullscreenchange', close);
      close();
    };
  }, []);
  return <>
    <button ref={button} type="button" aria-haspopup="dialog" onClick={() => { dialog.current?.showModal(); place(); }}
      className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-800 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-700">
      <SlidersHorizontal size={13} />弹幕设置
    </button>
    <dialog ref={dialog} aria-label="弹幕设置" className="dm-adjust" onClick={e => e.stopPropagation()}
      onPointerDown={e => {
        if (e.target !== e.currentTarget) return;
        const r = e.currentTarget.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) e.currentTarget.close();
      }}>
      <div className="dm-adjust-heading">
        <label><input type="checkbox" checked={enabled} onChange={e => onToggle(e.currentTarget.checked)} />显示弹幕</label>
        <button type="button" onClick={() => adjustDanmaku(defaults)} title="恢复本机弹幕显示设置"><RotateCcw size={13}/>恢复默认</button>
        <button type="button" aria-label="关闭弹幕设置" onClick={() => dialog.current?.close()}><X size={16}/></button>
      </div>
      <Slider field="area" label="显示区域" min={20} max={100} step={20} value={prefs.area} marks />
      <div className="dm-adjust-density" role="group" aria-label="弹幕密度">
        <span>弹幕密度</span>
        {densities.map(density => <button type="button" key={density} aria-pressed={density === prefs.density}
          onClick={() => adjustDanmaku({ density })}>{density}</button>)}
      </div>
      <Slider field="opacity" label="不透明度" min={10} max={100} step={5} value={prefs.opacity} />
      <Slider field="size" label="弹幕字号" min={50} max={175} step={5} value={prefs.size} />
      <Slider field="speed" label="弹幕速度" min={0} max={4} step={1} value={prefs.speed} marks />
    </dialog>
  </>;
}
