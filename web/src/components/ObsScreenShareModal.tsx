import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Monitor,
  AppWindow,
  RefreshCw,
  Volume2,
  VolumeX,
  Crop,
  Sliders,
  Play,
  Square,
  X,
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
  type CodecCapabilityMap,
} from '../utils/codecCapabilities';

interface ObsScreenShareModalProps {
  open: boolean;
  onClose: () => void;
  isScreenSharing: boolean;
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
    label: '🏆 1080p 60fps 赛事/游戏',
    desc: '8 Mbps · 流畅优先',
    resolution: '1080p',
    fps: 60,
    maxBitrateKbps: 8000,
    contentHint: 'motion',
  },
  {
    id: 'doc_1080_30',
    label: '📄 1080p 30fps 网页/文档',
    desc: '4 Mbps · 锐利文字优先',
    resolution: '1080p',
    fps: 30,
    maxBitrateKbps: 4000,
    contentHint: 'detail',
  },
  {
    id: 'ultra_1440_60',
    label: '✨ 2K 1440p 60fps 极清',
    desc: '12 Mbps · 局域网推荐',
    resolution: '1440p',
    fps: 60,
    maxBitrateKbps: 12000,
    contentHint: 'motion',
  },
  {
    id: 'eco_720_60',
    label: '🍃 720p 60fps 省流',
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

export const ObsScreenShareModal: React.FC<ObsScreenShareModalProps> = ({
  open,
  onClose,
  isScreenSharing,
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
  const [sourceFilter, setSourceFilter] = useState<'all' | 'screen' | 'window'>('all');
  const [loadingSources, setLoadingSources] = useState(false);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [gameDisplayId, setGameDisplayId] = useState('');
  const selectedSourceIdRef = useRef<string | null>(null);
  selectedSourceIdRef.current = selectedSourceId;

  const [resolution, setResolution] = useState<'720p' | '1080p' | '1440p'>('1080p');
  const [fps, setFps] = useState<15 | 30 | 60>(60);
  const [maxBitrateKbps, setMaxBitrateKbps] = useState<number>(8000);
  const [contentHint, setContentHint] = useState<'motion' | 'detail'>('motion');
  const [videoCodec, setVideoCodec] = useState<ScreenShareVideoCodec>(() => {
    const saved = localStorage.getItem('syncstage_share_codec') as ScreenShareVideoCodec | null;
    if (saved && ['auto', 'h264', 'h265', 'av1', 'vp9'].includes(saved)) return saved;
    return window.syncstageDesktop?.windowsDisplayCapture ? 'auto' : 'h264';
  });
  const [codecCaps, setCodecCaps] = useState<CodecCapabilityMap | null>(null);
  const [audioMode, setAudioMode] = useState<ScreenShareAudioMode>(() =>
    isDesktop ? 'system_no_self' : 'system'
  );

  const [transform, setTransform] = useState<ScreenTransformConfig>(currentTransform);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setTransform(currentTransform);
  }, [currentTransform, open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    probeVideoCodecCapabilities(e2eeActive).then((caps) => {
      if (!cancelled) setCodecCaps(caps);
    });
    return () => {
      cancelled = true;
    };
  }, [open, e2eeActive]);

  const loadSources = useCallback(async () => {
    if (!window.syncstageDesktop?.listCaptureSources) return;
    setLoadingSources(true);
    try {
      const list = await window.syncstageDesktop.listCaptureSources();
      setSources(list);
      const curSel = selectedSourceIdRef.current;
      if (curSel && !list.some((s) => s.id === curSel)) {
        setSelectedSourceId(null);
        setGameDisplayId('');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '无法读取可采集的屏幕或窗口列表');
    } finally {
      setLoadingSources(false);
    }
  }, []);

  useEffect(() => {
    if (open && isDesktop) {
      loadSources();
    }
  }, [open, isDesktop, loadSources]);

  if (!open) return null;

  const filteredSources =
    sourceFilter === 'all' ? sources : sources.filter((s) => s.kind === sourceFilter);
  const selectedSource = sources.find((s) => s.id === selectedSourceId) || null;
  const useGameDisplay = !!window.syncstageDesktop?.windowsDisplayCapture &&
    selectedSource?.kind === 'window' && !!gameDisplayId;
  const videoSource = useGameDisplay
    ? sources.find((s) => s.id === gameDisplayId && s.kind === 'screen')
    : selectedSource;

  const applyTransformPatch = (patch: Partial<ScreenTransformConfig>) => {
    const next = { ...transform, ...patch };
    setTransform(next);
    if (isScreenSharing) {
      onUpdateTransform(next);
    }
  };

  const handleStart = async () => {
    setErrorMsg(null);
    setBusy(true);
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
        audioMode,
        audioGain: screenAudioGain,
        audioMuted: screenAudioMuted,
        transform,
      });
      if (!res.ok) {
        setErrorMsg(res.error || '启动投屏失败');
      } else {
        if (res.notice) onNotify?.(res.notice);
        onClose();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '启动投屏失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 overflow-y-auto">
      <div className="w-full max-w-3xl rounded-2xl border border-zinc-700 bg-zinc-900 p-5 shadow-2xl space-y-4 my-auto">
        <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <Monitor className="w-4 h-4 text-purple-400" />
              投屏导播台（选窗 / 选屏 / 比例裁剪 / 混音推流）
            </h2>
            <p className="text-[11px] text-zinc-400 mt-0.5">
              {isScreenSharing && screenCaptureInfo
                ? `正在推送：${screenCaptureInfo.sourceName} (${screenCaptureInfo.width}×${screenCaptureInfo.height} @ ${screenCaptureInfo.fps}fps${screenCaptureInfo.codec ? ` · ${screenCaptureInfo.codec}` : ''})`
                : '自由选择单个窗口或整块显示器，实时调节 3D 银幕比例裁剪与推流音频增益'}
            </p>
            {isScreenSharing && (screenCaptureInfo?.encoder || screenCaptureInfo?.encodeMs != null) && (
              <p className="text-xs text-zinc-400">
                {[screenCaptureInfo.encoder, screenCaptureInfo.encodeMs != null && `每帧编码 ${screenCaptureInfo.encodeMs} ms`].filter(Boolean).join(' · ')}
                {screenCaptureInfo.encoder === 'OpenH264' && ' · 当前使用 CPU 编码。可尝试自动优选后重新推流。'}
              </p>
            )}
            {isDesktop && fps === 60 && contentHint === 'motion' && !isScreenSharing && (
              <p className="text-xs text-zinc-400">切回游戏时自动暂停本机影院预览，返回此窗口后恢复。</p>
            )}
            {isScreenSharing && screenCaptureInfo?.limitation === 'cpu' && (
              <p className="text-xs text-amber-300">编码受处理能力限制，可降低投屏分辨率。</p>
            )}
            {isScreenSharing && screenCaptureInfo?.limitation === 'bandwidth' && (
              <p className="text-xs text-amber-300">发送带宽受限，可降低投屏码率或分辨率。</p>
            )}
          </div>
          <button type="button" onClick={onClose} className="text-zinc-400 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 1. 采集源选择区（屏幕 / 应用窗口缩略图） */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs">
              <span className="font-semibold text-zinc-200 mr-1">1. 选择采集源</span>
              {isDesktop && (
                <>
                  <button
                    type="button"
                    onClick={() => setSourceFilter('all')}
                    className={`rounded-md px-2 py-0.5 text-[11px] ${
                      sourceFilter === 'all' ? 'bg-purple-600 text-white' : 'bg-zinc-800 text-zinc-400'
                    }`}
                  >
                    全部 ({sources.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSourceFilter('screen')}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] ${
                      sourceFilter === 'screen' ? 'bg-purple-600 text-white' : 'bg-zinc-800 text-zinc-400'
                    }`}
                  >
                    <Monitor className="w-3 h-3" /> 屏幕
                  </button>
                  <button
                    type="button"
                    onClick={() => setSourceFilter('window')}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] ${
                      sourceFilter === 'window' ? 'bg-purple-600 text-white' : 'bg-zinc-800 text-zinc-400'
                    }`}
                  >
                    <AppWindow className="w-3 h-3" /> 应用窗口
                  </button>
                </>
              )}
            </div>
            {isDesktop && (
              <button
                type="button"
                onClick={loadSources}
                disabled={loadingSources}
                className="inline-flex items-center gap-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 px-2.5 py-1 text-[11px] text-zinc-200"
              >
                <RefreshCw className={`w-3 h-3 ${loadingSources ? 'animate-spin' : ''}`} />
                刷新窗口列表
              </button>
            )}
          </div>

          {isDesktop ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-52 overflow-y-auto pr-1">
              {filteredSources.map((src) => {
                const active = src.id === selectedSourceId;
                return (
                  <button
                    key={src.id}
                    type="button"
                    onClick={() => {
                      setSelectedSourceId(src.id);
                      setGameDisplayId('');
                      // 选中应用窗口时默认切到「仅采集该窗口声音（零回环）」；选中整屏时默认切到「系统声音剔除本软件」
                      if (isDesktop && audioMode !== 'none') {
                        setAudioMode(src.kind === 'window' ? 'window' : 'system_no_self');
                      }
                    }}
                    className={`group rounded-xl border p-1.5 text-left transition ${
                      active
                        ? 'border-purple-500 bg-purple-950/40 ring-1 ring-purple-500/60'
                        : 'border-zinc-800 bg-zinc-950/70 hover:border-zinc-600'
                    }`}
                  >
                    <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-black mb-1.5">
                      <img
                        src={src.thumbnailDataUrl}
                        alt={src.name}
                        className="w-full h-full object-contain"
                      />
                      <span className="absolute top-1 left-1 rounded bg-black/75 px-1.5 py-0.5 text-[9px] text-zinc-200">
                        {src.kind === 'screen' ? '🖥️ 屏幕' : '🪟 窗口'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 min-w-0">
                      {src.appIconDataUrl && (
                        <img src={src.appIconDataUrl} alt="" className="w-3.5 h-3.5 shrink-0 rounded-sm" />
                      )}
                      <span className="truncate text-[11px] text-zinc-200" title={src.name}>
                        {src.name}
                      </span>
                    </div>
                  </button>
                );
              })}
              {!loadingSources && filteredSources.length === 0 && (
                <div className="col-span-full py-6 text-center text-xs text-zinc-500">
                  未检测到可采集的屏幕或窗口，请点击刷新
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3 text-xs text-zinc-400">
              当前为浏览器环境：点击下方「开始投屏」后，将弹出浏览器原生窗口/标签页/屏幕选择器；下方比例裁剪、码率预设与推流混音器同样全部生效。
            </div>
          )}
          {window.syncstageDesktop?.windowsDisplayCapture && selectedSource?.kind === 'window' && (
            <label className="block space-y-1 text-xs text-zinc-300">
              <span>游戏画面来源</span>
              <select value={gameDisplayId} onChange={(e) => setGameDisplayId(e.target.value)}
                className="block w-full rounded border border-zinc-700 bg-zinc-900 p-2">
                <option value="">仅分享此窗口</option>
                {sources.filter((s) => s.kind === 'screen').map((s) => (
                  <option key={s.id} value={s.id}>游戏显示器（整屏） · {s.name}</option>
                ))}
              </select>
              <span>玩高刷游戏时若窗口采集影响手感，可以选择游戏所在的显示器。窗口音频仍可单独采集。</span>
            </label>
          )}
          {(useGameDisplay || selectedSource?.kind === 'screen') && (
            <p className="text-xs text-amber-300" role="status">
              将共享整台显示器「{videoSource?.name ?? '已断开'}」。切出游戏后的桌面、通知和其他窗口也会被看见。
            </p>
          )}
        </div>

        {/* 2. OBS 画质预设 + 画面比例与四边裁剪 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {/* 左侧：编码预设与参数 */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3 space-y-2.5">
            <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5 text-sky-400" />
              2. 画质与编码预设
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {PRESETS.map((p) => {
                const isSel =
                  resolution === p.resolution &&
                  fps === p.fps &&
                  maxBitrateKbps === p.maxBitrateKbps;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setResolution(p.resolution);
                      setFps(p.fps);
                      setMaxBitrateKbps(p.maxBitrateKbps);
                      setContentHint(p.contentHint);
                    }}
                    className={`rounded-lg border p-2 text-left transition ${
                      isSel
                        ? 'border-sky-500 bg-sky-950/40 text-white'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700'
                    }`}
                  >
                    <div className="text-[11px] font-medium truncate">{p.label}</div>
                    <div className="text-[10px] text-zinc-400">{p.desc}</div>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-3 gap-2 text-[11px]">
              <div>
                <label className="block text-zinc-400 mb-1">分辨率</label>
                <select
                  value={resolution}
                  onChange={(e) => setResolution(e.target.value as '720p' | '1080p' | '1440p')}
                  className="w-full rounded bg-zinc-900 border border-zinc-700 px-1.5 py-1 text-white"
                >
                  <option value="720p">720p</option>
                  <option value="1080p">1080p</option>
                  <option value="1440p">1440p (2K)</option>
                </select>
              </div>
              <div>
                <label className="block text-zinc-400 mb-1">帧率 (FPS)</label>
                <select
                  value={fps}
                  onChange={(e) => setFps(Number(e.target.value) as 15 | 30 | 60)}
                  className="w-full rounded bg-zinc-900 border border-zinc-700 px-1.5 py-1 text-white"
                >
                  <option value={60}>60 fps</option>
                  <option value={30}>30 fps</option>
                  <option value={15}>15 fps</option>
                </select>
              </div>
              <div>
                <label className="block text-zinc-400 mb-1">码率上限</label>
                <select
                  value={maxBitrateKbps}
                  onChange={(e) => setMaxBitrateKbps(Number(e.target.value))}
                  className="w-full rounded bg-zinc-900 border border-zinc-700 px-1.5 py-1 text-white"
                >
                  <option value={2500}>2.5 Mbps</option>
                  <option value={4000}>4 Mbps</option>
                  <option value={6000}>6 Mbps</option>
                  <option value={8000}>8 Mbps</option>
                  <option value={12000}>12 Mbps</option>
                </select>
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
              <select
                value={videoCodec}
                onChange={(e) => {
                  const v = e.target.value as ScreenShareVideoCodec;
                  setVideoCodec(v);
                  try {
                    localStorage.setItem('syncstage_share_codec', v);
                  } catch {}
                }}
                className="w-full rounded bg-zinc-900 border border-zinc-700 px-2 py-1 text-[11px] text-white"
              >
                <option value="h264">
                  H.264（默认）{codecCaps ? ` · ${codecCaps.h264.badge}` : ''}
                </option>
                <option value="h265" disabled={Boolean(codecCaps && !codecCaps.h265.selectable)}>
                  H.265 / HEVC（省流 30% · 支持 E2EE）{codecCaps ? ` · ${codecCaps.h265.badge}` : ''}
                </option>
                <option value="av1" disabled={Boolean(codecCaps && !codecCaps.av1.selectable)}>
                  AV1（极省流 40% · 需40系/Arc硬编）{codecCaps ? ` · ${codecCaps.av1.badge}` : ''}
                </option>
                <option value="auto">
                  自动优选（公网优先 H.264，局域网优先硬编）
                </option>
                <option value="vp9" disabled={Boolean(codecCaps && !codecCaps.vp9.selectable)}>
                  VP9（备用开源编码）{codecCaps ? ` · ${codecCaps.vp9.badge}` : ''}
                </option>
              </select>
              <p className="text-[10px] text-zinc-400 leading-relaxed">
                {codecCaps && videoCodec !== 'auto'
                  ? codecCaps[videoCodec].note
                  : '公网房优先使用兼容性更好的 H.264。局域网可在设备支持时自动使用 H.265 硬编。'}
              </p>
            </div>
          </div>

          {/* 右侧：3D 银幕比例与四边裁剪（OBS Transform） */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                <Crop className="w-3.5 h-3.5 text-amber-400" />
                3. 画面比例与四边裁剪（实时同步 3D 银幕）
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
                  key={opt.value}
                  type="button"
                  onClick={() => applyTransformPatch({ aspectMode: opt.value })}
                  className={`rounded-md py-1 px-1.5 text-[10px] border transition ${
                    transform.aspectMode === opt.value
                      ? 'border-amber-500 bg-amber-950/50 text-amber-200 font-medium'
                      : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[10px] text-zinc-400">
              <label>
                裁上边 ({Math.round(transform.cropTop * 100)}%)
                <input
                  type="range"
                  min={0}
                  max={45}
                  value={Math.round(transform.cropTop * 100)}
                  onChange={(e) => applyTransformPatch({ cropTop: Number(e.target.value) / 100 })}
                  className="w-full"
                />
              </label>
              <label>
                裁下边 ({Math.round(transform.cropBottom * 100)}%)
                <input
                  type="range"
                  min={0}
                  max={45}
                  value={Math.round(transform.cropBottom * 100)}
                  onChange={(e) => applyTransformPatch({ cropBottom: Number(e.target.value) / 100 })}
                  className="w-full"
                />
              </label>
              <label>
                裁左边 ({Math.round(transform.cropLeft * 100)}%)
                <input
                  type="range"
                  min={0}
                  max={45}
                  value={Math.round(transform.cropLeft * 100)}
                  onChange={(e) => applyTransformPatch({ cropLeft: Number(e.target.value) / 100 })}
                  className="w-full"
                />
              </label>
              <label>
                裁右边 ({Math.round(transform.cropRight * 100)}%)
                <input
                  type="range"
                  min={0}
                  max={45}
                  value={Math.round(transform.cropRight * 100)}
                  onChange={(e) => applyTransformPatch({ cropRight: Number(e.target.value) / 100 })}
                  className="w-full"
                />
              </label>
            </div>
          </div>
        </div>

        {/* 4. OBS 风格推流前音频混音器（独立增益、静音与实时电平表） */}
        <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
              <Volume2 className="w-3.5 h-3.5 text-emerald-400" />
              4. 投屏桌面音频混音器（内置防爆音限幅）
            </span>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {isDesktop ? (
                <>
                  <button
                    type="button"
                    disabled={selectedSource?.kind !== 'window'}
                    onClick={() => setAudioMode('window')}
                    title={
                      selectedSource?.kind === 'window'
                        ? 'Windows WASAPI 进程级独占采音：仅采集该应用窗口的声音，彻底杜绝好友听到自己回声'
                        : '请先在上方选择一个具体的「应用窗口」以启用窗口独占采音'
                    }
                    className={`rounded-md px-2.5 py-1 border transition disabled:opacity-40 ${
                      audioMode === 'window'
                        ? 'border-emerald-500 bg-emerald-950/50 text-emerald-200 font-medium'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    🪟 仅采集该窗口声音（零回环）
                  </button>
                  <button
                    type="button"
                    onClick={() => setAudioMode('system_no_self')}
                    title="采集系统全部桌面声音，但自动剔除 SyncStage3D 自身语音与音效（共享整屏也绝无自声回环）"
                    className={`rounded-md px-2.5 py-1 border transition ${
                      audioMode === 'system_no_self'
                        ? 'border-sky-500 bg-sky-950/50 text-sky-200 font-medium'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    🖥️ 系统声音（剔除本软件防回声）
                  </button>
                  <button
                    type="button"
                    onClick={() => setAudioMode('none')}
                    className={`rounded-md px-2.5 py-1 border transition ${
                      audioMode === 'none'
                        ? 'border-zinc-500 bg-zinc-800 text-white'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-400'
                    }`}
                  >
                    🔇 仅画面无声
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setAudioMode('system')}
                    className={`rounded-md px-2.5 py-1 border ${
                      audioMode === 'system'
                        ? 'border-emerald-500 bg-emerald-950/50 text-emerald-200'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-400'
                    }`}
                  >
                    🔊 采集标签页/系统声音
                  </button>
                  <button
                    type="button"
                    onClick={() => setAudioMode('none')}
                    className={`rounded-md px-2.5 py-1 border ${
                      audioMode === 'none'
                        ? 'border-zinc-500 bg-zinc-800 text-white'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-400'
                    }`}
                  >
                    🔇 仅画面无声
                  </button>
                </>
              )}
            </div>
          </div>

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
                    <span>推流音量增益（可推高至 200%）</span>
                    <span className="font-mono text-zinc-200">
                      {screenAudioMuted ? '已静音' : `${Math.round(screenAudioGain * 100)}%`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={200}
                    value={Math.round(screenAudioGain * 100)}
                    onChange={(e) => onChangeScreenAudioGain(Number(e.target.value) / 100)}
                    className="w-full"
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
        </div>

        {!livekitConnected && (
          <div className="rounded-lg bg-amber-950/60 border border-amber-800 px-3 py-2 text-xs text-amber-200">
            提示：LiveKit 音视频服务当前尚未连上（如使用本机一键开服请确认 7880 端口已启动），连上后即可立即推流。
          </div>
        )}

        {errorMsg && (
          <div className="rounded-lg bg-rose-950/70 border border-rose-800 px-3 py-2 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}

        <div className="flex items-center justify-between pt-1">
          <div>
            {isScreenSharing && (
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setErrorMsg(null);
                  try {
                    await onStopShare();
                    onClose();
                  } catch (err) {
                    setErrorMsg(err instanceof Error ? err.message : '停止投屏失败');
                  } finally {
                    setBusy(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-700 hover:bg-rose-600 disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white"
              >
                <Square className="w-3.5 h-3.5 fill-current" /> 停止当前投屏
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl bg-zinc-800 hover:bg-zinc-700 px-4 py-2 text-xs text-zinc-200"
            >
              关闭
            </button>
            <button
              type="button"
              disabled={busy || !livekitConnected || (isDesktop && !videoSource)}
              onClick={handleStart}
              className="inline-flex items-center gap-1.5 rounded-xl bg-purple-600 hover:bg-purple-500 disabled:opacity-50 px-5 py-2 text-xs font-semibold text-white"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              {busy ? '正在启动采集...' : useGameDisplay || selectedSource?.kind === 'screen' ? '共享整台显示器' : isScreenSharing ? '切换并重新推流' : '开始投屏'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
