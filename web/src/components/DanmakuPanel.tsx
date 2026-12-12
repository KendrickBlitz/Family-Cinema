import { type CSSProperties } from 'react';
import { RotateCcw } from 'lucide-react';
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
  const prefs = useDanmakuPreferences();
  return <div className="dm-adjust rp-danmaku">
      <div className="dm-adjust-heading">
        <label><input type="checkbox" checked={enabled} onChange={e => onToggle(e.currentTarget.checked)} />显示弹幕</label>
        <button type="button" onClick={() => adjustDanmaku(defaults)} title="恢复本机弹幕显示设置"><RotateCcw size={13}/>恢复默认</button>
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
    </div>;
}
