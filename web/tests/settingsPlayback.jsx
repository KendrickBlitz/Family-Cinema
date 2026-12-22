// SRE_SETTINGS=1 and SIM_WHITE=480 with hdrEnhance.mjs. Local H.264 only.
// Keep capture, system display changes and microphone permissions out of this test.
import './hdrEnhance.jsx';
import {createRoot} from 'react-dom/client';
import {PersonalSettings} from '../src/components/PersonalSettings';

const host=document.createElement('div');
document.body.append(host);
const style=document.createElement('style');
style.textContent='.ss-settings,.ss-settings *{box-sizing:border-box}.ss-settings button{color:inherit;font:inherit;background-color:transparent}';
document.head.prepend(style);
const root=createRoot(host);
const pages=['picture','scene','watch','cast','performance'];
const seen=new Set();
let timer;
window.cycleSettings=enabled=>{
  clearInterval(timer);
  seen.clear();
  if(!enabled){root.render(null);return}
  let i=0;
  function next(){
    const page=pages[i++%pages.length];
    root.render(<PersonalSettings page={page} inRoom sharing={false} animation={{value:true}}
      avatar={{}} onDiagnostics={()=>{}} onPage={()=>{}} close={()=>{}}/>);
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      const actual=document.querySelector('.ss-settings[open] .ss-content')?.dataset.view;
      if(actual===page)seen.add(actual);
    }));
  }
  next();
  timer=setInterval(next,740);
};
window.checkSettings=enabled=>{
  const open=!!document.querySelector('.ss-settings[open]');
  if(open!==enabled||enabled&&seen.size!==pages.length)throw Error('Settings did not render '+[...seen]);
  return [...seen];
};
