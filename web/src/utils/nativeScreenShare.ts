import {exposeHdrSource,hdrPacket,hdrTopic,parseHdr,HdrConsensus,sessionState} from './hdrSession';
import type { ScreenAudience } from './screenAudience';
import { ScreenFlow, RECEIPT_TOPIC } from './screenRecovery';
import { CodecHandover,type LivePlan } from './smartCodec';
import { ScreenRate } from './screenRate';
import { pairMedia } from './pairMedia';
import { Room, RoomEvent, type RemoteParticipant } from 'livekit-client';
import { deriveRoomCryptoKey } from './e2eeCrypto';
import {
  endStream,
  PLI_TOPIC, AVC_TOPIC,
  publishFrame,
  ScreenDecoder,
  type DecodedScreen,
  type ScreenCodec,
} from './webcodecsScreen';

export interface NativeStats {
  pq?:boolean;
  pqFailed?:boolean;
  codec: 'H265' | 'AV1' | 'H264';
  encoder: string;
  encodeMs: number;
  captureFps?: number;
  gpu3d?:number|null;
  gpuProtected?:boolean;
  paceCap?:number;
  adaptiveVideo?:{
    baseHeight:number;cadence:number;budget:number;preparing:boolean;
    motionPermille:number;edgePermille:number;pressure:number;failed:number;
  }|null;
  targetBps?: number;
  encodedBps?: number;
  rateRejected?: boolean;
  width: number;
  height: number;
  fps: number;
}
export interface NativeShare {
  ready: Promise<void>;
  setPolicy: (previewPaused: boolean, standby: boolean) => void;
  close: () => Promise<void>;
}

