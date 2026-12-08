import React, {useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Room, RoomEvent, Track} from 'livekit-client';
import {useVoiceAndScreen} from '../../src/hooks/useVoiceAndScreen';

const members = [{userId: 'talker', seatId: 1}, {userId: 'listener', seatId: 7}];
const wait = ms => new Promise(r => setTimeout(r, ms));
window.listen = (url, token) => {
  const playingElements = new Set();
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function() { playingElements.add(this); return play.call(this); };
  window.playingElements = playingElements;
  // Capture the real receiver Room in the test only, to exercise SDK audio recovery.
  const on = Room.prototype.on;
  Room.prototype.on = function(...args) { window.testRoom = this; return on.apply(this, args); };
  function Listener() {
    const video = useRef(null);
    const [spatial, setSpatial] = useState(false);
    const voice = useVoiceAndScreen({livekitUrl:url, livekitToken:token, e2eePassphrase:'', e2eeRequired:false,
      socket:null, screenVideoRef:video, members, myUserId:'listener', masterVoiceVolume:1,
      screenAudioVolume:1, spatialAudioEnabled:spatial, cinemaAudioEnabled:false, autoDucking:false});
    window.changeMode = setSpatial;
    window.memberVolume = v => voice.setIndividualVolume('talker',v);
    return <video ref={video} muted />;
  }
  createRoot(document.getElementById('root')).render(<Listener/>);
};
window.talk = async (url,token) => {
  const room = new Room();
  await room.connect(url,token);
  const ctx = new AudioContext(), dest = ctx.createMediaStreamDestination();
  const osc = ctx.createOscillator(), gain = ctx.createGain();
  osc.frequency.value = 440; gain.gain.value = 0.15;
  osc.connect(gain).connect(dest); osc.start(); await ctx.resume();
  const pub = await room.localParticipant.publishTrack(dest.stream.getAudioTracks()[0], {source:Track.Source.Microphone,dtx:false});
  window.stopTalking = () => room.localParticipant.unpublishTrack(pub.track);
};
window.report = async () => {
  const participant = window.testRoom.remoteParticipants.get('talker');
  const pub = participant?.getTrackPublication(Track.Source.Microphone);
  if (!pub?.track) throw Error('No subscribed microphone');
  const raw = pub.track.mediaStreamTrack;
  const els = [...new Set([...window.playingElements,...document.querySelectorAll('audio')])];
  const rawOutput = els.filter(e=>e.srcObject?.getAudioTracks().includes(raw) && !e.muted && e.volume>0 && !e.paused).length;
  const mixes = els.filter(e=>e.srcObject && !e.srcObject.getAudioTracks().includes(raw) && !e.muted && !e.paused);
  if(mixes.length !== 1) throw Error('Expected one active mixed output, found '+mixes.length);
  const ctx=new AudioContext(), src=ctx.createMediaStreamSource(mixes[0].srcObject), split=ctx.createChannelSplitter(2);
  const meters=[ctx.createAnalyser(),ctx.createAnalyser()]; src.connect(split);
  meters.forEach((m,i)=>split.connect(m,i));
  await ctx.resume(); await wait(160);
  const rms=meters.map(m=>{const a=new Float32Array(m.fftSize);m.getFloatTimeDomainData(a);return Math.sqrt(a.reduce((s,v)=>s+v*v,0)/a.length)});
  await ctx.close();
  return {rawOutput,rms,sid:pub.trackSid};
};
window.resubscribe = async () => {
  const pub = window.testRoom.remoteParticipants.get('talker').getTrackPublication(Track.Source.Microphone);
  const change = (name, value) => new Promise((resolve,reject)=>{
    const id=setTimeout(()=>{window.testRoom.off(name,done);reject(Error('Subscription timed out'))},6000);
    function done(_t,p){if(p.trackSid===pub.trackSid){clearTimeout(id);window.testRoom.off(name,done);resolve()}}
    window.testRoom.on(name,done); pub.setSubscribed(value);
  });
  await change(RoomEvent.TrackUnsubscribed,false);
  await change(RoomEvent.TrackSubscribed,true);
};
