import { captureRisk, stopShareKey } from '../utils/mediaPrivacy';
import {DeckSelect, DeckTabs, DeckRange} from './MediaDeck';
import {CaptureSourcePicker} from './CaptureSourcePicker';
import React, { useEffect, useState } from 'react';
import {
  Monitor,
  Volume2,
  VolumeX,
  Crop,
  Sliders,
  Play,
  Square,
  RotateCcw,
} from 'lucide-react';
import {
  DEFAULT_SCREEN_TRANSFORM,
  type CaptureSourceItem,
  type ScreenAspectMode,
  type ScreenShareAudioMode,
  type ScreenSharePublishConfig,
  type ScreenShareVideoCodec,
  type ScreenTransformConfig,
} from '../types';
import {
  probeVideoCodecCapabilities,
  resolvePublishVideoCodec,
  type CodecCapabilityMap,
} from '../utils/codecCapabilities';
import {
  bitrates,codecs,frameRates,getShareDefaults,resolutions,saveShareDefaults,type ShareDefaults,
} from '../utils/shareDefaults';

interface ScreenSharePanelProps {
  allowLowUplink?:boolean;
  allowAvcRelay?: boolean;
  open: boolean;
  onClose: () => void;
  isScreenSharing: boolean;
  preparingShare?: boolean;
  securityError?: string|null;
  livekitConnected: boolean;
  e2eeActive: boolean;
  currentTransform: ScreenTransformConfig;
  onUpdateTransform: (next: ScreenTransformConfig) => void;
  onStartShare: (
    cfg: ScreenSharePublishConfig
  ) => Promise<{ ok: boolean; error?: string; notice?: string }>;
  onStopShare: () => Promise<void>;
  onNotify?: (msg: string) => void;
  screenAudioGain: number;
  onChangeScreenAudioGain: (gain: number) => void;
  screenAudioMuted: boolean;
  onChangeScreenAudioMuted: (muted: boolean) => void;
  screenAudioLevel: number;
  screenCaptureInfo: {
    sourceName: string;
    width: number;
    height: number;
    fps: number;
    hasAudio: boolean;
    codec?: string;
    limitation?: string;
    encoder?: string;
    encodeMs?: number;
    captureFps?: number;
    gpu3d?:number|null;
    gpuProtected?:boolean;
    paceCap?:number;
    adaptiveVideo?:import('../utils/nativeScreenShare').NativeStats['adaptiveVideo'];
    sendDelayMs?: number;
    bweBps?: number;
    targetBps?: number;
    encodedBps?: number;
    rateRejected?: boolean;
  } | null;
}

const PRESETS: Array<{
  id: string;
  label: string;
  desc: string;
  resolution: '720p' | '1080p' | '1440p';
  fps: 15 | 30 | 60;
  maxBitrateKbps: number;
  contentHint: 'motion' | 'detail';
}> = [
  {
    id: 'sport_1080_60',
    label: '1080p 60fps 赛事/游戏',
    desc: '8 Mbps · 流畅优先',
    resolution: '1080p',
    fps: 60,
    maxBitrateKbps: 8000,
    contentHint: 'motion',
  },
  {
    id: 'doc_1080_30',
    label: '1080p 30fps 网页/文档',
    desc: '4 Mbps · 锐利文字优先',
    resolution: '1080p',
    fps: 30,
    maxBitrateKbps: 4000,
    contentHint: 'detail',
  },
  {
    id: 'ultra_1440_60',
    label: '2K 1440p 60fps 极清',
    desc: '12 Mbps · 局域网推荐',
    resolution: '1440p',
    fps: 60,
    maxBitrateKbps: 12000,
    contentHint: 'motion',
  },
  {
    id: 'eco_720_60',
    label: '720p 60fps 省流',
    desc: '2.5 Mbps · 外网/低带宽',
    resolution: '720p',
    fps: 60,
    maxBitrateKbps: 2500,
    contentHint: 'motion',
  },
];

const ASPECT_OPTIONS: Array<{ value: ScreenAspectMode; label: string }> = [
  { value: 'contain', label: '保持原比例 (Contain)' },
  { value: 'cover', label: '铺满裁切 (Cover)' },
  { value: 'stretch', label: '拉伸填满 (Stretch)' },
  { value: '16:9', label: '锁定 16:9' },
  { value: '21:9', label: '电影宽屏 21:9' },
  { value: '4:3', label: '经典 4:3' },
];