export function publishNativeScreen(
  opts: {
    room: Room;
    reliableRelay: boolean;
    adaptiveRate?:boolean;
    adaptiveVideo?:boolean;
    preferDetail?:boolean;
    lowUplink?:boolean;
    reselect?:(current:ScreenCodec)=>LivePlan;
    sourceId: string;
    passphrase: string;
    audience?: ScreenAudience;
    codec: ScreenCodec;
    width: number;
    height: number;
    fps: number;
    bitrate: number;
  },
  present: (surface: DecodedScreen | null) => void,
  onStats: (stats: NativeStats) => void,
  onEnded: (reason: Error) => void,
  notice: (message: string) => void
): NativeShare {
  const { room, adaptiveRate, passphrase, audience, reliableRelay, reselect, ...capture } = opts;
  const bridge = window.syncstageDesktop!;
  const sessionId = crypto.randomUUID();
  const stream = crypto.getRandomValues(new Uint32Array(1))[0];
  let closed = false,
    started = false,
    queue = 0,
    lastRequest = -Infinity;
  let tail = Promise.resolve();
  function request() {
    if (closed || performance.now() - lastRequest < 200) return;
    lastRequest = performance.now();
    bridge.requestKeyframe!(sessionId);
  }
  const router=pairMedia(room);
  const handover=reselect && capture.lowUplink && bridge.switchCaptureCodec ? new CodecHandover():undefined;
  let current=capture.codec;
  const consensus=new HdrConsensus();
  let lab=false,sourceConfirmed=false,asked=false,failed=false;
  let hdrTimer:number|undefined;
  function evaluateHdr(){
    if(!lab||closed)return;
    const allow=sourceConfirmed&&!failed&&!lockedAvc&&room.state==='connected'&&consensus.decide(
      Array.from(room.remoteParticipants.values(),p=>p.sid),current,performance.now());
    if(asked===allow)return;
    asked=allow;
    bridge.setCaptureHdr?.(sessionId,allow);
    sessionState('tx',allow?'正在确认 FP16 采集源':'观众兼容模式 · SDR');
  }
  function ask(){
    if(!lab||closed)return;
    evaluateHdr();
    if(sourceConfirmed&&room.state==='connected'&&room.remoteParticipants.size)
      void room.localParticipant.publishData(hdrPacket(stream,false,0),{topic:hdrTopic,reliable:true}).catch(()=>{});
  }
  function resetHdr(){consensus.reset();ask()}
  const adaptive=!!(adaptiveRate && router?.playout && bridge.setCaptureBitrate);
  const rate=adaptive?new ScreenRate(capture.bitrate,bps=>{
    if(!closed)bridge.setCaptureBitrate!(sessionId,bps);
  }):undefined;
  if(router && rate){
    router.rate=rate;
    router.activeMode={codec:capture.codec,height:capture.height};
  }
  // A loss-triggered PLI just before handover must not consume the only
  // request for the new path. Coalesce concurrent moves into one keyframe.
  let keyTimer:number|undefined;
  let compatibilityTimer:number|undefined;
  function routeReady() {
    if (!router?.tree) return request();
    if((current==='h264'||capture.lowUplink) && !closed && compatibilityTimer===undefined){
      compatibilityTimer=window.setTimeout(()=>{
        compatibilityTimer=undefined;
        if(!closed && !(capture.lowUplink ? router?.compressionCodec(capture.height,[],{
          av1:current==='av1',h265:current==='h265',h264:current==='h264'
        }) : router?.canSendAvc(capture.height)))
          notice('新加入的成员尚未确认支持单次硬编，请切换普通 H.264 以兼容旧版。');
      },1800);
    }
    if (closed || keyTimer!==undefined) return;
    const since=performance.now();
    keyTimer=window.setTimeout(()=>{
      keyTimer=undefined;
      if (lastRequest<since) request();
    },Math.max(45,205-(since-lastRequest)));
  }
  let lockedAvc=false;
  let fallbackTimer:number|undefined;
  function fallback(id:string,sequence:number,codec:string){
    if(closed||dormant||lockedAvc||stream!==sequence||current!==codec||current==='h264'||
      !bridge.switchCaptureCodec||(audience&&!audience.viewers.has(id)))return;
    lockedAvc=true;evaluateHdr();
    bridge.switchCaptureCodec(sessionId,'h264');
    fallbackTimer=window.setTimeout(()=>{
      if(!closed&&current!=='h264')notice('兼容切换未完成，已保留原画面，请改用普通 H.264 投屏。');
    },4500);
  }
  if (router){router.onRouteReady=routeReady;router.onAvcFallback=fallback}
  const flow = !router && bridge.setCaptureBitrate
    ? new ScreenFlow(capture.bitrate, bps => bridge.setCaptureBitrate!(sessionId, bps))
    : undefined;
  function control(_data: Uint8Array, participant?: RemoteParticipant, _kind?: unknown, topic?: string) {
    if(lab&&topic===hdrTopic&&participant&&room.remoteParticipants.get(participant.identity)===participant){
      const answer=parseHdr(_data,true);
      if(answer?.stream===stream){consensus.update(participant.sid,answer.mask,performance.now());evaluateHdr()}
    }
    if(topic===AVC_TOPIC&&participant&&room.remoteParticipants.get(participant.identity)===participant&&
        _data.length===5&&(_data[4]===1||_data[4]===2)){
      fallback(participant.identity,new DataView(_data.buffer,_data.byteOffset,5).getUint32(0),_data[4]===1?'h265':'av1');
    }
    if (flow && topic === RECEIPT_TOPIC && participant &&
        room.remoteParticipants.get(participant.identity) === participant) {
      flow.acknowledge(participant.identity, stream, _data);
    }
    if (topic === PLI_TOPIC && participant) request();
  }
  const decoder = new ScreenDecoder(present, request,false,()=>notice('本机预览解码失败，投屏继续发送。'));
  let previewPaused = false;
  let dormant = false;
  function setPolicy(paused: boolean, standby: boolean) {
    if (closed || (paused === previewPaused && dormant === standby)) return;
    const resume = previewPaused && !paused;
    previewPaused = paused;
    if (standby !== dormant) {
      dormant = standby;
      bridge.setVideoStandby?.(sessionId, dormant);
      flow?.interrupt();
    }
    if (paused || standby) {
      decoder.reset();
      present(null);
    } else if (resume) request();
  }
  room
    .on(RoomEvent.DataReceived, control)
    .on(RoomEvent.ParticipantConnected, request)
    .on(RoomEvent.Reconnected, request);
  async function close() {
    if (closed) return;
    closed = true;
    clearTimeout(keyTimer);
    clearTimeout(compatibilityTimer);
    clearInterval(hdrTimer);
    if(lab){
      exposeHdrSource();
      room.off(RoomEvent.ParticipantConnected,resetHdr).off(RoomEvent.Reconnecting,resetHdr)
        .off(RoomEvent.Reconnected,resetHdr).off(RoomEvent.ParticipantDisconnected,evaluateHdr);
    }
    sessionState('tx','');
    clearTimeout(fallbackTimer);
    if(router?.onAvcFallback===fallback)router.onAvcFallback=undefined;
    if(router && router.rate===rate){router.rate=undefined;router.activeMode=undefined}
    if (router?.onRouteReady===routeReady) router.onRouteReady=undefined;

    room
      .off(RoomEvent.DataReceived, control)
      .off(RoomEvent.ParticipantConnected, request)
      .off(RoomEvent.Reconnected, request);
    decoder.reset();
    present(null);
    if(!started && capture.lowUplink)router?.tree?.stop(stream);
    await Promise.all([bridge.stopEncodedCapture!(sessionId), started && endStream(room, stream)]);
  }
  const ready = (async () => {
    const key = passphrase ? await deriveRoomCryptoKey(passphrase) : undefined;
    let localDecode = await decoder.prepare(capture.codec,capture.width,capture.height);
    if (closed) throw Error('Capture cancelled');
    if (!localDecode) notice('本机无法预览 ' + capture.codec.toUpperCase() + '，可切换至普通 H.264。');
    const timer = window.setTimeout(() => {
      void close().catch(() => {});
    }, 12000);
    try {
      let initialBps:number|undefined;
      if(capture.lowUplink && rate && router?.tree){
        router.tree.start(stream,capture.bitrate,true);
        initialBps=rate.startCompressed(router.tree.sharedRate);
      }
      await bridge.startEncodedCapture!(
        { ...capture, sessionId, initialBps,smartSwitch:!!handover,adaptiveVideo:!!(handover && rate && capture.adaptiveVideo) },
        (frame) => {
          if (closed || dormant) return;
          if(frame.pq&&!asked)return;
          const codec=frame.codec??capture.codec;
          if(codec!==current){
            if(!frame.keyframe){request();return}
            current=codec;
            localDecode=true;
            if(current==='h264')clearTimeout(fallbackTimer);
            handover?.committed(performance.now());
            if(router)router.activeMode={codec,height:capture.height};
            notice(lockedAvc&&codec==='h264'?'为兼容观众设备，投屏已切换至 H.264。':'智能编码已切换至 '+codec.toUpperCase());
          }
          if (localDecode && !previewPaused) {
            try {
              decoder.push(codec, frame);
            } catch {
              decoder.reset();
              request();
            }
          }
          const destinations = audience?.destinations;
          if (!destinations?.length && audience) return;
          if (queue >= 5) {
            flow?.interrupt();
            request();
            return;
          }
          if (flow && !flow.allow(frame.frameId, frame.keyframe, audience?.viewers ?? room.remoteParticipants, request)) return;
          router?.tree?.start(stream,capture.bitrate,!!capture.lowUplink);
          queue++;
          tail = tail
            .then(() => publishFrame(room, stream, codec, frame, key, () => !closed && !dormant && (!frame.pq || asked), reliableRelay, destinations))
            .catch(() => request())
            .finally(() => {
              queue--;
            });
        },
        stats=>{
          if(closed)return;
          if(lab){
            if(stats.pqFailed){failed=true;evaluateHdr()}
            sessionState('tx',!sourceConfirmed?'保持 SDR':failed?'硬编未通过 · 已恢复 SDR':stats.pq?'FP16 → '+stats.codec+' · 10 位 PQ':
              asked?'未确认 HDR 采集 · 保持 SDR':'等待观众兼容确认 · SDR');
          }
          if(rate && router?.rate===rate && stats.rateRejected){
            router.rate=undefined;
            notice('当前硬件不接受实时调整，已保持最后可用码率。');
          }
          if(!lockedAvc && handover && reselect && !dormant && router && rate && router.rate===rate){
            const now=performance.now();
            const blocked=!!stats.adaptiveVideo?.preparing || queue>=2 || rate.draining(now) || !!router.tree?.warmingActive ||
              stats.width>capture.width || stats.height>capture.height || stats.encodeMs>1000/capture.fps ||
              Object.keys(router.watchSummary()??{}).length===0;
            const next=handover.consider(now,current,blocked?undefined:reselect(current),blocked);
            if(next)bridge.switchCaptureCodec!(sessionId,next);
          }
          if(adaptive)onStats(stats);
          else onStats({...stats,targetBps:undefined,encodedBps:undefined,rateRejected:undefined});
        },
        (reason) => {
          if (started && !closed) onEnded(Error(reason || 'Capture ended'));
        }
      );
      if (closed) {
        // A cancellation can reach the host before its asynchronous start completes.
        await bridge.stopEncodedCapture!(sessionId).catch(()=>{});
        throw Error('Capture cancelled');
      }
      started = true;
      if(!capture.lowUplink && current!=='h264' && !adaptive && bridge.setCaptureHdr &&
          await bridge.hdrExperiment?.().catch(()=>false) && !closed){
        lab=true;
        exposeHdrSource(on=>{
          sourceConfirmed=on;
          resetHdr();
        });
        room.on(RoomEvent.ParticipantConnected,resetHdr).on(RoomEvent.Reconnecting,resetHdr)
          .on(RoomEvent.Reconnected,resetHdr).on(RoomEvent.ParticipantDisconnected,evaluateHdr);
        ask();
        hdrTimer=window.setInterval(ask,4000);
      }
    } finally {
      clearTimeout(timer);
    }
  })();
  return { ready, close, setPolicy };
}
