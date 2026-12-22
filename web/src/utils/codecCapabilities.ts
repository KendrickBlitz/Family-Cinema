import { decoderSupported } from './webcodecsScreen';
import {
  supportsAV1,
  supportsH265,
  supportsVP9,
  type BackupVideoCodec,
  type VideoCodec,
} from 'livekit-client';
import type { ScreenShareVideoCodec } from '../types';

export type ConcreteShareCodec = 'h264' | 'h265' | 'av1' | 'vp9';

export interface VideoCodecCapability {
  codec: ConcreteShareCodec;
  webrtcSend: boolean;
  webrtcRecv: boolean;
  hardwareEncode: boolean;
  nativeEncode: boolean;
  webcodecsDecode: boolean;
  e2eeBlocked: boolean;
  selectable: boolean;
  badge: string;
  note: string;
}

export type CodecCapabilityMap = Record<ConcreteShareCodec, VideoCodecCapability>;

const MIME_MAP: Record<ConcreteShareCodec, string> = {
  h264: 'video/H264',
  h265: 'video/H265',
  av1: 'video/AV1',
  vp9: 'video/VP9',
};

function hasRtpCodec(kind: 'send' | 'recv', mime: string): boolean {
  try {
    const caps =
      kind === 'send'
        ? RTCRtpSender.getCapabilities?.('video')
        : RTCRtpReceiver.getCapabilities?.('video');
    if (!caps?.codecs) return false;
    const target = mime.toLowerCase();
    return caps.codecs.some((c) => (c.mimeType || '').toLowerCase() === target);
  } catch {
    return false;
  }
}

async function checkHardwareEncode(codec: ConcreteShareCodec): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.mediaCapabilities?.encodingInfo) {
    return false;
  }
  try {
    const info = await navigator.mediaCapabilities.encodingInfo({
      type: 'webrtc',
      video: {
        contentType: MIME_MAP[codec],
        width: 1920,
        height: 1080,
        bitrate: 6_000_000,
        framerate: 60,
      },
    });
    return Boolean(info.supported && info.powerEfficient);
  } catch {
    return false;
  }
}

const capsCache = new Map<boolean,{at:number;promise:Promise<CodecCapabilityMap>}>();

if(typeof window!=='undefined'&&window.addEventListener)
  window.addEventListener('syncstage-retest',()=>capsCache.clear());
export function probeVideoCodecCapabilities(
  e2eeActive: boolean
): Promise<CodecCapabilityMap> {
  const cached = capsCache.get(e2eeActive);
  if (cached && performance.now()-cached.at<60000) return cached.promise;
  const promise = probeVideoCodecCapabilitiesUncached(e2eeActive).catch(error=>{
    capsCache.delete(e2eeActive);
    throw error;
  });
  capsCache.set(e2eeActive, {at:performance.now(),promise});
  return promise;
}