export const ScreenSharePanel: React.FC<ScreenSharePanelProps> = ({
  open,
  allowLowUplink,
  allowAvcRelay,
  onClose,
  isScreenSharing,
  preparingShare,
  securityError,
  livekitConnected,
  e2eeActive,
  currentTransform,
  onUpdateTransform,
  onStartShare,
  onStopShare,
  onNotify,
  screenAudioGain,
  onChangeScreenAudioGain,
  screenAudioMuted,
  onChangeScreenAudioMuted,
  screenAudioLevel,
  screenCaptureInfo,
}) => {
  const isDesktop = Boolean(window.syncstageDesktop?.listCaptureSources);

  const [sources, setSources] = useState<CaptureSourceItem[]>([]);
  const [selectedSource,setSelectedSource]=useState<CaptureSourceItem|null>(null);
  const [gameDisplayId, setGameDisplayId] = useState('');
  const [picking,setPicking]=useState(false);

  const [quality,setQuality]=useState(getShareDefaults);
  const {resolution,fps,maxBitrateKbps,contentHint,videoCodec}=quality;
  const patchQuality=(patch:Partial<ShareDefaults>)=>setQuality(old=>({...old,...patch}));
  const [lowUplink,setLowUplink]=useState(false);
  const canCompress=allowLowUplink && isDesktop && e2eeActive;
  const [avcRelay,setAvcRelay]=useState(false);
  const [codecCaps, setCodecCaps] = useState<CodecCapabilityMap | null>(null);
  const canRelayAvc=!!(allowAvcRelay && isDesktop && e2eeActive && codecCaps?.h264.nativeEncode);
  const [audioMode, setAudioMode] = useState<ScreenShareAudioMode>(() =>
    isDesktop ? 'system_no_self' : 'system'
  );

  const [transform, setTransform] = useState<ScreenTransformConfig>(currentTransform);
  const [operation, setOperation] = useState<'start' | 'stop' | null>(null);
  const busy = operation !== null || !!preparingShare;
  const [confirmed,setConfirmed]=useState(false);
  React.useLayoutEffect(()=>setConfirmed(false),[open,selectedSource?.id,gameDisplayId,audioMode,livekitConnected]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [tab,setTab]=useState<'source'|'quality'|'sound'|'crop'>('source');
  const session=React.useRef(0);
  React.useLayoutEffect(()=>{
    if(open){setTab('source');setPicking(false)}
    return ()=>{session.current++};
  },[open]);
  useEffect(() => {
    if(open)setTransform(currentTransform);
  }, [open,isScreenSharing,currentTransform.aspectMode,currentTransform.cropLeft,
    currentTransform.cropRight,currentTransform.cropTop,currentTransform.cropBottom]);

  // Snapshot on open. Editing preferences elsewhere must never reconfigure
  // a live capture or replace a choice already in progress.
  useEffect(()=>{
    if(!open)return;
    setQuality(getShareDefaults());
    setLowUplink(false);
    setAvcRelay(false);
    setErrorMsg(null);
  },[open]);

  useEffect(()=>{
    if(!canCompress)setLowUplink(false);
    if(!canRelayAvc)setAvcRelay(false);
  },[canCompress,canRelayAvc]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setCodecCaps(null);
    probeVideoCodecCapabilities(e2eeActive).then((caps) => {
      if (!cancelled) setCodecCaps(caps);
    }).catch(()=>{ /* the publishing path probes again before starting */ });
    return () => {
      cancelled = true;
    };
  }, [open, e2eeActive]);

  // The Windows picker owns a native item. Drop it on replacement, close or
  // unmount, deferring disposal while startup is transferring it to WGC.
  const startingItem=React.useRef<string|undefined>(undefined);
  const pickedId=open&&selectedSource?.kind==='picked'?selectedSource.id:undefined;
  React.useLayoutEffect(()=>()=>{
    if(pickedId&&startingItem.current!==pickedId){
      void window.syncstageDesktop?.discardCaptureSource?.(pickedId).catch(()=>{});
    }
  },[pickedId]);
  useEffect(()=>{
    if(!open){setSources([]);setSelectedSource(null);setGameDisplayId('')}
  },[open]);

  if (!open) return null;
  const defaults=getShareDefaults();
  const isDefault=(Object.keys(defaults) as (keyof ShareDefaults)[]).every(key=>defaults[key]===quality[key]);
  const fallback=codecCaps&&videoCodec!=='auto'&&!codecCaps[videoCodec].selectable
    ?resolvePublishVideoCodec(videoCodec,codecCaps,e2eeActive).primary:undefined;
  const selectSource=(s:CaptureSourceItem|null)=>{
    setSelectedSource(s);setGameDisplayId('');
    if(s)setAudioMode(old=>s.kind==='window'&&old!=='none'?'window':'none');
  };
  const useGameDisplay = !!window.syncstageDesktop?.windowsDisplayCapture &&
    selectedSource?.kind === 'window' && !!gameDisplayId;
  const videoSource = useGameDisplay
    ? sources.find((s) => s.id === gameDisplayId && s.kind === 'screen')
    : selectedSource;
  const risk=isDesktop && videoSource ? captureRisk(videoSource.kind,audioMode) : '';

  const applyTransformPatch = (patch: Partial<ScreenTransformConfig>) => {
    const next = { ...transform, ...patch };
    setTransform(next);
    if (isScreenSharing) {
      onUpdateTransform(next);
    }
  };

  const handleStart = async () => {
    if(picking || busy || !livekitConnected || (isDesktop && !videoSource))return;
    if(risk && !confirmed){setConfirmed(true);return}
    setConfirmed(false);
    const id=session.current;
    setErrorMsg(null);
    startingItem.current=pickedId;
    setOperation('start');
    try {
      const res = await onStartShare({
        sourceId: isDesktop ? videoSource?.id ?? null : null,
        sourceName: videoSource?.name || '共享画面',
        audioWindowId: useGameDisplay && audioMode === 'window' ? selectedSource!.id : undefined,
        resolution,
        fps,
        maxBitrateKbps,
        contentHint,
        videoCodec,
        lowUplink:!!(canCompress && lowUplink),
        h264Relay:videoCodec==='h264' && canRelayAvc && avcRelay,
        audioMode,
        audioGain: screenAudioGain,
        audioMuted: screenAudioMuted,
        transform,
      });
      if(id!==session.current)return;
      if (!res.ok) {
        setErrorMsg(res.error || '启动投屏失败');
      } else {
        if (res.notice) onNotify?.(res.notice);
        onClose();
      }
    } catch (err) {
      if(id===session.current)setErrorMsg(err instanceof Error ? err.message : '启动投屏失败');
    } finally {
      startingItem.current=undefined;
      if(pickedId&&id!==session.current){
        void window.syncstageDesktop?.discardCaptureSource?.(pickedId).catch(()=>{});
      }
      setOperation(current=>current==='start'?null:current);
    }
  };

  const handleStop = async () => {
    if (operation==='stop') return;
    const id=++session.current;
    setOperation('stop');
    setErrorMsg(null);
    try {
      await onStopShare();
      if(id!==session.current)return;
      onClose();
    } catch (err) {
      if(id===session.current)setErrorMsg(err instanceof Error ? err.message : '停止投屏失败');
    } finally {
      setOperation(null);
    }
  };

  const display=useGameDisplay||selectedSource?.kind==='screen';
  const audioName=audioMode==='none'?'无声':audioMode==='window'?'窗口声音':'系统声音';
  const activePreset=PRESETS.find(p=>p.resolution===resolution&&p.fps===fps&&p.maxBitrateKbps===maxBitrateKbps&&p.contentHint===contentHint);
  return <section className="media-deck md-share" aria-label="投屏设置" data-room-modal={picking||(!isDesktop&&operation==='start')?'picker':undefined}>
    {isScreenSharing&&<div className="md-live">
            <p className="text-[11px] text-zinc-400 mt-0.5">
              {isScreenSharing && screenCaptureInfo
                ? `正在推送：${screenCaptureInfo.sourceName} (${screenCaptureInfo.width}×${screenCaptureInfo.height} @ ${screenCaptureInfo.fps}fps${screenCaptureInfo.codec ? ` · ${screenCaptureInfo.codec}` : ''})`
                : '选择共享画面后，可调整画质、裁剪和声音。'}
            </p>
            {isScreenSharing && (screenCaptureInfo?.encoder || screenCaptureInfo?.encodeMs != null || screenCaptureInfo?.sendDelayMs != null) && (
              <p className="text-xs text-zinc-400">
                {[screenCaptureInfo.encoder,
                  screenCaptureInfo.captureFps!=null && `采集 ${screenCaptureInfo.captureFps} → 编码 ${screenCaptureInfo.fps} fps`,
                  screenCaptureInfo.encodeMs != null && `每帧编码 ${screenCaptureInfo.encodeMs} ms`,
                  screenCaptureInfo.gpu3d!=null && `GPU 3D ${screenCaptureInfo.gpu3d}%`,
                  (screenCaptureInfo.gpuProtected || !!screenCaptureInfo.paceCap) && (screenCaptureInfo.paceCap ? `游戏保护 · ${screenCaptureInfo.paceCap} FPS`:'游戏保护 · 降低采集优先级'),
                  screenCaptureInfo.adaptiveVideo && (screenCaptureInfo.adaptiveVideo.preparing ? '正在切换分辨率' :
                    screenCaptureInfo.adaptiveVideo.cadence===12 ? '静态省流' :
                    screenCaptureInfo.adaptiveVideo.cadence===30 ? '细节优先' :
                    screenCaptureInfo.adaptiveVideo.baseHeight>screenCaptureInfo.height ? '动态分辨率' : '自适应画质'),
                  screenCaptureInfo.bweBps != null && `上行估计 ${(screenCaptureInfo.bweBps/1e6).toFixed(2)} Mbps`,
                  screenCaptureInfo.sendDelayMs != null && `本地排队 ${screenCaptureInfo.sendDelayMs} ms`,
                  screenCaptureInfo.targetBps && `${screenCaptureInfo.rateRejected?'固定':'动态'}目标 ${(screenCaptureInfo.targetBps/1e6).toFixed(2)} Mbps`,
                  screenCaptureInfo.encodedBps != null && `实际 ${(screenCaptureInfo.encodedBps/1e6).toFixed(2)} Mbps`].filter(Boolean).join(' · ')}
                {screenCaptureInfo.encoder === 'OpenH264' && ' · 当前使用 CPU 编码。可尝试自动优选后重新推流。'}
              </p>
            )}
            {isDesktop && fps === 60 && contentHint === 'motion' && !isScreenSharing && (
              <p className="text-xs text-zinc-400">游戏在前台时，自动暂停本机影院预览。</p>
            )}
            {isScreenSharing && screenCaptureInfo?.limitation === 'cpu' && (
              <p className="text-xs text-amber-300">编码受处理能力限制，可降低投屏分辨率。</p>
            )}
            {isScreenSharing && screenCaptureInfo?.limitation === 'bandwidth' && (
              <p className="text-xs text-amber-300">发送带宽受限，可降低投屏码率或分辨率。</p>
            )}
    </div>}
    <DeckTabs label="投屏选项" items={[[ 'source','画面来源'],['quality','画质'],['sound','声音'],['crop','裁剪']]}
      value={tab} change={setTab} disabled={busy||picking}/>
    <div hidden={tab!=='source'} className="md-content" key="source">
          {isDesktop ? (
            <CaptureSourcePicker selected={selectedSource} onSelect={selectSource} onPicking={setPicking}
              blocked={busy||picking} onCatalog={list=>{
                setSources(list);
                if(selectedSource && selectedSource.kind!=='picked'){
                  const updated=list.find(s=>s.id===selectedSource.id);
                  if(updated)setSelectedSource(updated);
                }
              }}/>
          ) : (
            <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3 text-xs text-zinc-400">
              点击「开始投屏」后在浏览器中选择窗口、标签页或屏幕。
            </div>
          )}
          {window.syncstageDesktop?.windowsDisplayCapture && selectedSource?.kind === 'window' && (
            <label className="block space-y-1 text-xs text-zinc-300">
              <span>游戏画面来源</span>
              <DeckSelect aria-label="游戏画面来源" value={gameDisplayId} onValue={next=> setGameDisplayId(next)}>
                <option value="">仅分享此窗口</option>
                {sources.filter((s) => s.kind === 'screen').map((s) => (
                  <option key={s.id} value={s.id}>游戏显示器（整屏） · {s.name}</option>
                ))}
              </DeckSelect>
              <span>玩高刷游戏时若窗口采集影响手感，可以选择游戏所在的显示器。窗口音频仍可单独采集。</span>
            </label>
          )}
    </div>
    {tab==='quality'&&<div className="md-content" key="quality">
            <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5 text-sky-400" />
              画质预设
              {!lowUplink&&!avcRelay&&<button type="button"
                disabled={isDefault} className="ml-auto text-[11px] font-normal text-sky-300 disabled:text-zinc-500"
                onClick={()=>{saveShareDefaults(quality);setQuality(getShareDefaults())}}>
                {isDefault?'已是默认画质':'设为默认画质'}
              </button>}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {PRESETS.map((p) => {
                const isSel =
                  resolution === p.resolution &&
                  fps === p.fps &&
                  maxBitrateKbps === p.maxBitrateKbps &&
                  contentHint === p.contentHint;
                return (
                  <button
                    key={p.id} aria-pressed={isSel}
                    type="button"
                    onClick={()=>patchQuality({resolution:p.resolution,fps:p.fps,
                      maxBitrateKbps:p.maxBitrateKbps,contentHint:p.contentHint})}
                    className="md-preset"
                  >
                    <div className="text-[11px] font-medium truncate">{p.label}</div>
                    <div className="text-[10px] text-zinc-400">{p.desc}</div>
                  </button>
                );
              })}
            </div>
      <details className="md-more"><summary>详细参数与编码器</summary>
            <label className="flex items-center justify-between text-[11px] text-zinc-400">
              画面类型
              <DeckSelect aria-label="画面类型" value={contentHint} onValue={next=>patchQuality({contentHint:next as ShareDefaults['contentHint']})}>
                <option value="motion">游戏与赛事</option>
                <option value="detail">文字与文档</option>
              </DeckSelect>
            </label>
            <div className="grid grid-cols-3 gap-2 text-[11px]">
              <div>
                <label className="block text-zinc-400 mb-1">分辨率</label>
                <DeckSelect aria-label="分辨率" value={resolution}
                  onValue={next=>patchQuality({resolution:next as ShareDefaults['resolution']})}>
                  {resolutions.map(r=><option key={r} value={r}>{r==='1440p'?'1440p (2K)':r}</option>)}
                </DeckSelect>
              </div>
              <div>
                <label className="block text-zinc-400 mb-1">帧率 (FPS)</label>
                <DeckSelect aria-label="帧率" value={fps}
                  onValue={next=>patchQuality({fps:Number(next) as ShareDefaults['fps']})}>
                  {frameRates.map(f=><option key={f} value={f}>{f} fps</option>)}
                </DeckSelect>
              </div>
              <div>
                <label className="block text-zinc-400 mb-1">码率上限</label>
                <DeckSelect aria-label="码率上限" value={maxBitrateKbps}
                  onValue={next=>patchQuality({maxBitrateKbps:Number(next)})}>
                  {bitrates.map(b=><option key={b} value={b}>{b/1000} Mbps</option>)}
                </DeckSelect>
              </div>
            </div>

            {/* 视频编码器选择（硬件能力自动探测 + LiveKit backupCodec 自动双轨兼容老设备） */}
            <div className="pt-1 border-t border-zinc-800/80 space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <label className="text-zinc-300 font-medium">视频编码器 (含 H.264 自动兼容备份)</label>
                {codecCaps && videoCodec !== 'auto' && (
                  <span
                    className={`text-[10px] font-medium ${
                      codecCaps[videoCodec].e2eeBlocked || !codecCaps[videoCodec].webrtcSend
                        ? 'text-rose-300'
                        : codecCaps[videoCodec].hardwareEncode
                        ? 'text-emerald-300'
                        : 'text-amber-300'
                    }`}
                  >
                    {codecCaps[videoCodec].badge}
                  </span>
                )}
              </div>
              <DeckSelect aria-label="视频编码" value={canCompress && lowUplink ? 'low-uplink' : videoCodec==='h264' && canRelayAvc && avcRelay ? 'avc-relay' : videoCodec}
                onValue={next=> {
                  setLowUplink(next==='low-uplink');
                  if(next==='low-uplink'){setAvcRelay(false);patchQuality({videoCodec:'auto'});return}
                  const relay=next==='avc-relay';
                  setAvcRelay(relay);
                  const v = (relay?'h264':next) as ScreenShareVideoCodec;
                  patchQuality({videoCodec:v});
                }}>
                <option value="h264">
                  H.264{codecCaps ? ` · ${codecCaps.h264.badge}` : ''}
                </option>
                {canCompress && <option value="low-uplink">低上行 · 智能编码（实验）</option>}
                {canRelayAvc && <option value="avc-relay">H.264 · 单次硬编转发（实验）</option>}
                <option value="h265" disabled={Boolean(codecCaps && !codecCaps.h265.selectable)}>
                  H.265 / HEVC（支持 E2EE）{codecCaps ? ` · ${codecCaps.h265.badge}` : ''}
                </option>
                <option value="av1" disabled={Boolean(codecCaps && !codecCaps.av1.selectable)}>
                  AV1（优先硬件编码）{codecCaps ? ` · ${codecCaps.av1.badge}` : ''}
                </option>
                <option value="auto">
                  {canCompress?'自动优选（按设备和网络选择）':'自动优选（公网优先 H.264，局域网优先硬编）'}
                </option>
                <option value="vp9" disabled={Boolean(codecCaps && !codecCaps.vp9.selectable)}>
                  VP9（备用开源编码）{codecCaps ? ` · ${codecCaps.vp9.badge}` : ''}
                </option>
              </DeckSelect>
              <p className="text-[10px] text-zinc-400 leading-relaxed">
                {fallback
                  ? `${codecs[videoCodec]} 在当前设备或房间不可用，本次将自动改用 ${fallback.toUpperCase()}。`
                  : canCompress && lowUplink
                  ? '优先单路上传，按成员能力选择 AV1、H.265 或 H.264。保持分辨率和帧率，带宽不足时降低码率。'
                  : videoCodec==='h264' && canRelayAvc && avcRelay
                  ? '只编码一次。允许协助的观众可转发加密画面，开播时有旧版成员会自动使用普通 H.264。'
                  : codecCaps && videoCodec !== 'auto'
                  ? codecCaps[videoCodec].note
                  : canCompress && videoCodec==='auto'
                  ? '按设备与上行选择编码，投屏中持续适配。GPU 持续繁忙时优先保护游戏。能力未知时使用普通 H.264。'
                  : '公网房优先使用兼容性更好的 H.264。局域网可在设备支持时自动使用 H.265 硬编。'}
              </p>
            </div>
      </details>
    </div>}
    {tab==='crop'&&<div className="md-content" key="crop">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                <Crop className="w-3.5 h-3.5 text-amber-400" />
                {isScreenSharing?'裁剪与比例 · 实时同步':'画面比例与裁剪'}
              </span>
              <button
                type="button"
                onClick={() => applyTransformPatch(DEFAULT_SCREEN_TRANSFORM)}
                className="inline-flex items-center gap-1 text-[10px] text-zinc-400 hover:text-white"
              >
                <RotateCcw className="w-3 h-3" /> 重置
              </button>
            </div>

            <div className="grid grid-cols-3 gap-1">
              {ASPECT_OPTIONS.map((opt) => (
                <button
                  key={opt.value} aria-pressed={transform.aspectMode===opt.value}
                  type="button"
                  onClick={() => applyTransformPatch({ aspectMode: opt.value })}
                  className="md-aspect"
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[10px] text-zinc-400">
              <label>
                裁上边 ({Math.round(transform.cropTop * 100)}%)
                <DeckRange label="裁上边"
                  min={0}
                  max={45}
                  value={Math.round(transform.cropTop * 100)}
                  onValue={v=> applyTransformPatch({ cropTop: v / 100 })}
                />
              </label>
              <label>
                裁下边 ({Math.round(transform.cropBottom * 100)}%)
                <DeckRange label="裁下边"
                  min={0}
                  max={45}
                  value={Math.round(transform.cropBottom * 100)}
                  onValue={v=> applyTransformPatch({ cropBottom: v / 100 })}
                />
              </label>
              <label>
                裁左边 ({Math.round(transform.cropLeft * 100)}%)
                <DeckRange label="裁左边"
                  min={0}
                  max={45}
                  value={Math.round(transform.cropLeft * 100)}
                  onValue={v=> applyTransformPatch({ cropLeft: v / 100 })}
                />
              </label>
              <label>
                裁右边 ({Math.round(transform.cropRight * 100)}%)
                <DeckRange label="裁右边"
                  min={0}
                  max={45}
                  value={Math.round(transform.cropRight * 100)}
                  onValue={v=> applyTransformPatch({ cropRight: v / 100 })}
                />
              </label>
            </div>
    </div>}
    {tab==='sound'&&<div className="md-content" key="sound">
      <h3><Volume2 size={16}/>投屏声音</h3>
      <div className="md-modes">
        {isDesktop&&<button type="button" disabled={selectedSource?.kind!=='window'} aria-pressed={audioMode==='window'}
          onClick={()=>setAudioMode('window')}>仅此窗口</button>}
        <button type="button" aria-pressed={audioMode==='system_no_self'||audioMode==='system'}
          onClick={()=>setAudioMode(isDesktop?'system_no_self':'system')}>{isDesktop?'系统声音':'标签页或系统声音'}</button>
        <button type="button" aria-pressed={audioMode==='none'} onClick={()=>setAudioMode('none')}>仅画面</button>
      </div>
      <p className="md-note">{audioMode==='window'?'采集所选应用的声音。':audioMode==='none'?'仅共享画面，不采集投屏音频。':
        isDesktop?'共享桌面音频，排除影院自身声音。选择具体应用后可只采集窗口声音。':'请在系统选择器中同时勾选共享声音。'}</p>
          {audioMode !== 'none' && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => onChangeScreenAudioMuted(!screenAudioMuted)}
                  className={`rounded-lg p-1.5 border ${
                    screenAudioMuted
                      ? 'border-rose-700 bg-rose-950/60 text-rose-300'
                      : 'border-zinc-700 bg-zinc-900 text-emerald-300'
                  }`}
                  title={screenAudioMuted ? '取消推流静音' : '推流音频静音'}
                >
                  {screenAudioMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                </button>
                <div className="flex-1">
                  <div className="flex justify-between text-[11px] text-zinc-400 mb-0.5">
                    <span>投屏增益</span>
                    <span className="font-mono text-zinc-200">
                      {screenAudioMuted ? '已静音' : `${Math.round(screenAudioGain * 100)}%`}
                    </span>
                  </div>
                  <DeckRange label="投屏增益"
                    min={0}
                    max={200}
                    value={Math.round(screenAudioGain * 100)}
                    onValue={v=> onChangeScreenAudioGain(v / 100)}
                  />
                </div>
              </div>

              {/* OBS 三段式实时电平条 */}
              <div className="h-2 w-full rounded-full bg-zinc-900 overflow-hidden border border-zinc-800">
                <div
                  className="h-full transition-all duration-75"
                  style={{
                    width: `${Math.round((screenAudioMuted ? 0 : screenAudioLevel) * 100)}%`,
                    background:
                      screenAudioLevel > 0.85
                        ? '#ef4444'
                        : screenAudioLevel > 0.6
                        ? '#facc15'
                        : '#10b981',
                  }}
                />
              </div>
            </div>
          )}
    </div>}
    <div className="md-summary">
      <Monitor size={16}/><div><strong>{videoSource?.name??(isDesktop?'请选择画面来源':'由浏览器选择画面')}</strong>
      <small>{resolution} · {fps} fps · {activePreset?'预设':'自定'} · {isDesktop&&!selectedSource?'先选择来源':screenAudioMuted?'静音':audioName}</small></div>
    </div>
    <p className="md-note">{stopShareKey} 停止投屏 · 通话麦克风独立控制</p>
    {risk&&<p className="md-caution" role="status">{confirmed?'请再次确认 · ':''}{risk}</p>}
    {!livekitConnected&&<p className="md-caution" role="status">{securityError||'等待实时音视频连接，连接后即可投屏。'}</p>}
    {errorMsg&&<p className="md-error" role="alert">{errorMsg}</p>}
    <div className="md-actions">
      {(isScreenSharing||preparingShare||operation==='start')&&<button type="button" disabled={operation==='stop'} onClick={handleStop}>
        <Square size={13}/>{operation==='stop'?'正在停止…':isScreenSharing?'停止投屏':'取消启动'}</button>}
      <button type="button" className="md-go" disabled={busy||picking||!livekitConnected||(isDesktop&&!videoSource)}
        data-cursor={!isDesktop||undefined} onClick={handleStart}>
        <Play size={15}/>{operation==='start'?'正在启动采集…':confirmed?'确认共享'+(display?'整屏':'所选范围'):display?'共享整个显示器':isScreenSharing?'切换并重新推流':'开始投屏'}
      </button>
    </div>
  </section>;
};
