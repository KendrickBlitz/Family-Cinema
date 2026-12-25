import { useEffect, useRef, useState } from 'react';
import {GainRail} from './MicControls';
import {MicCalibration} from './MicCalibration';
import type { useVoiceInput } from '../hooks/useVoiceInput';
import type { DenoiseMode } from '../types';
import { defaultVoiceSettings, setVoiceOutput, virtualKey, type VoiceInputMode } from '../utils/voiceInput';

export interface VoicePreferencesProps {
  voice: ReturnType<typeof useVoiceInput> & { outputError: string };
  sharing: boolean;
  page: 'audio' | 'microphone';
}

export function VoicePreferences({ voice, sharing, page }: VoicePreferencesProps) {
  const microphone = page === 'microphone';
  const playback = useRef<HTMLAudioElement>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [calibrating,calibrate]=useState(false);
  const [binding, setBinding] = useState(false);
  const [message, setMessage] = useState('');
  const [clips, setClips] = useState<{ before: string; after: string }>();
  const [activeClip, setActiveClip] = useState<'before' | 'after'>('after');
  const { graph, settings, updateSettings, testing, stopTest } = voice;
  const finish=()=>{calibrate(false);stopTest();setMessage('')};
  useEffect(()=>{if(!testing)calibrate(false)},[testing]);

  useEffect(() => {
    if (microphone) return stopTest;
  }, [microphone, stopTest]);

  useEffect(() => {
    let active = true;
    const refresh = () => navigator.mediaDevices?.enumerateDevices()
      .then(list => { if (active) setDevices(list); }).catch(() => {});
    void refresh();
    navigator.mediaDevices?.addEventListener('devicechange', refresh);
    return () => {
      active = false;
      navigator.mediaDevices?.removeEventListener('devicechange', refresh);
    };
  }, [graph]);

  useEffect(() => {
    const el = playback.current;
    if (!el || !microphone || !testing || sharing) return;
    let active = true;
    void setVoiceOutput(el, settings.output).catch(() => {
      if (active) setMessage('无法切换回听设备，请检查音频输出。');
    });
    return () => { active = false; };
  }, [microphone, testing, sharing, settings.output]);

  useEffect(() => {
    if (!microphone || !testing || !graph || sharing || calibrating || !playback.current) return;
    const player = playback.current;
    const abort = new AbortController();
    let urls: typeof clips;
    void (async () => {

      const recording = await graph.recordPreview(abort.signal, () => setMessage('现在说话，3 秒后可以对比回听'));
      if (abort.signal.aborted) return;
      urls = { before: URL.createObjectURL(recording.before), after: URL.createObjectURL(recording.after) };
      setClips(urls);
      setActiveClip('after');
      player.src = urls.after;
      setMessage('录音已完成，可切换同一段声音对比。');
      await player.play().catch(() => {});
    })().catch(() => { if (!abort.signal.aborted) setMessage('无法回听，请检查音频设备后重试。'); });
    return () => {
      abort.abort();
      player.pause();
      player.removeAttribute('src');
      player.load();
      if (urls) {
        URL.revokeObjectURL(urls.before);
        URL.revokeObjectURL(urls.after);
      }
      setClips(undefined);
    };
  }, [microphone, graph, sharing, testing, calibrating]);

  const playClip = (clip: 'before' | 'after') => {
    const player = playback.current;
    if (!clips || !player) return;
    setActiveClip(clip);
    player.src = clips[clip];
    void player.play().catch(() => {});
  };
  const captured = graph?.captureSettings;
  const report = (active?: boolean) => active === undefined ? '未报告' : active ? '开' : '关';

  const devicePicker = (kind: MediaDeviceKind, key: 'input' | 'output', label: string) => {
    const available = devices.filter(device => device.kind === kind && device.deviceId && device.deviceId !== 'default');
    return <label className="grid gap-1">
      {label}
      <select className="rounded border border-zinc-700 bg-zinc-950 p-2" value={settings[key]}
        onChange={event => updateSettings({ [key]: event.target.value })}>
        <option value="">跟随系统</option>
        {settings[key] && !available.some(device => device.deviceId === settings[key]) &&
          <option value={settings[key]}>先前选择的设备（未列出）</option>}
        {available.map((device, index) => <option key={device.deviceId} value={device.deviceId}>
          {device.label || `${label} ${index + 1}`}</option>)}
      </select>
    </label>;
  };
  const selectAudioOutput = (navigator.mediaDevices as (MediaDevices & {
    selectAudioOutput?: () => Promise<MediaDeviceInfo>;
  }) | undefined)?.selectAudioOutput;

  return <div className="ss-voice">
      {microphone ? devicePicker('audioinput', 'input', '麦克风') : devicePicker('audiooutput', 'output', '好友语音输出设备')}
      {microphone && !devices.some(device => device.kind === 'audioinput' && device.label) &&
        <button type="button" className="justify-self-start text-sky-300" onClick={() => {
          void (async () => {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            try {
              setDevices(await navigator.mediaDevices.enumerateDevices());
            } finally {
              stream.getTracks().forEach(track => track.stop());
            }
          })().catch(() => setMessage('无法读取设备，请检查麦克风权限'));
        }}>读取设备列表</button>}
      {!microphone && selectAudioOutput && <button type="button" className="justify-self-start text-sky-300" onClick={() => {
        void selectAudioOutput.call(navigator.mediaDevices).then(device => {
          setDevices(list => list.some(item => item.deviceId === device.deviceId) ? list : [...list, device]);
          updateSettings({ output: device.deviceId });
        }).catch(() => {});
      }}>选择其他输出设备</button>}
      {!microphone && !selectAudioOutput && !devices.some(item => item.kind === 'audiooutput' && item.deviceId && item.deviceId !== 'default') &&
        <p className="ss-hint">找不到耳机？可在「麦克风与发言」里点「读取设备列表」，允许访问后再回来选择。</p>}
      {!microphone && voice.outputError && <p role="status" className="text-amber-300">{voice.outputError}</p>}
      {microphone && <>
      <label className="grid gap-1">降噪
        <select className="rounded border border-zinc-700 bg-zinc-950 p-2" value={voice.denoiseMode}
          onChange={event => voice.switchDenoiseMode(event.target.value as DenoiseMode)}>
          <option value="browser">浏览器标准降噪</option>
          <option value="rnnoise">RNNoise 深度降噪</option>
          <option value="off">原声直通</option>
        </select>
      </label>
      <p className="text-xs text-zinc-400">只处理自己的麦克风，好友听到的是处理后的声音。</p>
      <label className="grid gap-1">自动增益
        <select value={settings.autoGain===null?'default':String(settings.autoGain)}
          onChange={e=>updateSettings({autoGain:e.target.value==='default'?null:e.target.value==='true'})}>
          <option value="default">跟随降噪模式</option>
          <option value="true">开启</option>
          <option value="false">关闭</option>
        </select>
      </label>
      <GainRail voice={voice}/>
      <p className="text-xs text-zinc-400">增益、自动增益和激活阈值按输入设备保存。0 dB 保持原音量，最左侧静音。</p>
      <label className="grid gap-1">发话方式
        <select className="rounded border border-zinc-700 bg-zinc-950 p-2" value={settings.mode}
          onChange={event => updateSettings({ mode: event.target.value as VoiceInputMode })}>
          <option value="open">手动开麦</option>
          <option value="activity">语音激活</option>
          <option value="ptt">{window.syncstageDesktop?.configureVoiceKey ? '游戏内按键说话' : '窗口内按键说话'}</option>
        </select>
      </label>
      {settings.mode === 'activity' && <>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={settings.sensitivity === null}
            onChange={event => updateSettings({ sensitivity: event.target.checked ? null : -45 })} />自动判断灵敏度
        </label>
        {settings.sensitivity !== null && <label className="grid gap-1">发话阈值 {settings.sensitivity} dBFS
          <input type="range" min={-70} max={-15} step={1} value={settings.sensitivity}
            onChange={event => updateSettings({ sensitivity: event.target.valueAsNumber })} />
        </label>}
        {testing&&<small>语音激活按增益前的声音判断，标记线表示当前阈值。</small>}
      </>}
      {settings.mode === 'ptt' && <button type="button" className="justify-self-start rounded bg-zinc-800 px-3 py-2"
        onClick={() => { setBinding(true); setMessage(''); }}
        onBlur={() => setBinding(false)}
        onKeyDown={event => {
          if (!binding) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === 'Escape') { setBinding(false); return; }
          if (!virtualKey(event.code)) { setMessage('请使用字母、数字或 F1–F12'); return; }
          updateSettings({ key: event.code });
          setBinding(false);
        }}>
        {binding ? '按下新的快捷键' : `按键说话键 ${settings.key.replace(/^(Key|Digit)/, '')}`}
      </button>}
      {settings.mode === 'ptt' && <p className="text-zinc-400">进房后麦克风待命，按住发话，松开闭麦。</p>}
      <div className="grid gap-2 border-t border-zinc-700 pt-3">
        <div className="mic-buttons">
          <button type="button" onClick={()=>{
            if(testing&&!calibrating){finish();return}
            setMessage('');calibrate(false);voice.startTest();
          }}>{testing&&!calibrating?'结束麦克风测试':'测试麦克风'}</button>
          {!calibrating&&<button type="button" onClick={()=>{
            setMessage('');calibrate(true);voice.startTest();
          }}>自动校准</button>}
        </div>
        {testing&&calibrating&&<MicCalibration voice={voice} finish={finish}/>}
        {testing&&<p className="text-xs text-zinc-400">仅本机测试，结束后恢复原发言状态。</p>}
        {voice.captureFailed && <button type="button" className="justify-self-start text-sky-300"
          onClick={voice.startTest}>重试麦克风测试</button>}
        {testing&&<div className="mic-levels">
          <span>语音检测　{Math.round(voice.detectorLevel)} dBFS{settings.mode==='activity'&&'　阈值 '+Math.round(voice.meter.threshold)+' dBFS'}</span>
          <div className="mic-meter"><i style={{width:Math.min(100,(voice.detectorLevel+90)/.9)+'%'}}/>
            {settings.mode==='activity'&&<b style={{left:(voice.meter.threshold+90)/.9+'%'}}/>}</div>
          <span>处理后　{Math.round(voice.level)} dBFS</span>
          <div className="mic-meter"><i style={{width:Math.min(100,(voice.level+90)/.9)+'%'}}/></div>
          {voice.meter.peak>=-.15?<span className="mic-warning">采集接近削波，请降低设备音量</span>:
            voice.meter.reduction<-1&&<span className="mic-warning">正在限幅，建议降低增益</span>}
        </div>}
        {testing && voice.denoiseLevels && <p className="text-xs tabular-nums text-zinc-300">
          降噪前 {Math.round(voice.denoiseLevels.before)} dBFS　降噪后 {Math.round(voice.denoiseLevels.after)} dBFS
        </p>}
        {testing && captured && <p className="text-xs text-zinc-400">
          {graph?.captureLabel || '当前麦克风'} · {captured.sampleRate ? `${captured.sampleRate} Hz` : '采样率未报告'}
          {captured.channelCount ? ` · ${captured.channelCount} 声道` : ''} ·
          回声消除 {report(captured.echoCancellation)} · 自动增益 {report(captured.autoGainControl)} ·
          浏览器降噪 {report(captured.noiseSuppression)}
        </p>}
        {testing && !sharing && !calibrating && clips && <>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" aria-pressed={activeClip === 'before'} onClick={() => playClip('before')}
              className="rounded bg-zinc-800 px-2 py-1 aria-pressed:bg-sky-800">听采集直出</button>
            <button type="button" aria-pressed={activeClip === 'after'} onClick={() => playClip('after')}
              className="rounded bg-zinc-800 px-2 py-1 aria-pressed:bg-sky-800">听处理后</button>
          </div>
          <p className="text-xs text-zinc-400">采集直出仍包含设备和 WebView2 已做的处理。</p>
        </>}
        {testing && !sharing && !calibrating && <audio ref={playback} controls className="h-9 w-full" />}
        {testing && sharing && <p className="text-zinc-400">投屏时只测试电平。</p>}
        {(voice.status || message) && <p role="status" className="text-zinc-300">{voice.status} {message}</p>}
      </div>
      <button className="ss-reset" type="button" onClick={()=>{
        stopTest();
        const {input,gain,mode,key,sensitivity,denoise,autoGain}=defaultVoiceSettings;
        updateSettings({input,gain,mode,key,sensitivity,denoise,autoGain,devices:[]});
        setMessage('已恢复麦克风默认设置，并关闭发言。');
      }}>恢复麦克风默认设置</button>
      </>}
  </div>;
}
