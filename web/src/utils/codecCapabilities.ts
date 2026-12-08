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
    return codec === 'h264';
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
    return codec === 'h264';
  }
}

export async function probeVideoCodecCapabilities(
  e2eeActive: boolean
): Promise<CodecCapabilityMap> {
  const codecs: ConcreteShareCodec[] = ['h264', 'h265', 'av1', 'vp9'];
  const hwResults = await Promise.all(codecs.map((c) => checkHardwareEncode(c)));

  const out = {} as CodecCapabilityMap;
  codecs.forEach((codec, idx) => {
    const hw = hwResults[idx];
    const rtpSend = hasRtpCodec('send', MIME_MAP[codec]);
    const rtpRecv = hasRtpCodec('recv', MIME_MAP[codec]);

    let webrtcSend = rtpSend;
    if (codec === 'h265') webrtcSend = rtpSend && supportsH265();
    if (codec === 'av1') webrtcSend = rtpSend && supportsAV1();
    if (codec === 'vp9') webrtcSend = rtpSend && supportsVP9();
    if (codec === 'h264') webrtcSend = true;

    // livekit-client 2.15.x 帧级 E2EE Worker 暂不支持 AV1，开启 E2EE 时自动拦截防报错
    const e2eeBlocked = codec === 'av1' && e2eeActive;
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
      badge = '⚡ GPU 硬编就绪';
      note =
        codec === 'h265'
          ? 'GPU 硬件 HEVC 编码，比 H.264 省流约 30% 且支持 E2EE，自动附带 H.264 兼容备份轨'
          : codec === 'av1'
          ? 'GPU 硬件 AV1 编码，比 H.264 省流约 40%，自动附带 H.264 兼容备份轨'
          : codec === 'h264'
          ? '全平台硬编/硬解最稳，60fps 极低延迟'
          : '支持 GPU 硬件加速';
    } else {
      badge = '⚠️ 仅 CPU 软编';
      note =
        codec === 'av1'
          ? '未检测到 AV1 硬件编码器（需 RTX 40+/Arc/RX7000+），使用软编在 1080p60 下可能掉帧'
          : codec === 'h265'
          ? '未检测到 H.265 硬件编码器，高分辨率下可能占用较高 CPU'
          : '使用软件编码兜底';
    }

    out[codec] = {
      codec,
      webrtcSend,
      webrtcRecv: rtpRecv,
      hardwareEncode: hw,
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
  e2eeActive: boolean
): {
  primary: VideoCodec;
  backup: BackupVideoCodec;
  fallbackNotice?: string;
} {
  if (requested === 'auto') {
    if (caps.h265.selectable && caps.h265.hardwareEncode) {
      return { primary: 'h265', backup: 'h264' };
    }
    return { primary: 'h264', backup: 'vp8' };
  }

  if (requested === 'av1') {
    if (e2eeActive) {
      const next: VideoCodec = caps.h265.selectable && caps.h265.hardwareEncode ? 'h265' : 'h264';
      return {
        primary: next,
        backup: next === 'h265' ? 'h264' : 'vp8',
        fallbackNotice: `E2EE 模式下 AV1 暂不支持帧级加密，已自动切换为 ${next.toUpperCase()} 硬编`,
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
