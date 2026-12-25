import {useEffect,useState} from 'react';
import {dbToGain,formatDb,gainDb,maxDb,silentDb} from '../utils/micTuning';
import {Level,VolumeRail} from './RoomPanels';
import type {useVoiceInput} from '../hooks/useVoiceInput';
import './MicControls.css';

type Voice=ReturnType<typeof useVoiceInput>;
type Switch={value:boolean;change:(v:boolean)=>void};
export interface VoiceMix {
  voice:Voice;
  friends:{value:number;change:(v:number)=>void};
  spatial:Switch;
  duck:Switch;
}
const dbLabel=(v:number)=>formatDb(v+silentDb);
export function GainRail({voice}:{voice:Voice}){
  const db=gainDb(voice.settings.gain);
  return <>
    <label className="rp-level mic-gain">输入增益
      <VolumeRail label="麦克风增益" max={maxDb-silentDb} step={.5} format={dbLabel}
        volume={{value:db-silentDb,change:v=>voice.updateSettings({gain:dbToGain(v+silentDb)})}}/>
      <output>{formatDb(db)}</output>
    </label>
    {db>12&&<p className="mic-warning">高增益会放大环境底噪</p>}
  </>;
}

function LiveMeter({graph}:{graph:Voice['graph']}){
  const [power,read]=useState(-90);
  useEffect(()=>{
    if(!graph)return;
    const timer=window.setInterval(()=>read(graph.outputLevel()),100);
    return ()=>clearInterval(timer);
  },[graph]);
  return <span className="mic-meter" aria-hidden="true"><i style={{transform:'scaleX('+Math.min(1,Math.max(0,(power+60)/60))+')'}}/></span>;
}

export function CinemaMix({mix}:{mix:VoiceMix}){
  const {voice,friends,spatial,duck}=mix;
  const {settings,updateSettings}=voice;
  return <div className="mic-mix">
    <GainRail voice={voice}/>
    {voice.micEnabled&&<LiveMeter graph={voice.graph}/>}
    <Level label="好友语音" volume={friends} max={1.5}/>
    <label className="rp-toggle">空间语音<input type="checkbox" checked={spatial.value}
      onChange={e=>spatial.change(e.target.checked)}/></label>
    {spatial.value&&<Level label="距离衰减" max={1.5} volume={{value:settings.distance,change:distance=>updateSettings({distance})}}/>}
    <label className="rp-toggle">讲话时降低影片音量<input type="checkbox" checked={duck.value}
      onChange={e=>duck.change(e.target.checked)}/></label>
    <div className="mic-denoise">
      <span>降噪</span>
      <div className="rp-choice">{([['off','原声'],['browser','标准'],['rnnoise','深度']] as const).map(([mode,label])=>
        <button key={mode} type="button" aria-pressed={settings.denoise===mode}
          onClick={()=>{if(settings.denoise!==mode)voice.switchDenoiseMode(mode)}}>{label}</button>)}</div>
    </div>
    {voice.captureFailed&&settings.mode==='ptt'&&<button type="button" className="rp-action" onClick={voice.retry}>重试按键发言</button>}
  </div>;
}
