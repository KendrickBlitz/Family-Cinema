// Load this module in an isolated Vite page. Only the viewer bridge is fake.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {PicturePanel} from '../src/components/PicturePanel';
import {getHdrManagement,hasHdrConsent,reportHdrManagement} from '../src/hooks/useHdrManagement';
import {getHdrMode,getEnhancement,reportHdr} from '../src/hooks/useHdr';
import {comparingPicture,getPicture} from '../src/hooks/usePicture';
import {getSceneMode} from '../src/hooks/useSceneQuality';
import {getScreenLight,lightDefaults} from '../src/hooks/useScreenLight';

export async function verifyPicturePages(){
  const container=document.body.appendChild(document.createElement('div'));
  const root=createRoot(container);
  const calls={inventory:0,display:0,decoder:0,probe:0,toggle:0,download:0};
  const tick=()=>new Promise(resolve=>setTimeout(resolve,50));
  const check=(value,message)=>{if(!value)throw Error(message)};
  const find=selector=>container.querySelector(selector);
  const button=text=>[...container.querySelectorAll('button')].find(el=>el.textContent.trim()===text);
  const click=async el=>{check(el&&!el.disabled,'Button not available');el.click();await tick()};
  let jumped=false;
  const page=async(page,sharing=false)=>{
    root.render(<PicturePanel sharing={sharing} page={page} onComponents={()=>{jumped=true}}/>);
    await tick();
  };
  const previous=window.syncstageDesktop,media=window.matchMedia;
  window.matchMedia=()=>({matches:true});
  window.syncstageDesktop={
    videoIdle:()=>true,
    viewerDisplay:async()=>{calls.display++;return {device:'test',gpu:'test',active:true,peak:850,white:203,bits:10}},
    viewerHdr:()=>{calls.toggle++},
    videoEngines:async()=>{calls.inventory++;return {gaming:null,rtx:null,rtxAdapter:true,
      rtxPack:{version:'demo',available:true,size:3000},'rtx-hdr':{verified:true}}},
    decoderStatus:async()=>{calls.decoder++;return {installed:false,size:8000}},
    probeHardwareCodecs:async()=>{calls.probe++},
    installRtx:async()=>{calls.download++},
  };
  try{
    await page('scene');
    check(find('.rp-light')&&!find('.hdr-mode')&&!find('.picture-compare'),'isolated scene page');
    check(Object.values(calls).every(v=>v===0),'scene should not query hardware');
    await click(find('[data-scene="fine"]'));
    await click(find('.rp-light input[type="checkbox"]'));
    await page('hdr');
    check(find('.hdr-mode').childElementCount===3&&!find('.rp-equipment'),'compact HDR page');
    await click(button('智能管理'));
    check(!hasHdrConsent()&&!getHdrManagement().managed,'no implicit consent');
    await click(button('取消'));
    await click(button('智能管理'));
    await click(button('允许并开启'));
    await click(button('智能'));
    reportHdrManagement('owned',174);
    reportHdr('SDR 高光增强 · 智能 · 850 nit');
    await tick();
    check(container.textContent.includes('影片参考白 174 nit')&&container.textContent.includes('智能 · 850 nit'),'actual output');
    check(hasHdrConsent()&&getHdrManagement().managed,'explicit consent');
    await page('picture');
    check(!find('.rp-equipment')&&!find('.rp-light')&&!find('.hdr-mode'),'isolated picture page');
    await click(find('[data-picture="detail"]'));
    await click(find('.ss-reset'));
    check(getPicture().mode==='original'&&getSceneMode()==='fine'&&getEnhancement()==='smart','picture reset scope');
    await click(find('[data-picture="quality"]'));
    find('.picture-compare').dispatchEvent(new KeyboardEvent('keydown',{key:' ',bubbles:true}));
    check(comparingPicture(),'held comparison');
    await click(find('.rp-link'));
    check(jumped&&!calls.decoder,'jump to components without hidden decoder polling');
    await page('components',true);
    check(!comparingPicture()&&find('.rp-equipment button').disabled&&!find('.pp-get'),'sharing blocks probes');
    await page('components');
    check(find('.pp-get')&&find('.rp-equipment')&&!find('.hdr-mode'),'component page');
    await click(find('.pp-codec input'));
    await click(find('.ss-reset'));
    check(find('.pp-codec input').checked&&getSceneMode()==='fine','component reset scope');
    const before=JSON.stringify(calls);
    await page('scene');
    window.dispatchEvent(new Event('syncstage-display'));
    await click(find('.ss-reset'));
    check(before===JSON.stringify(calls),'no hidden event listeners');
    check(getSceneMode()==='balanced'&&getScreenLight().enabled===lightDefaults.enabled,'scene reset');
    check(getHdrManagement().managed&&hasHdrConsent()&&getPicture().mode==='quality','all other resets preserve consent');
    await page('hdr');
    await click(find('.picture-advanced input'));
    check(getHdrMode()==='system'&&!getHdrManagement().managed&&hasHdrConsent(),'manual system handling');
    await click(button('智能管理'));
    check(getHdrMode()==='auto'&&getHdrManagement().managed&&!find('.hdr-consent'),'remembered opt-in');
    await click(find('.ss-reset'));
    check(!hasHdrConsent()&&!getHdrManagement().managed&&getHdrMode()==='auto'&&getEnhancement()==='off','HDR reset');
    check(getPicture().mode==='quality'&&!calls.toggle&&!calls.probe&&!calls.download,'no system changes or automatic trials');
    return calls;
  }finally{
    root.unmount();
    container.remove();
    window.syncstageDesktop=previous;
    window.matchMedia=media;
  }
}
