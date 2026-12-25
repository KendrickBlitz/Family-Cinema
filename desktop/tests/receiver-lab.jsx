// Real room controls with isolated roles, simulated pointing and live loopback media.
import React,{useRef,useState} from 'react';
import {HostApprovalBar} from '../../web/src/components/HostApprovalBar';
import {ScreenSharePanel} from '../../web/src/components/ScreenSharePanel';
import {DEFAULT_SCREEN_TRANSFORM} from '../../web/src/types';
import {useRoomPanels} from '../../web/src/components/RoomPanels';
import {aimTarget,bindSpatialAim} from '../../web/src/utils/spatialAim';
import '../../web/src/components/CinemaView.css';
import '../../web/src/components/CinemaControls.css';
const noop=()=>{};
window.fixtureStarts=[];
window.fixtureCatalog={listCaptureSources:async()=>[
  {id:'screen:1:0',kind:'screen',name:'测试整屏'},
  {id:'window:2:p1',kind:'window',name:'测试窗口'}
]};
const sample=async()=>({});
const names='影院测试观众'.repeat(8);
const timeshift={windowStart:0,windowEnd:0,currentTime:0,behindLiveSec:0};
const empty={};
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export default function ReceiverLab({voice,sender,video,members}){
  const nav=useRoomPanels(noop);
  const [host,changeHost]=useState(false);
  const [relay,changeRelay]=useState(false);
  const [media,changeMedia]=useState(true);
  const [volume,change]=useState(.82);
  const root=useRef(null),rail=useRef(null),armControls=useRef(null);
  const actor=sender?'sender':'viewer';
  const room={sourceMode:'webrtc_screenshare',screenSharerIdentity:'sender',screenSharerName:host?names:'小宇',members};
  const actions={
    seat:{armControls,number:4,height:0},mouseLook:{value:true,sensitivity:100,inertia:100},
    volume:{value:volume,change},friends:{value:1,change:noop},mic:{},spatial:{value:true,change:noop},
    view:{distance:'标准',height:'居中'},comments:true,
  };
  window.lab={
    page:nav.toggle,host:changeHost,relay:changeRelay,media:changeMedia,
    async aim(selector){
      const shell=root.current;
      const button=shell.querySelector(selector);
      if(!button)throw Error('Missing '+selector);
      const panel=button.closest('.rp-sheet,.sc-shelf');
      if(panel===rail.current){
        panel.dataset.placement='world';panel.dataset.gaze='true';
        panel.style.setProperty('--screen-x','50%');
        panel.style.setProperty('--screen-y','50%');
      }
      shell.dataset.freeLook='true';
      if(panel!==rail.current)button.scrollIntoView({block:'center',behavior:'instant'});
      await wait(80);
      const r=button.getBoundingClientRect();
      const x=r.left+r.width/2,y=r.top+r.height/2;
      if(!r.width||x<0||y<0||x>=innerWidth||y>=innerHeight||aimTarget(panel,x,y)?.element!==button)
        throw Error('No aim target: '+selector+' '+JSON.stringify(r));
      const stage={getBoundingClientRect:()=>({left:x,top:y,width:0,height:0})};
      const binding=bindSpatialAim(shell,stage,()=>panel,noop,noop);
      try{
        for(const type of ['pointerdown','pointerup'])shell.dispatchEvent(new PointerEvent(type,
          {bubbles:true,cancelable:true,button:0,isPrimary:true,pointerId:1,pointerType:'mouse'}));
      }finally{binding.dispose()}
      await wait(120);
    },
    async check(){
      const shell=root.current;
      const card=shell.querySelector('.sc-receiver');
      const scroll=shell.querySelector('.rp-scroll');
      if(card){
        const title=shell.querySelector('.rp-heading h2');
        if(title.scrollWidth>title.clientWidth+1||title.clientHeight>32)throw Error('Clipped or wrapped heading');
      }
      if(card && getComputedStyle(card).borderRadius==='0px')throw Error('Missing cinema theme');
      if(card && (card.scrollWidth>card.clientWidth+1||scroll.scrollWidth>scroll.clientWidth+1))
        throw Error('Receiver overflow '+innerWidth);
      if(card)for(const b of card.querySelectorAll('button,input')){
        b.scrollIntoView({block:'center',behavior:'instant'});
        const r=b.getBoundingClientRect();
        if(!r.width||aimTarget(scroll.parentElement,r.left+r.width/2,r.top+r.height/2)?.element!==b)
          throw Error('Unreachable '+b.outerHTML.slice(0,100));
      }
      return {card:!!card,host:!!shell.querySelector('.rp-meta [aria-label="选流与影库"]'),
        volume,mode:voice.watching.mode,volunteer:voice.watching.volunteer,
        share:shell.querySelector('.sc-share')?.textContent,detail:!!shell.querySelector('.rp-routes'),
        size:[innerWidth,innerHeight]};
    },
  };
  return <div ref={root} className="room-shell text-zinc-100" style={{position:'absolute',inset:0,zIndex:5}} data-panel={nav.page}>
    <div className="room-ui-top">
      <HostApprovalBar user={{userId:actor,role:host?'host':'viewer',canScreenShare:sender}}
        screenControls={rail} roomState={room} playbackRoom={room} nav={nav} actions={actions}
        wanEgressMbps={0} driftMs={0} currentMediaTime={0} mediaDuration={0}
        account={empty} resolvedStreams={empty} liveTimeshift={timeshift} knocks={[]}
        cameraMode="seat" noMedia={!media} serverUrl={location.origin} memberPaths={empty}
        watch={{...voice.watching,canRelay:relay}} voiceConnected={voice.connected}
        e2eeMediaActive={voice.e2eeMediaActive} mediaBlocked={!!voice.e2eeError}
        receiverVideo={video} receiverSurface={voice.decodedScreenRef} primaryMuted={!volume}
        onTogglePrimaryMute={()=>change(volume?0:.82)} sampleNetwork={sample}
        viewers={voice.audience} isScreenSharing={voice.isScreenSharing} screenCaptureInfo={voice.screenCaptureInfo}
        noticeOptions={{preferences:{},notices:[]}}>
        {sender&&<ScreenSharePanel open={nav.page==='share'} onClose={nav.close} isScreenSharing={false}
          livekitConnected={voice.connected} e2eeActive={voice.e2eeMediaActive}
          currentTransform={DEFAULT_SCREEN_TRANSFORM} onUpdateTransform={noop}
          onStartShare={async config=>{window.fixtureStarts.push(config.audioMode);return {ok:true}}}
          onStopShare={noop} screenAudioGain={1} screenAudioMuted={false} screenAudioLevel={0}
          onChangeScreenAudioGain={noop} onChangeScreenAudioMuted={noop}/>}
      </HostApprovalBar>
    </div>
  </div>;
}
