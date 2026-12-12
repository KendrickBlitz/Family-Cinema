import React, { useEffect, useRef, useState } from 'react';
import {
  MessageSquare,
  Mic,
  MicOff,
  Music2,
  Armchair,
  Send,
  Upload,
  Volume2,
  VolumeX,
  Flag,
  ChevronRight,
  UserMinus,
  MonitorUp,
  Radio,
  Lock,
  Trash2,
} from 'lucide-react';
import type { Socket } from 'socket.io-client';
import type { NativeDanmakuControls } from '../hooks/useLiveDanmaku';
import { DanmakuPanel } from './DanmakuPanel';
import type { FavoriteTeam } from '../utils/favoriteTeams';
import { THEATER_REACTION_SHORTCUTS } from '../types';
import type {
  AuthUser,
  ChatMessageItem,
  DenoiseMode,
  RoomStateSnapshot,
  SoundCategory,
  SoundItem,
  TheaterReactionType,
} from '../types';
import {
  arrayBufferToBase64,
  encryptBinaryBuffer,
  encryptJsonPayload,
} from '../utils/e2eeCrypto';

interface SideInteractionDockProps {
  collapsed: boolean;
  currentTeam?: FavoriteTeam;
  onOpenTeamPicker: () => void;
  showAvatarNames: boolean;
  onToggleAvatarNames: (show: boolean) => void;
  serverUrl: string;
  token: string;
  e2eePassphrase: string;
  user: AuthUser;
  socket: Socket | null;
  roomState: RoomStateSnapshot | null;
  messages: ChatMessageItem[];
  sounds: SoundItem[];
  danmakuEnabled: boolean;
  nativeDanmaku: NativeDanmakuControls;
  onToggleDanmaku: (v: boolean) => void;
  voiceConnected: boolean;
  voiceConnectionError: string;
  onRetryVoiceConnection: () => void;
  micEnabled: boolean;
  micArmed: boolean;
  pttMode: boolean;
  pttKey: string;
  deafened: boolean;
  onToggleDeafen: () => void;
  onVoiceSettings: () => void;
  onToggleMic: () => void;
  denoiseMode: DenoiseMode;
  denoiseStatus: string;
  onSwitchDenoise: (m: DenoiseMode) => void;
  activeSpeakers: string[];
  mediaParticipants: string[];
  spatialAudioEnabled: boolean;
  onToggleSpatialAudio: (v: boolean) => void;
  cinemaAudioEnabled: boolean;
  onToggleCinemaAudio: (v: boolean) => void;
  autoDucking: boolean;
  onToggleAutoDucking: (v: boolean) => void;
  memberVolumes: Record<string, number>;
  onChangeMemberVolume: (userId: string, vol: number) => void;
  primaryVolume: number;
  onChangePrimaryVolume: (v: number) => void;
  secondaryVolume: number;
  onChangeSecondaryVolume: (v: number) => void;
  masterVoiceVolume: number;
  onChangeMasterVoiceVolume: (v: number) => void;
  sfxVolume: number;
  onChangeSfxVolume: (v: number) => void;
}