async function probeVideoCodecCapabilitiesUncached(
  e2eeActive: boolean
): Promise<CodecCapabilityMap> {
  const codecs: ConcreteShareCodec[] = ['h264', 'h265', 'av1', 'vp9'];
  const [native, hevcDecode, av1Decode, avcDecode] = await Promise.all([
    window.syncstageDesktop?.probeHardwareCodecs?.().catch(() => null),
    decoderSupported('h265'), decoderSupported('av1'), decoderSupported('h264'),
  ]);
  const hwResults = await Promise.all(codecs.map((c) => checkHardwareEncode(c)));

  const out = {} as CodecCapabilityMap;
  codecs.forEach((codec, idx) => {
    const nativeEncode = Boolean(codec==='h264'?native?.h264 : codec === 'h265' ? native?.hevc : codec === 'av1' && native?.av1);
    const hw = hwResults[idx] || nativeEncode;
    const rtpSend = hasRtpCodec('send', MIME_MAP[codec]);
    const rtpRecv = hasRtpCodec('recv', MIME_MAP[codec]);

    let webrtcSend = rtpSend;
    if (codec === 'h265') webrtcSend = nativeEncode || (!window.syncstageDesktop?.startEncodedCapture && rtpSend && supportsH265());
    if (codec === 'av1') webrtcSend = nativeEncode || (rtpSend && supportsAV1());
    if (codec === 'vp9') webrtcSend = rtpSend && supportsVP9();
    if (codec === 'h264') webrtcSend = true;

    // The RTP compatibility path uses the LiveKit media worker. Native AV1 encrypts each access unit.
    const e2eeBlocked = codec === 'av1' && e2eeActive && !nativeEncode;
    const selectable = webrtcSend && !e2eeBlocked;

    let badge = '可用';
    let note = '';
    if (e2eeBlocked) {
      badge = '🔒 E2EE 暂不支持';
      note = '当前房间已启用帧级 E2EE，AV1 暂不支持帧级加密，请改用 H.265 或 H.264';
    } else if (!webrtcSend) {
      badge = '当前环境未启用';
      note =
        codec === 'h265'
          ? '当前浏览器/内核未开放 WebRTC H.265（请使用最新 SyncStage3D 桌面端）'
          : '当前浏览器不支持该 WebRTC 编码器';
    } else if (hw) {
      badge = '支持高能效编码';
      note = nativeEncode && codec!=='h264' ? 'GPU 硬件编码，支持端到端加密。桌面端可尝试独立硬解，解码失败时请求切换 H.264。' :
        codec === 'h265'
          ? 'GPU 硬件 HEVC 编码，支持 E2EE，自动附带 H.264 兼容备份轨'
          : codec === 'av1'
          ? 'GPU 硬件 AV1 编码，自动附带 H.264 兼容备份轨'
          : codec === 'h264'
          ? '运行时编码器信息可在投屏后查看'
          : '支持 GPU 硬件加速';
    } else {
      badge = '硬件加速未确认';
      note =
        codec === 'av1'
          ? '未检测到 AV1 硬件编码器（需 RTX 40+/Arc/RX7000+），使用软编在 1080p60 下可能掉帧'
          : codec === 'h265'
          ? '未检测到 H.265 硬件编码器，高分辨率下可能占用较高 CPU'
          : '实际编码方式取决于驱动和 WebRTC 协商';
    }

    out[codec] = {
      codec,
      webrtcSend,
      webrtcRecv: rtpRecv,
      hardwareEncode: hw, nativeEncode,
      webcodecsDecode: codec==='h264'?avcDecode : codec === 'h265' ? hevcDecode : codec === 'av1' && av1Decode,
      e2eeBlocked,
      selectable,
      badge,
      note,
    };
  });

  return out;
}

export function resolvePublishVideoCodec(
  requested: ScreenShareVideoCodec,
  caps: CodecCapabilityMap,
  e2eeActive: boolean,
  preferCompatible = false,
): {
  primary: VideoCodec;
  backup: BackupVideoCodec;
  fallbackNotice?: string;
} {
  if (requested === 'auto') {
    if (preferCompatible) return { primary: 'h264', backup: 'vp8' };
    // 仅当本机既支持 H.265 硬编又支持 H.265 接收（避免 WebView2 本机预览触发回退重连）时默认选 H.265，否则直连 H.264 秒开
    if (caps.h265.selectable && caps.h265.hardwareEncode && (caps.h265.nativeEncode ? caps.h265.webcodecsDecode : caps.h265.webrtcRecv)) {
      return { primary: 'h265', backup: 'h264' };
    }
    return { primary: 'h264', backup: 'vp8' };
  }

  if (requested === 'av1') {
    if (e2eeActive && caps.av1.e2eeBlocked) {
      const next: VideoCodec = caps.h265.selectable && caps.h265.hardwareEncode ? 'h265' : 'h264';
      return {
        primary: next,
        backup: next === 'h265' ? 'h264' : 'vp8',
        fallbackNotice: `E2EE 模式下 AV1 暂不支持帧级加密，已自动切换为 ${next.toUpperCase()}`,
      };
    }
    if (caps.av1.selectable) {
      return { primary: 'av1', backup: 'h264' };
    }
    return {
      primary: 'h264',
      backup: 'vp8',
      fallbackNotice: '当前设备不支持 WebRTC AV1 编码，已自动回退至 H.264',
    };
  }

  if (requested === 'h265') {
    if (caps.h265.selectable) {
      return { primary: 'h265', backup: 'h264' };
    }
    return {
      primary: 'h264',
      backup: 'vp8',
      fallbackNotice: '当前环境未启用 WebRTC H.265，已自动回退至 H.264',
    };
  }

  if (requested === 'vp9') {
    if (caps.vp9.selectable) {
      return { primary: 'vp9', backup: 'h264' };
    }
    return {
      primary: 'h264',
      backup: 'vp8',
      fallbackNotice: '当前环境不支持 VP9，已自动回退至 H.264',
    };
  }

  return { primary: 'h264', backup: 'vp8' };
}
