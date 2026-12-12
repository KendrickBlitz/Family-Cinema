import { RotateCcw } from 'lucide-react';
import { adjustScreenLight as adjust, lightDefaults, useScreenLight } from '../hooks/useScreenLight';
import { useLowLoad } from '../hooks/usePlaybackBudget';

export function ScreenLightPanel() {
  const prefs = useScreenLight();
  const lowLoad = useLowLoad();
  const slider = (key: 'strength' | 'flash' | 'ambient', title: string, disabled = false) =>
    <label className="flex items-center gap-3 py-2.5 has-[:disabled]:opacity-40">
      <span>{title}</span>
      <input aria-label={title} type="range" min="0" max="100" step={key === 'ambient' ? 1 : 5} disabled={disabled}
        className="min-w-0 flex-1" value={prefs[key]} onChange={e => adjust({ [key]: e.currentTarget.valueAsNumber })}/>
      <span className="w-10 text-right tabular-nums">{disabled ? '关闭' : prefs[key] + '%'}</span>
    </label>;
  const toggle = (key: 'enabled' | 'people' | 'highlights' | 'reduceFlashes', title: string) =>
    <label className="flex cursor-pointer items-center justify-between gap-2 py-2">
      {title}<input type="checkbox" className="h-4 w-4" checked={prefs[key]} onChange={e => adjust({ [key]: e.currentTarget.checked })}/>
    </label>;
  return <div className="rp-light">
      <button type="button" className="rp-text" onClick={()=>adjust(lightDefaults)}><RotateCcw size={13}/>恢复默认</button>
      {toggle('enabled','动态银幕光照')}
      <fieldset disabled={!prefs.enabled} className="min-w-0 disabled:opacity-40">
        <div className="my-2 flex gap-1 rounded-lg bg-black/30 p-1">
          {(['电影','节能'] as const).map(mode =>
            <button key={mode} type="button" aria-pressed={(lowLoad ? '节能' : prefs.quality) === mode}
              disabled={lowLoad} onClick={() => adjust({quality:mode})}
              className="flex-1 rounded-md py-1.5 text-zinc-400 aria-pressed:bg-sky-400/15 aria-pressed:text-sky-300">{mode}</button>)}
        </div>
        {slider('strength','漫反射强度')}
        {slider('flash','闪光增强',lowLoad || prefs.reduceFlashes || prefs.quality === '节能')}
        <div className="my-1 border-t border-white/10 pt-1">
          {toggle('reduceFlashes','减弱闪光')}
          {toggle('people','人物受光')}
          {toggle('highlights','材质高光')}
        </div>
      </fieldset>
      {slider('ambient','暗场底光')}
      <p className="text-xs leading-5 text-zinc-400">{lowLoad ? '极端流畅模式已自动切换至节能光照。' : '关灯后效果更明显。'}减弱闪光仅影响环境光，银幕原画保持不变。</p>
  </div>;
}
