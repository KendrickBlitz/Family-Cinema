import {readEquipment,subscribeEquipment} from '../utils/hdrCapabilities';
import {useEffect,useState,useSyncExternalStore} from 'react';
import {adjustPicture,confirmPicture,usePresentation,useVisualCheck,usePictureTrim} from '../hooks/useHdr';
import './HdrFirstLook.css';

export function HdrCheck({floating=false}:{floating?:boolean}){
  const trim=usePictureTrim();
  const check=useVisualCheck();
  return <section className={'hdr-look'+(floating?' hdr-look--overlay':'')} aria-label="HDR 观感确认"
      onPointerDown={e=>e.stopPropagation()} onClick={e=>e.stopPropagation()}>
    <div className="hdr-look-title"><b>这块屏幕看起来自然吗？</b>
      {floating&&<button type="button" aria-label="稍后确认" onClick={()=>confirmPicture('later')}>稍后</button>}
    </div>
    <div className="hdr-look-strip" aria-hidden="true">
      {['#000','#0d0d0d','#191919','#333','#777','#aaa','#ddd','#f2f2f2','#fff'].map(color=>
        <i key={color} style={{background:color}}/>)}
    </div>
    <p>左端纯黑，灰阶应逐渐变亮。再看影片里的脸和云层，选择适合的亮度。</p>
    {!floating&&<small>这是普通亮度灰阶。若最暗两格难分，先检查显示器黑位。若云层没有细节，可选「太亮」调暗影片。</small>}
    <div className="hdr-look-buttons">
      <button type="button" aria-pressed={check==='good'&&!trim} onClick={()=>{adjustPicture(0);confirmPicture('good')}}>自然</button>
      <button type="button" aria-pressed={trim===1} onClick={()=>adjustPicture(1)}>偏暗</button>
      <button type="button" aria-pressed={trim===-1} onClick={()=>adjustPicture(-1)}>太亮</button>
      <button type="button" onClick={()=>confirmPicture('gray')}>发灰，退回 SDR</button>
    </div>
    {!floating&&trim!==0&&<small>已为这块屏幕{trim>0?'调亮':'调暗'}影片，选「自然」恢复。</small>}
  </section>;
}

// The reference strip is SDR UI. Let the viewer judge highlights on the
// actual film behind it. Never interrupt playback or capture keyboard focus.
export function HdrFirstLook(){
  const active=usePresentation()!=='none';
  const check=useVisualCheck();
  const [visible,setVisible]=useState(false);
  useEffect(()=>{
    if(!active||check!=='pending'){setVisible(false);return}
    const start=setTimeout(()=>setVisible(true),1800);
    const end=setTimeout(()=>confirmPicture('later'),19800);
    return ()=>{clearTimeout(start);clearTimeout(end)};
  },[active,check]);
  const hdr=useSyncExternalStore(subscribeEquipment,()=>!!readEquipment().display?.active);
  if(check!=='pending'||(!hdr&&!active))return null;
  // Lay out text and controls once, before the first moving HDR frame.
  // The hidden state takes neither focus nor pointer events.
  return <div className="hdr-look-mount" aria-hidden={!active||!visible}
    ref={node=>{if(node)node.inert=!active||!visible}}><HdrCheck floating/></div>;
}
