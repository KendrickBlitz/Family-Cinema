// Local-only WebView2 integration fixture. One admitted member per process.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {io} from 'socket.io-client';
import {SideInteractionDock} from '../src/components/SideInteractionDock';
import {RoomSounds,soundInfo} from '../src/utils/roomSounds';

const view=createRoot(document.getElementById('root'));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const events=[];
const AudioImpl=window.Audio;
window.Audio=class extends AudioImpl {
  constructor(...args){
    super(...args);
    this.addEventListener('playing',()=>events.push({at:Date.now(),loop:this.loop,time:this.currentTime}));
  }
};
let player,socket,sounds=[],snapshot,identity,roomKey,base,offset;
const render=()=>view.render(<SideInteractionDock lab nav={{page:'sfx'}} user={identity.user} serverUrl={base}
  token={identity.token} e2eePassphrase={roomKey} socket={socket} roomState={snapshot}
  sounds={sounds} messages={[]} sfxVolume={.35} activeSpeakers={[]} mediaParticipants={[]}/>);
window.join=async(url,ticket,key)=>{
  player?.close();socket?.disconnect();
  identity=ticket;roomKey=key;base=url;sounds=[];snapshot=null;
  socket=io(base,{transports:['websocket'],forceNew:true,auth:{clientVersion:'5.3.0',roomCode:ticket.roomCode,token:ticket.token}});
  player=new RoomSounds({serverUrl:base,key,token:ticket.token,lab:true,clock:()=>offset==null?undefined:Date.now()+offset,
    notice:msg=>events.push({msg})});
  player.volume(.35);
  socket.on('connect',()=>socket.emit('sync:ping',{clientTime:Date.now()}));
  socket.on('sync:pong',p=>offset=p.serverTime-(Date.now()+p.clientTime)/2);
  socket.on('room:state',state=>{snapshot=state;player.state(state.bgmTrack,state.serverNow);render()});
  socket.on('sound:play',ev=>player.effect(ev));
  socket.on('sound:catalog_updated',async data=>{
    player.catalog(data.sounds);
    sounds=await Promise.all(data.sounds.map(async s=>({...s,...await soundInfo(key,s)})));
    render();
  });
  for(let i=0;i<120&&!sounds.length;i++)await wait(30);
  if(!sounds.length)throw Error('catalog missing');
  await wait(100);
};
window.choose=async(category,name)=>{
  const field=document.querySelector('input[type=file]');
  field.closest('details').open=true;
  const select=document.querySelector('select[aria-label="音频分类"]');
  select.value=category;select.dispatchEvent(new Event('change',{bubbles:true}));
  const file=await (await fetch(base+'/uploads/sounds/builtin_fail.mp3')).blob();
  const dt=new DataTransfer();
  dt.items.add(new File([file],name+'.mp3',{type:'audio/mpeg'}));
  field.files=dt.files;
  field.dispatchEvent(new Event('change',{bubbles:true}));
  const button=field.form.querySelector('button[type=submit]');
  for(let i=0;i<80&&button.disabled;i++)await wait(30);
  if(button.disabled)throw Error('Upload disabled: '+field.form.innerText);
  button.click();
  for(let i=0;i<120&&!sounds.some(s=>s.name===name);i++)await wait(30);
  if(!sounds.some(s=>s.name===name))throw Error('Upload failed: '+document.body.innerText.slice(0,450));
};
window.button=text=>{
  const b=[...document.querySelectorAll('button')].find(el=>el.textContent.includes(text));
  if(!b||b.disabled)throw Error('missing button '+text);
  b.click();
};
window.reconnect=async()=>{player.close();socket.disconnect();await wait(200);await window.join(base,identity,roomKey)};
window.stats=()=>{
  const el=player.current?.el;
  return {events,at:Date.now(),count:sounds.length,playing:!!el&&!el.paused,
    position:el?.currentTime,duration:el?.duration,started:snapshot?.bgmTrack?.startedAt,volume:el?.volume,
    overflow:document.documentElement.scrollWidth>innerWidth};
};

window.approve=()=>{socket.once('host:knock_list',({knocks})=>{
  if(knocks.length)socket.emit('host:decide_knock',{knockId:knocks[0].knockId,approved:true});
})};

window.decodeHouse=async text=>{
  const bytes=Uint8Array.from(atob(text),s=>s.charCodeAt(0));
  const ctx=new OfflineAudioContext(1,48000,48000);
  const audio=await ctx.decodeAudioData(bytes.buffer);
  if(!audio.getChannelData(0).some(v=>Math.abs(v)>.1))throw Error('Silent house audio');
  return audio.duration;
};