export const SideInteractionDock: React.FC<SideInteractionDockProps> = ({
  collapsed,
  currentTeam,
  onOpenTeamPicker,
  showAvatarNames,
  onToggleAvatarNames,
  serverUrl,
  token,
  e2eePassphrase,
  user,
  socket,
  roomState,
  messages,
  sounds,
  danmakuEnabled,
  nativeDanmaku,
  onToggleDanmaku,
  voiceConnected,
  voiceConnectionError,
  onRetryVoiceConnection,
  micEnabled,
  micArmed,
  pttMode,
  pttKey,
  deafened,
  onToggleDeafen,
  onVoiceSettings,
  onToggleMic,
  denoiseMode,
  denoiseStatus,
  onSwitchDenoise,
  activeSpeakers,
  mediaParticipants,
  spatialAudioEnabled,
  onToggleSpatialAudio,
  cinemaAudioEnabled,
  onToggleCinemaAudio,
  autoDucking,
  onToggleAutoDucking,
  memberVolumes,
  onChangeMemberVolume,
  primaryVolume,
  onChangePrimaryVolume,
  secondaryVolume,
  onChangeSecondaryVolume,
  masterVoiceVolume,
  onChangeMasterVoiceVolume,
  sfxVolume,
  onChangeSfxVolume,
}) => {
  const [activeTab, setActiveTab] = useState<'chat' | 'voice' | 'sfx' | 'seats'>('chat');
  const [chatText, setChatText] = useState('');
  const [sendAsDanmaku, setSendAsDanmaku] = useState(true);
  const [danmakuColor, setDanmakuColor] = useState('#ffffff');

  const [sfxFilter, setSfxFilter] = useState<'all' | SoundCategory>('all');
  const [uploadName, setUploadName] = useState('');
  const [uploadCategory, setUploadCategory] = useState<SoundCategory>('meme');
  const [uploadEmoji, setUploadEmoji] = useState('🔊');
  const [uploading, setUploading] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingSoundId, setDeletingSoundId] = useState<string | null>(null);
  const [sfxNotice, setSfxNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const confirmDeleteTimerRef = useRef<number | null>(null);
  const sfxNoticeTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastNonZeroSfxRef = useRef<number>(0.35);
  if (sfxVolume > 0) lastNonZeroSfxRef.current = sfxVolume;

  useEffect(() => {
    return () => {
      if (confirmDeleteTimerRef.current) window.clearTimeout(confirmDeleteTimerRef.current);
      if (sfxNoticeTimerRef.current) window.clearTimeout(sfxNoticeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (activeTab !== 'sfx') {
      setConfirmDeleteId(null);
    }
  }, [activeTab]);

  const showSfxNotice = (type: 'ok' | 'err', text: string) => {
    setSfxNotice({ type, text });
    if (sfxNoticeTimerRef.current) window.clearTimeout(sfxNoticeTimerRef.current);
    sfxNoticeTimerRef.current = window.setTimeout(() => {
      setSfxNotice(null);
      sfxNoticeTimerRef.current = null;
    }, 3500);
  };

  const [recordingClip, setRecordingClip] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const clipChunksRef = useRef<BlobPart[]>([]);
  const clipTimerRef = useRef<number | null>(null);
  const clipPressedRef = useRef(false);
  const clipStartingRef = useRef(false);
  const clipAbortedRef = useRef(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      clipPressedRef.current = false;
      clipAbortedRef.current = true;
      if (clipTimerRef.current) {
        window.clearTimeout(clipTimerRef.current);
        clipTimerRef.current = null;
      }
      if (mediaRecorderRef.current?.state === 'recording') {
        try { mediaRecorderRef.current.stop(); } catch {}
      }
    };
  }, []);

  useEffect(() => {
    if (activeTab === 'chat') {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages.length, activeTab]);

  // 聊天与弹幕发送（开启 E2EE 时在本地加密为 AES-256-GCM 密文信封，服务器内存零明文）
  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = chatText.trim();
    if (!trimmed || !socket) return;

    try {
      if (e2eePassphrase) {
        const encryptedChatEnvelope = await encryptJsonPayload(e2eePassphrase, {
          text: trimmed,
          color: danmakuColor,
        });
        socket.emit('chat:send', {
          text: '',
          danmaku: sendAsDanmaku,
          encryptedChatEnvelope,
        });
      } else {
        socket.emit('chat:send', {
          text: trimmed,
          danmaku: sendAsDanmaku,
          color: danmakuColor,
        });
      }
      setChatText('');
    } catch {}
  };

  // 自定义音效与 BGM 上传（开启 E2EE 时在本地加密音频二进制与名称元数据后再上传 .enc 密文块，云盘零明文）
  const handleUploadSound = async (e: React.FormEvent) => {
    e.preventDefault();
    const file = fileInputRef.current?.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const cleanName = uploadName.trim() || file.name.replace(/\.[^.]+$/, '');
      const form = new FormData();

      if (e2eePassphrase) {
        const rawBuf = await file.arrayBuffer();
        const cipherBuf = await encryptBinaryBuffer(e2eePassphrase, rawBuf);
        const encryptedMeta = await encryptJsonPayload(e2eePassphrase, {
          name: cleanName,
          emoji: uploadEmoji,
          mimeType: file.type || 'audio/mpeg',
        });
        form.append('encrypted', 'true');
        form.append('encryptedMeta', encryptedMeta);
        form.append('mimeType', file.type || 'audio/mpeg');
        form.append('category', uploadCategory);
        form.append('file', new Blob([cipherBuf], { type: 'application/octet-stream' }), 'cipher.enc');
      } else {
        form.append('encrypted', 'false');
        form.append('name', cleanName);
        form.append('category', uploadCategory);
        form.append('emoji', uploadEmoji);
        form.append('file', file);
      }

      const res = await fetch(`${serverUrl}/api/sounds/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        showSfxNotice('err', errData?.error || '音频上传失败，请检查文件格式或大小');
        return;
      }
      setUploadName('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      showSfxNotice('ok', `已上传自定义音效「${cleanName}」`);
    } catch {
      showSfxNotice('err', '网络异常，上传自定义音效失败');
    } finally {
      setUploading(false);
    }
  };

  // 删除已上传的自定义音效（二次点击确认防误触）
  const handleDeleteSound = async (s: SoundItem) => {
    if (deletingSoundId) return;
    if (confirmDeleteId !== s.id) {
      setConfirmDeleteId(s.id);
      if (confirmDeleteTimerRef.current) window.clearTimeout(confirmDeleteTimerRef.current);
      confirmDeleteTimerRef.current = window.setTimeout(() => {
        setConfirmDeleteId((cur) => (cur === s.id ? null : cur));
        confirmDeleteTimerRef.current = null;
      }, 4000);
      return;
    }

    if (confirmDeleteTimerRef.current) {
      window.clearTimeout(confirmDeleteTimerRef.current);
      confirmDeleteTimerRef.current = null;
    }
    setConfirmDeleteId(null);
    setDeletingSoundId(s.id);
    try {
      const res = await fetch(`${serverUrl}/api/sounds/${encodeURIComponent(s.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        showSfxNotice('err', errData?.error || '删除自定义音效失败');
        return;
      }
      showSfxNotice('ok', `已删除自定义音效「${s.name}」`);
    } catch {
      showSfxNotice('err', '网络异常，删除自定义音效失败');
    } finally {
      setDeletingSoundId(null);
    }
  };

  // 5 秒座位语音喊话（零磁盘落盘！本地直接 AES-256-GCM 加密后通过内存广播）
  const startVoiceClipRecord = async () => {
    if (clipStartingRef.current || mediaRecorderRef.current?.state === 'recording') return;
    clipPressedRef.current = true;
    clipAbortedRef.current = false;
    clipStartingRef.current = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!clipPressedRef.current || clipAbortedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const recorder = new MediaRecorder(stream, { audioBitsPerSecond: 32000 });
      clipChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) clipChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (mediaRecorderRef.current === recorder) {
          mediaRecorderRef.current = null;
        }
        if (clipAbortedRef.current) return;
        try {
          const blob = new Blob(clipChunksRef.current, { type: 'audio/webm' });
          if (blob.size < 200 || !socket) return;
          const rawBuf = await blob.arrayBuffer();

          if (e2eePassphrase) {
            const cipherBuf = await encryptBinaryBuffer(e2eePassphrase, rawBuf);
            socket.emit('theater:voice_clip_relay', {
              encryptedAudioB64: arrayBufferToBase64(cipherBuf),
              mimeType: 'audio/webm',
            });
          } else {
            socket.emit('theater:voice_clip_relay', {
              plainAudioB64: arrayBufferToBase64(rawBuf),
              mimeType: 'audio/webm',
            });
          }
        } catch {}
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecordingClip(true);
      if (clipTimerRef.current) window.clearTimeout(clipTimerRef.current);
      clipTimerRef.current = window.setTimeout(() => {
        clipPressedRef.current = false;
        if (mediaRecorderRef.current?.state === 'recording') {
          mediaRecorderRef.current.stop();
        }
        setRecordingClip(false);
        clipTimerRef.current = null;
      }, 5000);
    } catch {
      clipPressedRef.current = false;
      setRecordingClip(false);
    } finally {
      clipStartingRef.current = false;
    }
  };

  const stopVoiceClipRecord = () => {
    clipPressedRef.current = false;
    if (clipTimerRef.current) {
      window.clearTimeout(clipTimerRef.current);
      clipTimerRef.current = null;
    }
    if (mediaRecorderRef.current?.state === 'recording') {
      mediaRecorderRef.current.stop();
    }
    setRecordingClip(false);
  };

  const members = roomState?.members || [];
  const filteredSounds =
    sfxFilter === 'all' ? sounds : sounds.filter((s) => s.category === sfxFilter);

  const triggerReaction = (type: TheaterReactionType) => {
    socket?.emit('theater:react', { type });
  };

  return (
    <aside id="room-side-panel" aria-label="房间侧栏" hidden={collapsed}
      className={collapsed ? 'hidden' : 'absolute inset-y-0 right-0 z-30 flex h-full w-full max-w-sm shrink-0 flex-col border-l border-zinc-800/90 bg-zinc-950 md:relative md:w-88 lg:w-96'}>
      <div className="grid grid-cols-4 border-b border-zinc-800 text-xs font-medium">
        <button
          type="button"
          onClick={() => setActiveTab('chat')}
          className={`flex items-center justify-center gap-1 py-2.5 border-b-2 transition ${
            activeTab === 'chat'
              ? 'border-sky-500 text-white'
              : 'border-transparent text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5" /> 弹幕
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('voice')}
          className={`flex items-center justify-center gap-1 py-2.5 border-b-2 transition ${
            activeTab === 'voice'
              ? 'border-emerald-500 text-white'
              : 'border-transparent text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Mic className="w-3.5 h-3.5" /> 语音 ({members.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('sfx')}
          className={`flex items-center justify-center gap-1 py-2.5 border-b-2 transition ${
            activeTab === 'sfx'
              ? 'border-amber-500 text-white'
              : 'border-transparent text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Music2 className="w-3.5 h-3.5" /> 道具音效
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('seats')}
          className={`flex items-center justify-center gap-1 py-2.5 border-b-2 transition ${
            activeTab === 'seats'
              ? 'border-purple-500 text-white'
              : 'border-transparent text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Armchair className="w-3.5 h-3.5" /> 选座
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        {activeTab === 'chat' && (
          <div className="flex flex-col h-full">
            <div className="flex items-center justify-between rounded-xl bg-zinc-900/90 border border-zinc-800 px-3 py-2 mb-2 text-xs">
              <label className="flex items-center gap-1.5 text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={danmakuEnabled}
                  onChange={(e) => onToggleDanmaku(e.target.checked)}
                />
                显示悬浮弹幕
              </label>
              <DanmakuPanel enabled={danmakuEnabled} onToggle={onToggleDanmaku} />
            </div>

            {nativeDanmaku.available && <NativeDanmakuSettings controls={nativeDanmaku} />}

            <div className="grid grid-cols-5 gap-1 mb-2">
              {(
                [
                  ['cheer', '🎉 欢呼'],
                  ['oooh', '😱 惊呼'],
                  ['clap', '👏 鼓掌'],
                  ['nooo', '🍅 嘘声'],
                  ['fireworks', '🎆 烟花'],
                ] as Array<[TheaterReactionType, string]>
              ).map(([t, label]) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => triggerReaction(t)}
                  className="rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 py-1.5 text-[11px] text-zinc-200 transition"
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto space-y-2 pr-1">
              {messages.length === 0 ? (
                <p className="text-xs text-zinc-500 text-center py-8">
                  {e2eePassphrase
                    ? '🔒 端到端加密聊天已就绪，云端服务器无法窥探任何发言与弹幕'
                    : '放映厅已就绪，发条弹幕打个招呼吧！'}
                </p>
              ) : (
                messages.map((m) => (
                  <div key={m.id} className="rounded-xl bg-zinc-900/75 px-3 py-2 text-xs">
                    <div className="flex items-center justify-between mb-0.5">
                      <span
                        className={`font-semibold ${
                          m.role === 'host' ? 'text-amber-400' : 'text-sky-400'
                        }`}
                      >
                        {m.role === 'host' ? '👑 ' : ''}
                        {m.nickname}
                      </span>
                      <span className="text-[10px] text-zinc-500">
                        {new Date(m.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    <p className="text-zinc-100 break-words">{m.text}</p>
                  </div>
                ))
              )}
              <div ref={chatEndRef} />
            </div>

            <form onSubmit={handleSendChat} className="mt-2 pt-2 border-t border-zinc-800 space-y-2">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sendAsDanmaku}
                    onChange={(e) => setSendAsDanmaku(e.target.checked)}
                  />
                  同步飘过巨幕弹幕
                </label>
                <div className="flex items-center gap-1">
                  {['#ffffff', '#38bdf8', '#facc15', '#4ade80', '#fb7185'].map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setDanmakuColor(c)}
                      style={{ backgroundColor: c }}
                      className={`w-4 h-4 rounded-full border ${
                        danmakuColor === c ? 'border-white scale-125' : 'border-transparent'
                      }`}
                    />
                  ))}
                </div>
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  maxLength={200}
                  value={chatText}
                  onChange={(e) => setChatText(e.target.value)}
                  placeholder={e2eePassphrase ? '发送端到端加密聊天/弹幕...' : '发送聊天或弹幕...'}
                  className="flex-1 rounded-xl bg-zinc-900 border border-zinc-700 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
                />
                <button
                  type="submit"
                  className="rounded-xl bg-sky-600 hover:bg-sky-500 px-3 py-2 text-white"
                >
                  <Send className="w-4 h-4" />
                </button>
              </div>
            </form>
          </div>
        )}

        {activeTab === 'voice' && (
          <div className="space-y-3 text-xs">
            <div className="rounded-xl bg-zinc-900 border border-zinc-800 p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-zinc-400">
                  {voiceConnected
                    ? e2eePassphrase
                      ? '🔒 LiveKit 帧级 E2EE 已连接'
                      : '🟢 LiveKit 已连接'
                    : voiceConnectionError ? '🔴 ' + voiceConnectionError : '🟡 连接中...'}
                </span>
                <span className="text-[11px] text-emerald-400">{denoiseStatus}</span>
              </div>
              {voiceConnectionError && !voiceConnected && (
                <button type="button" onClick={onRetryVoiceConnection} className="text-cyan-300 hover:text-cyan-100">
                  重新连接实时音视频
                </button>
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={onToggleMic}
                  disabled={pttMode || deafened}
                  aria-pressed={micArmed && !deafened}
                  className={`flex items-center justify-center gap-1.5 rounded-xl py-2.5 font-semibold transition ${
                    micEnabled
                      ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                      : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200'
                  }`}
                >
                  {micEnabled ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
                  {deafened ? '麦克风已关闭' : micEnabled ? '正在发话' : pttMode
                    ? `按住 ${pttKey} 说话` : micArmed ? '麦克风待命 · 点击关闭' : '点击开麦'}
                </button>

                <button
                  type="button"
                  onPointerDown={startVoiceClipRecord}
                  onPointerUp={stopVoiceClipRecord}
                  onPointerLeave={stopVoiceClipRecord}
                  onPointerCancel={stopVoiceClipRecord}
                  className={`flex items-center justify-center gap-1 rounded-xl py-2.5 font-semibold transition touch-none select-none ${
                    recordingClip
                      ? 'bg-rose-600 text-white animate-pulse'
                      : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200'
                  }`}
                >
                  <Radio className="w-4 h-4" />
                  {recordingClip ? '松开加密发送...' : '按住录 5s 喊话 (零落盘)'}
                </button>
              </div>

              <div>
                <div className="mb-3 grid grid-cols-2 gap-2">
                  <button type="button" aria-pressed={deafened} onClick={onToggleDeafen}
                    className={`rounded-lg py-2 ${deafened ? 'bg-amber-900 text-amber-100' : 'bg-zinc-800'}`}>
                    {deafened ? '恢复通话' : '暂停通话'}
                  </button>
                  <button type="button" onClick={onVoiceSettings} className="rounded-lg bg-zinc-800 py-2">
                    语音设置
                  </button>
                </div>
                <label className="block text-zinc-400 mb-1">实时语音降噪引擎</label>
                <select
                  value={denoiseMode}
                  onChange={(e) => onSwitchDenoise(e.target.value as DenoiseMode)}
                  className="w-full rounded-lg bg-zinc-950 border border-zinc-700 px-2.5 py-1.5 text-zinc-100"
                >
                  <option value="rnnoise">RNNoise 深度降噪</option>
                  <option value="browser">🎙️ 浏览器标准降噪</option>
                  <option value="off">🎵 原声直通</option>
                </select>
              </div>

              <div className="flex flex-col gap-2 pt-1">
                <label className="flex items-center justify-between gap-3 rounded-lg bg-zinc-950/70 border border-zinc-800 px-2.5 py-2 text-zinc-200 cursor-pointer">
                  <span>
                    <span className="block font-medium">空间语音</span>
                    <span id="voice-mode-description" className="block mt-1 text-[11px] text-zinc-400">
                      {spatialAudioEnabled
                        ? '已开启 · 好友声音随座位方向和距离变化'
                        : '普通语音 · 好友声音居中，音量不随座位变化'}
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label="空间语音"
                    aria-describedby="voice-mode-description"
                    checked={spatialAudioEnabled}
                    onChange={(e) => onToggleSpatialAudio(e.target.checked)}
                  />
                </label>
                <div className="rounded-lg bg-zinc-950/70 border border-zinc-800 px-2.5 py-2 space-y-1">
                  <label className="flex items-center justify-between text-zinc-200 cursor-pointer font-medium">
                    <span>🎬 拟真影院环绕声效（四周固定音响）</span>
                    <input
                      type="checkbox"
                      checked={cinemaAudioEnabled}
                      onChange={(e) => onToggleCinemaAudio(e.target.checked)}
                    />
                  </label>
                  <p className="text-[10px] text-zinc-400 leading-relaxed">
                    {cinemaAudioEnabled
                      ? '已开启：巨幕/投屏声音由影院四周 5 只固定音箱发出，声场随你的座位方位真实微变。'
                      : '已关闭（正常看视频音效）：画面/投屏声音采用标准平衡立体声直通，无混响音染。'}
                  </p>
                </div>
                <label className="flex items-center justify-between text-zinc-300 cursor-pointer">
                  <span>🔉 有人说话自动压低巨幕音量 (Auto-Ducking)</span>
                  <input
                    type="checkbox"
                    checked={autoDucking}
                    onChange={(e) => onToggleAutoDucking(e.target.checked)}
                  />
                </label>
              </div>
            </div>

            <div className="rounded-xl bg-zinc-900 border border-zinc-800 p-3 space-y-2">
              <span className="font-semibold text-zinc-200 flex items-center gap-1">
                <Volume2 className="w-3.5 h-3.5 text-sky-400" /> 本地四路独立混音台
              </span>
              <div className="space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between">
                  <span className="text-zinc-400">主巨幕 / 投屏音量</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={primaryVolume}
                    onChange={(e) => onChangePrimaryVolume(Number(e.target.value))}
                    className="w-36"
                  />
                </div>
                {roomState?.secondaryStream && (
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">副路解说音轨音量</span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.02}
                      value={secondaryVolume}
                      onChange={(e) => onChangeSecondaryVolume(Number(e.target.value))}
                      className="w-36"
                    />
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <span className="text-zinc-400">好友语音总音量</span>
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.05}
                    value={masterVoiceVolume}
                    onChange={(e) => onChangeMasterVoiceVolume(Number(e.target.value))}
                    className="w-36"
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-zinc-400">幽默道具 & BGM 音量</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={sfxVolume}
                    onChange={(e) => onChangeSfxVolume(Number(e.target.value))}
                    className="w-36"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <span className="font-semibold text-zinc-300 block">在场好友 ({members.length})</span>
              {members.map((m) => {
                const speaking = activeSpeakers.includes(m.userId);
                return (
                  <div
                    key={m.userId}
                    className={`rounded-xl border p-2.5 transition ${
                      speaking
                        ? 'bg-emerald-950/40 border-emerald-500/80'
                        : 'bg-zinc-900/80 border-zinc-800'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5">
                        <span
                          style={{ backgroundColor: m.avatar.jacketColor }}
                          className={`w-3 h-3 rounded-full ${
                            speaking ? 'ring-2 ring-emerald-400' : ''
                          }`}
                        />
                        <span className="font-semibold text-white">
                          {m.nickname} {m.userId === user.userId ? '(我)' : ''}
                        </span>
                        <span className="text-[10px] text-zinc-400">
                          {m.isLan ? '🏠内网' : '🌐外网'} · {m.seatId ? `${m.seatId}座` : '未入座'}
                        </span>
                        {voiceConnected && m.userId !== user.userId && !mediaParticipants.includes(m.userId) && (
                          <span className="text-[10px] text-amber-300">实时音视频未连通</span>
                        )}
                      </div>

                      {user.role === 'host' && m.userId !== user.userId && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              socket?.emit('host:set_screenshare_perm', {
                                userId: m.userId,
                                canScreenShare: !m.canScreenShare,
                              })
                            }
                            title={m.canScreenShare ? '撤回投屏权限' : '授权投屏'}
                            className={`p-1 rounded ${
                              m.canScreenShare
                                ? 'bg-purple-600 text-white'
                                : 'bg-zinc-800 text-zinc-400 hover:text-white'
                            }`}
                          >
                            <MonitorUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              socket?.emit('host:kick_member', { userId: m.userId })
                            }
                            title="移出放映厅"
                            className="p-1 rounded bg-zinc-800 text-rose-400 hover:bg-rose-700 hover:text-white"
                          >
                            <UserMinus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    {m.userId !== user.userId && (
                      <div className="flex items-center gap-2 mt-1.5 text-[10px] text-zinc-400">
                        <span>个人音量</span>
                        <input
                          type="range"
                          min={0}
                          max={2}
                          step={0.05}
                          value={memberVolumes[m.userId] ?? 1}
                          onChange={(e) => onChangeMemberVolume(m.userId, Number(e.target.value))}
                          className="flex-1"
                        />
                        <span>{Math.round((memberVolumes[m.userId] ?? 1) * 100)}%</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'sfx' && (
          <div className="space-y-3 text-xs">
            <section aria-label="表情快捷键" className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2.5">
              <h3 className="font-semibold text-zinc-200">表情快捷键</h3>
              <div className="flex flex-wrap gap-1.5">
                {THEATER_REACTION_SHORTCUTS.map(({ key, type, label }) => (
                  <button key={key} type="button" aria-keyshortcuts={key} onClick={() => triggerReaction(type)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 text-zinc-200 hover:bg-zinc-800">
                    <kbd className="text-zinc-400">{key}</kbd>{label}
                  </button>
                ))}
              </div>
            </section>
            {/* 道具 & 1~5 快捷键音效独立音量调节条（默认柔和 35%，支持一键静音） */}
            <div className="rounded-xl bg-zinc-900 border border-zinc-800 px-3 py-2.5 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onChangeSfxVolume(sfxVolume > 0 ? 0 : lastNonZeroSfxRef.current || 0.35)
                    }
                    title={sfxVolume > 0 ? '点击静音道具音效' : '点击恢复道具音效'}
                    className={`rounded-md p-1 border transition ${
                      sfxVolume === 0
                        ? 'border-rose-700 bg-rose-950/60 text-rose-300'
                        : 'border-zinc-700 bg-zinc-800 text-amber-300 hover:bg-zinc-700'
                    }`}
                  >
                    {sfxVolume === 0 ? (
                      <VolumeX className="w-3.5 h-3.5" />
                    ) : (
                      <Volume2 className="w-3.5 h-3.5" />
                    )}
                  </button>
                  道具与快捷键音效音量
                </span>
                <span className="font-mono text-[11px] text-amber-300">
                  {sfxVolume === 0 ? '已静音' : `${Math.round(sfxVolume * 100)}%`}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={sfxVolume}
                onChange={(e) => onChangeSfxVolume(Number(e.target.value))}
                className="w-full"
              />
            </div>

            {/* 纯享 3D 投掷道具区（零 BGM · 简短纯拟声 · 从座位抛向银幕） */}
            <div className="rounded-xl bg-zinc-900/90 border border-zinc-800 p-2.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-zinc-200">🎯 纯享投掷道具（无 BGM）</span>
                <span className="text-[10px] text-zinc-500">点击向银幕投掷</span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    ['throw_tomato', '🍅', '砸番茄'],
                    ['throw_egg', '🥚', '扔鸡蛋'],
                    ['throw_rose', '🌹', '抛玫瑰'],
                    ['throw_popcorn', '🍿', '撒爆米花'],
                    ['throw_slipper', '🩴', '飞拖鞋'],
                    ['throw_confetti', '🎊', '喷礼花'],
                    ['throw_house', '🏠', '发送房子'],
                  ] as Array<[TheaterReactionType, string, string]>
                ).map(([type, emoji, label]) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => triggerReaction(type)}
                    className="flex items-center justify-center gap-1 rounded-lg bg-zinc-950 hover:bg-zinc-800 active:scale-95 border border-zinc-800 hover:border-amber-500/60 py-1.5 px-2 text-[11px] font-medium text-zinc-100 transition"
                  >
                    <span className="text-sm">{emoji}</span>
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap gap-1">
              {(
                [
                  ['all', '全部'],
                  ['cheer', '欢呼'],
                  ['boo', '嘘声'],
                  ['meme', '热梗'],
                  ['custom', '自定义'],
                  ['bgm', '中场歌单'],
                ] as Array<['all' | SoundCategory, string]>
              ).map(([cat, label]) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSfxFilter(cat)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-medium ${
                    sfxFilter === cat
                      ? 'bg-amber-600 text-white'
                      : 'bg-zinc-900 text-zinc-400 hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {user.role === 'host' && (
              <div className="flex items-center justify-between rounded-xl bg-zinc-900 border border-zinc-800 px-3 py-2">
                <span className="text-zinc-300">全场观众道具禁言</span>
                <input
                  type="checkbox"
                  checked={Boolean(roomState?.propsMuted)}
                  onChange={(e) =>
                    socket?.emit('room:mute_props', { muted: e.target.checked })
                  }
                />
              </div>
            )}

            {sfxNotice && (
              <div
                className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
                  sfxNotice.type === 'err'
                    ? 'border-rose-700/80 bg-rose-950/60 text-rose-200'
                    : 'border-emerald-700/70 bg-emerald-950/50 text-emerald-200'
                }`}
              >
                {sfxNotice.text}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              {filteredSounds.map((s) => {
                const canDelete =
                  !s.builtin &&
                  (user.role === 'host' ||
                    (Boolean(s.uploadedByUserId) && s.uploadedByUserId === user.userId));
                const isConfirming = confirmDeleteId === s.id;
                const isDeleting = deletingSoundId === s.id;
                return (
                  <div
                    key={s.id}
                    className="group relative flex flex-col justify-between rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 p-2.5 transition"
                  >
                    {canDelete && (
                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteSound(s);
                        }}
                        title={isConfirming ? '再次点击确认删除该自定义音效' : '删除该自定义音效'}
                        className={`absolute top-1.5 right-1.5 z-10 flex items-center gap-0.5 rounded-md border transition disabled:opacity-50 ${
                          isConfirming
                            ? 'bg-rose-600 hover:bg-rose-500 border-rose-400 text-white px-1.5 py-0.5 text-[10px] font-semibold shadow'
                            : 'bg-zinc-950/80 border-zinc-700/80 text-zinc-400 hover:text-rose-300 hover:border-rose-500/70 hover:bg-rose-950/80 p-1 opacity-80 group-hover:opacity-100'
                        }`}
                      >
                        {isDeleting ? (
                          <span className="px-1 text-[10px]">...</span>
                        ) : isConfirming ? (
                          <span>确认删除</span>
                        ) : (
                          <Trash2 className="w-3 h-3" />
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDeleteId(null);
                        socket?.emit('sound:trigger', { soundId: s.id });
                      }}
                      className={`text-left ${canDelete ? 'pr-6' : ''}`}
                    >
                      <div className="text-lg mb-0.5">{s.emoji}</div>
                      <div className="font-semibold text-zinc-100 truncate">{s.name}</div>
                      <div className="text-[10px] text-zinc-500 truncate">
                        {s.builtin
                          ? '内置道具'
                          : `${s.encrypted ? '🔒 E2EE 密文 · ' : ''}${s.uploadedBy || '好友'}`}
                      </div>
                    </button>

                    {user.role === 'host' && s.category === 'bgm' && (
                      <button
                        type="button"
                        onClick={() =>
                          socket?.emit('bgm:set', {
                            soundId: roomState?.bgmTrack?.soundId === s.id ? null : s.id,
                            isPlaying: true,
                          })
                        }
                        className="mt-1.5 rounded bg-amber-600/20 hover:bg-amber-600/40 text-amber-300 py-0.5 text-[10px]"
                      >
                        {roomState?.bgmTrack?.soundId === s.id ? '停止中场 BGM' : '设为全场 BGM'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            <form
              onSubmit={handleUploadSound}
              className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3 space-y-2"
            >
              <span className="font-semibold text-zinc-200 flex items-center gap-1">
                {e2eePassphrase ? (
                  <Lock className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Upload className="w-3.5 h-3.5 text-amber-400" />
                )}
                {e2eePassphrase ? '客户端加密后上传音效/歌曲 (云盘零明文)' : '上传自定义梗语音 / 歌曲'}
              </span>
              <input
                ref={fileInputRef}
                type="file"
                required
                accept="audio/*,.mp3,.wav,.ogg,.m4a,.webm"
                className="w-full text-[11px] text-zinc-400"
              />
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  type="text"
                  maxLength={24}
                  value={uploadName}
                  onChange={(e) => setUploadName(e.target.value)}
                  placeholder="道具名称"
                  className="col-span-2 rounded-lg bg-zinc-950 border border-zinc-700 px-2 py-1 text-white"
                />
                <input
                  type="text"
                  maxLength={4}
                  value={uploadEmoji}
                  onChange={(e) => setUploadEmoji(e.target.value)}
                  placeholder="Emoji"
                  className="rounded-lg bg-zinc-950 border border-zinc-700 px-2 py-1 text-center text-white"
                />
              </div>
              <div className="flex gap-2">
                <select
                  value={uploadCategory}
                  onChange={(e) => setUploadCategory(e.target.value as SoundCategory)}
                  className="flex-1 rounded-lg bg-zinc-950 border border-zinc-700 px-2 py-1.5 text-zinc-200"
                >
                  <option value="meme">幽默热梗</option>
                  <option value="cheer">欢呼音效</option>
                  <option value="boo">喝倒彩/嘘声</option>
                  <option value="custom">自定义音效</option>
                  <option value="bgm">中场歌曲 (BGM)</option>
                </select>
                <button
                  type="submit"
                  disabled={uploading}
                  className="rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 px-3 py-1.5 font-semibold text-white"
                >
                  {uploading ? '加密上传中...' : '上传'}
                </button>
              </div>
            </form>
          </div>
        )}

        {activeTab === 'seats' && (
          <div className="space-y-4 text-xs">
            <label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2.5 text-zinc-200">
              头上显示昵称
              <input type="checkbox" checked={showAvatarNames} onChange={(e) => onToggleAvatarNames(e.target.checked)} />
            </label>
            <div className="rounded-xl bg-zinc-900 border border-zinc-800 p-3 text-center">
              <div className="mx-auto mb-3 w-4/5 rounded-full bg-gradient-to-r from-sky-500/30 via-white/70 to-purple-500/30 py-1 text-[11px] font-bold text-zinc-950">
                16:9 放映厅主巨幕方向
              </div>

              <div className="space-y-2">
                {[0, 1, 2].map((row) => (
                  <div key={row} className="flex items-center justify-center gap-1.5">
                    <span className="text-[10px] text-zinc-500 w-7">{row + 1}排</span>
                    {Array.from({ length: 7 }, (_, col) => {
                      const seatId = row * 7 + col + 1;
                      const occupant = members.find((m) => m.seatId === seatId);
                      const isMine = occupant?.userId === user.userId;
                      return (
                        <button
                          key={seatId}
                          type="button"
                          disabled={Boolean(occupant && !isMine)}
                          onClick={() => socket?.emit('theater:pick_seat', { seatId })}
                          style={
                            occupant ? { backgroundColor: occupant.avatar.jacketColor } : undefined
                          }
                          className={`w-8 h-8 rounded-t-xl rounded-b-md text-[10px] font-bold border transition ${
                            isMine
                              ? 'border-white text-white ring-2 ring-sky-400'
                              : occupant
                              ? 'border-zinc-700 text-white opacity-90 cursor-not-allowed'
                              : 'bg-zinc-800 hover:bg-zinc-700 border-zinc-700 text-zinc-400'
                          }`}
                        >
                          {occupant ? occupant.nickname.slice(0, 2) : seatId}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-zinc-400 mt-3">
                点击空位即可换座（开启 3D 空间立体声后，左右邻座听感会随你的座位实时变化）
              </p>
              <p className="mt-1 text-[11px] text-zinc-400">F 贴屏 · Shift+F 全屏 · 座位视角可拖动转头</p>
            </div>

            <button type="button" aria-label="局内更换主队" aria-haspopup="dialog" onClick={onOpenTeamPicker}
              className="flex w-full items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900 p-3 text-left text-zinc-100 hover:border-zinc-600 hover:bg-zinc-800">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-zinc-950">
                {currentTeam ? <img src={currentTeam.logoUrl} alt="" width={24} height={24} /> : <Flag className="h-4 w-4 text-zinc-400" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">局内更换主队</span>
                <span className="mt-1 block truncate text-zinc-400">{currentTeam?.name || '未设置主队'}</span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-zinc-400" />
            </button>
          </div>
        )}
      </div>
    </aside>
  );
};

const DANMAKU_STATUS = {
  connecting: '正在连接', connected: '已连接', disconnected: '连接已断开',
  error: '连接失败', stopped: '已停止', unsupported: '当前平台暂不支持原生弹幕',
};

function NativeDanmakuSettings({ controls }: { controls: NativeDanmakuControls }) {
  const { enabled, setEnabled, followSlot, setFollowSlot, keywordFilter, setKeywordFilter,
    showGifts, setShowGifts, status, hasSource, effectiveDelayMs } = controls;
  return (
    <details className="mb-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-300">
      <summary className="cursor-pointer font-medium text-zinc-200">
        原生直播弹幕 <span className="ml-1 text-zinc-400">{enabled ? '已开启' : '已关闭'}</span>
      </summary>
      <div className="mt-2 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
            接收平台弹幕
          </label>
          <select aria-label="弹幕来源" className="rounded border border-zinc-700 bg-zinc-950 p-1"
            value={followSlot} onChange={(event) => setFollowSlot(event.target.value === 'primary' ? 'primary' : 'secondary')}>
            <option value="primary">跟随主路</option>
            <option value="secondary">跟随副路</option>
          </select>
        </div>
        {enabled && (
          <p role="status" className="break-words text-zinc-400" title={status?.message || undefined}>
            {status ? DANMAKU_STATUS[status.status] : hasSource ? '等待连接' : '当前线路缺少直播间信息'}
            {status?.status === 'connected' &&
              (effectiveDelayMs === null ? ' · 等待播放' : ' · 延迟 ' + (effectiveDelayMs / 1000).toFixed(1) + 's')}
          </p>
        )}
        <label className="block">
          屏蔽关键词
          <textarea value={keywordFilter} onChange={(event) => setKeywordFilter(event.target.value)}
            placeholder="用逗号、空格或换行分隔" rows={2}
            className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1" />
        </label>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={showGifts} onChange={(event) => setShowGifts(event.target.checked)} />
          显示礼物和醒目留言（SC）
        </label>
      </div>
    </details>
  );
}
