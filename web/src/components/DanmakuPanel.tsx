import type { NativeDanmakuControls } from '../hooks/useLiveDanmaku';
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

const DANMAKU_STATUS = {
  connecting: '正在连接', connected: '已连接', disconnected: '连接已断开',
  error: '连接失败', stopped: '已停止', unsupported: '当前平台暂不支持原生弹幕',
};

export function NativeDanmakuSettings({ controls }: { controls: NativeDanmakuControls }) {
  const { enabled, setEnabled, followSlot, setFollowSlot, keywordFilter, setKeywordFilter,
    showGifts, setShowGifts, status, hasSource, effectiveDelayMs } = controls;
  return (
    <details className="mb-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-300">
      <summary className="cursor-pointer font-medium text-zinc-200">
        原生直播弹幕 <span className="ml-1 text-zinc-400">{enabled ? '已开启' : '已关闭'}</span>
      </summary>
      <div className="mt-2 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
            接收平台弹幕
          </label>
          <select aria-label="弹幕来源" className="rounded border border-zinc-700 bg-zinc-950 p-1"
            value={followSlot} onChange={(event) => setFollowSlot(event.target.value === 'primary' ? 'primary' : 'secondary')}>
            <option value="primary">跟随主路</option>
            <option value="secondary">跟随副路</option>
          </select>
        </div>
        {enabled && (
          <p role="status" className="break-words text-zinc-400" title={status?.message || undefined}>
            {status ? DANMAKU_STATUS[status.status] : hasSource ? '等待连接' : '当前线路缺少直播间信息'}
            {status?.status === 'connected' &&
              (effectiveDelayMs === null ? ' · 等待播放' : ' · 延迟 ' + (effectiveDelayMs / 1000).toFixed(1) + 's')}
          </p>
        )}
        <label className="block">
          屏蔽关键词
          <textarea value={keywordFilter} onChange={(event) => setKeywordFilter(event.target.value)}
            placeholder="用逗号、空格或换行分隔" rows={2}
            className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1" />
        </label>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={showGifts} onChange={(event) => setShowGifts(event.target.checked)} />
          显示礼物和醒目留言（SC）
        </label>
      </div>
    </details>
  );
}
