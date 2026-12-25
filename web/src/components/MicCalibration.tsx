import {useEffect,useState} from 'react';
import {dbToGain,formatDb,recommendMic,type Reading} from '../utils/micTuning';
import type {VoicePreferencesProps} from './VoiceSettingsDialog';

const steps=['保持安静，测量环境底噪','用平时的音量连续说话','稍大声说话，无需喊叫'];

export function MicCalibration({voice,finish}:{voice:VoicePreferencesProps['voice'];finish:()=>void}){
  const graph=voice.graph;
  const [result,setResult]=useState<ReturnType<typeof recommendMic>>();
  const [stage,setStage]=useState(0);
  const [progress,setProgress]=useState(0);
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    setResult(undefined);setStage(0);setProgress(0);
    if(!graph)return;
    const samples:Reading[][]=[[],[],[]];
    const start=performance.now();
    const timer=window.setInterval(()=>{
      const elapsed=performance.now()-start;
      const phase=Math.floor(elapsed/3000);
      if(phase>=steps.length){
        clearInterval(timer);
        setResult(recommendMic(samples[0],samples[1],samples[2]));
        return;
      }
      setStage(phase);
      setProgress(elapsed/9000);
      if(elapsed%3000>=650)samples[phase].push(graph.readInput());
    },80);
    return ()=>clearInterval(timer);
  },[graph,attempt]);

  return <section className="mic-calibrate">
    <strong>麦克风校准 · 已暂停发言</strong>
    <p role="status">{!graph?'正在准备麦克风…':!result?(stage+1)+' / 3　'+steps[stage]:
      result.error??('建议增益 '+formatDb(result.db!)+'　激活阈值 '+result.sensitivity+' dBFS')}</p>
    {!result&&<progress max={1} value={progress} aria-label="校准进度"/>}
    {result?.db!==undefined&&<p>底噪约 {result.floor} dBFS。激活阈值仅影响语音激活模式。{result.db>12?'较高增益会放大底噪。':''}</p>}
    <div className="mic-buttons">
      {result?.db!==undefined&&<button type="button" onClick={()=>{
        voice.updateSettings({gain:dbToGain(result.db),sensitivity:result.sensitivity});
        finish();
      }}>应用建议</button>}
      {result&&<button type="button" onClick={()=>retry(n=>n+1)}>重新校准</button>}
      <button type="button" onClick={finish}>取消校准</button>
    </div>
  </section>;
}
