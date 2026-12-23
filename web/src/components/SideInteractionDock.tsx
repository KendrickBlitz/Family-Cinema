import type { RoomNavigation } from './RoomPanels';
import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Send,
  Upload,
  Volume2,
  VolumeX,
  UserMinus,
  MonitorUp,
  Radio,
  Lock,
  Trash2,
} from 'lucide-react';
import type { Socket } from 'socket.io-client';
import { THEATER_REACTION_SHORTCUTS } from '../types';
import type {
  AuthUser,
  ChatMessageItem,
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
  lab?: boolean;
  noMedia?: boolean;
  nav: RoomNavigation;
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
  denoiseStatus: string;
  activeSpeakers: string[];
  mediaParticipants: string[];
  mediaPath?: import('../utils/pairMedia').MediaPath;
  treeStatus?: string;
  routeLabels?: Record<string,string>;
  memberPaths?: import('../utils/pairMedia').MemberPaths;
  memberVolumes: Record<string, number>;
  onChangeMemberVolume: (userId: string, vol: number) => void;
  sfxVolume: number;
  onChangeSfxVolume: (v: number) => void;
}

export const SideInteractionDock: React.FC<SideInteractionDockProps> = ({
  lab, noMedia,
  nav,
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
  denoiseStatus,
  activeSpeakers,
  mediaParticipants, mediaPath, memberPaths, routeLabels, treeStatus,
  memberVolumes,
  onChangeMemberVolume,
  sfxVolume,
  onChangeSfxVolume,
}) => {
  const activeTab = nav.page;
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
  const [sample,setSample]=useState<File|null>(null);
  const [duration,setDuration]=useState<number>();
  const previewRef=useRef<HTMLAudioElement>(null);
  const uploader=useRef<HTMLDetailsElement>(null);
  const sending=useRef<AbortController|null>(null);
  const music=uploadCategory==='bgm';
  const invalid=lab&&sample&&(sample.size>(music?8:2)*1048576
    ? (music?'歌曲不能超过 8 MiB':'音效不能超过 2 MiB')
    : duration===0 ? '无法读取音频，请更换文件'
    : duration&&duration>(music?480:15) ? (music?'歌曲最长 8 分钟':'音效最长 15 秒，长音频请选择中场歌曲') : '');
  useEffect(()=>{
    if(activeTab!=='sfx'){setSample(null);setDuration(undefined)}
  },[activeTab]);
  useEffect(()=>{
    const el=previewRef.current;
    if(!sample||!el)return;
    const url=URL.createObjectURL(sample);
    el.src=url;
    el.volume=sfxVolume;
    return ()=>{el.pause();el.removeAttribute('src');el.load();URL.revokeObjectURL(url)};
  },[sample]);
  useEffect(()=>{if(previewRef.current)previewRef.current.volume=sfxVolume},[sfxVolume]);
  useEffect(()=>()=>sending.current?.abort(),[token]);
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
  const clipStreamRef = useRef<MediaStream | null>(null);
  const clipChunksRef = useRef<BlobPart[]>([]);
  const clipTimerRef = useRef<number | null>(null);
  const clipPressActiveRef = useRef(false);
  const clipStartingRef = useRef(false);
  const mountedRef = useRef(true);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clipPressActiveRef.current = false;
      if (clipTimerRef.current) {
        window.clearTimeout(clipTimerRef.current);
        clipTimerRef.current = null;
      }
      const recorder = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      if (recorder && recorder.state !== 'inactive') {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        try { recorder.stop(); } catch {}
      }
      clipStreamRef.current?.getTracks().forEach((t) => t.stop());
      clipStreamRef.current = null;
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

    if (e2eePassphrase) {
      try {
        const encryptedChatEnvelope = await encryptJsonPayload(e2eePassphrase, {
          text: trimmed,
          color: danmakuColor,
        });
        socket.emit('chat:send', {
          text: '',
          danmaku: sendAsDanmaku,
          encryptedChatEnvelope,
        });
        setChatText((cur) => (cur.trim() === trimmed ? '' : cur));
      } catch {
        showSfxNotice('err', '消息加密失败，请重试');
      }
    } else {
      setChatText('');
      socket.emit('chat:send', {
        text: trimmed,
        danmaku: sendAsDanmaku,
        color: danmakuColor,
      });
    }
  };

  // 自定义音效与 BGM 上传（开启 E2EE 时在本地加密音频二进制与名称元数据后再上传 .enc 密文块，云盘零明文）
  const handleUploadSound = async (e: React.FormEvent) => {
    e.preventDefault();
    const file = fileInputRef.current?.files?.[0];
    if (!file||sending.current) return;
    if(lab&&(!e2eePassphrase||!duration||invalid||propsMuted||!socket?.connected)){
      showSfxNotice('err',invalid||'请检查房间连接和文件格式');
      return;
    }
    previewRef.current?.pause();
    const request=new AbortController();
    sending.current=request;
    const deadline=lab?window.setTimeout(()=>request.abort(),90000):undefined;
    setUploading(true);
    try {
      const cleanName = (uploadName.trim() || file.name.replace(/\.[^.]+$/, '') || '新音效').slice(0,24);
      const form = new FormData();
      const headers:Record<string,string>={Authorization:'Bearer '+token};
      let payload:BodyInit=form;
      let endpoint='/api/sounds/upload';

      if (e2eePassphrase) {
        const rawBuf = await file.arrayBuffer();
        const cipherBuf = await encryptBinaryBuffer(e2eePassphrase, rawBuf);
        const encryptedMeta = await encryptJsonPayload(e2eePassphrase, {
          name: cleanName,
          emoji: uploadEmoji,
          mimeType: file.type || 'audio/mpeg',
        });
        if(lab){
          endpoint='/api/sounds?category='+uploadCategory;
          headers['Content-Type']='application/octet-stream';
          headers['X-Sound-Meta']=encryptedMeta;
          payload=cipherBuf;
        }else{
          form.append('encrypted', 'true');
          form.append('encryptedMeta', encryptedMeta);
          form.append('mimeType', file.type || 'audio/mpeg');
          form.append('category', uploadCategory);
          form.append('file', new Blob([cipherBuf], { type: 'application/octet-stream' }), 'cipher.enc');
        }
      } else {
        form.append('encrypted', 'false');
        form.append('name', cleanName);
        form.append('category', uploadCategory);
        form.append('emoji', uploadEmoji);
        form.append('file', file);
      }

      const res = await fetch(serverUrl+endpoint, {
        method:'POST',headers,body:payload,signal:request.signal,redirect:'error'
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        showSfxNotice('err', errData?.error || '音频上传失败，请检查文件格式或大小');
        return;
      }
      setUploadName('');
      setSample(null);setDuration(undefined);setSfxFilter(uploadCategory);
      if(uploader.current)uploader.current.open=false;
      if (fileInputRef.current) fileInputRef.current.value = '';
      showSfxNotice('ok', `已上传自定义音效「${cleanName}」`);
    } catch {
      showSfxNotice('err',request.signal.aborted?'上传已取消或超时':'网络异常，上传自定义音效失败');
    } finally {
      clearTimeout(deadline);sending.current=null;setUploading(false);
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
      const res = await fetch(serverUrl+'/api/sounds'+(lab?'?id=':'/')+encodeURIComponent(s.id), {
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
  const startVoiceClipRecord = async (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || clipPressActiveRef.current || clipStartingRef.current || mediaRecorderRef.current?.state === 'recording') {
      return;
    }
    clipPressActiveRef.current = true;
    clipStartingRef.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!clipPressActiveRef.current || !mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      clipStreamRef.current = stream;
      const activeStream = stream;
      const recorder = new MediaRecorder(activeStream, { audioBitsPerSecond: 32000 });
      clipChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) clipChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        activeStream.getTracks().forEach((t) => t.stop());
        if (clipStreamRef.current === activeStream) clipStreamRef.current = null;
        if (mediaRecorderRef.current === recorder) mediaRecorderRef.current = null;
        if (!mountedRef.current) return;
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
        } catch {
          showSfxNotice('err', '语音喊话处理失败，请重试');
        }
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecordingClip(true);
      if (clipTimerRef.current) window.clearTimeout(clipTimerRef.current);
      clipTimerRef.current = window.setTimeout(() => {
        clipPressActiveRef.current = false;
        if (mediaRecorderRef.current?.state === 'recording') {
          mediaRecorderRef.current.stop();
        }
        setRecordingClip(false);
        clipTimerRef.current = null;
      }, 5000);
    } catch {
      clipPressActiveRef.current = false;
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
        if (clipStreamRef.current === stream) clipStreamRef.current = null;
      }
      if (mountedRef.current) setRecordingClip(false);
    } finally {
      clipStartingRef.current = false;
    }
  };

  const stopVoiceClipRecord = () => {
    clipPressActiveRef.current = false;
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

  const propsMuted = user.role !== 'host' && !!roomState?.propsMuted;
  const muteNoticeId = React.useId();
  const muteMessage = '房主已暂停观众发送动作、道具和音效';
  const propControls = propsMuted ? { disabled: true, title: muteMessage, 'aria-describedby': muteNoticeId } : {};
  const muteNotice = propsMuted && (
    <p id={muteNoticeId} role="status" className="mb-2 rounded-lg bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
      {muteMessage}。聊天和弹幕仍可使用。
    </p>
  );

  const triggerReaction = (type: TheaterReactionType) => {
    if (propsMuted) return;
    socket?.emit('theater:react', { type });
  };

  return (<>
      {activeTab === 'room' && <>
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
      </>}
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
              <button type="button" className="rp-text" onClick={()=>nav.settings('appearance')}>弹幕设置</button>
            </div>
            {muteNotice}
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
                  {...propControls}
                  onClick={() => triggerReaction(t)}
                  className="rounded-lg bg-zinc-900 enabled:hover:bg-zinc-800 disabled:opacity-50 disabled:cursor-not-allowed border border-zinc-800 py-1.5 text-[11px] text-zinc-200 transition"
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
                  className="min-w-0 flex-1 rounded-xl bg-zinc-900 border border-zinc-700 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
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

        {noMedia && activeTab === 'voice' && <p>实验房间暂未接入语音和投屏。</p>}
        {!noMedia && activeTab === 'voice' && (
          <div className="space-y-3 text-xs">
            <div className="rounded-xl bg-zinc-900 border border-zinc-800 p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-zinc-400">
                  {voiceConnected && treeStatus && <span className="block text-xs text-emerald-300" data-tree-status>{treeStatus}</span>}
                  {voiceConnected && mediaPath
                    ? <span data-media-path={mediaPath}>🔒 {{waiting:'等待对方加入',checking:'尝试 P2P 直连…',direct:'P2P 直连',mixed:'直连与中继并用',relay:'自建服务器中继'}[mediaPath]}</span>
                    : voiceConnected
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
                  onPointerCancel={stopVoiceClipRecord}
                  onLostPointerCapture={stopVoiceClipRecord}
                  className={`flex items-center justify-center gap-1 rounded-xl py-2.5 font-semibold touch-none transition ${
                    recordingClip
                      ? 'bg-rose-600 text-white animate-pulse'
                      : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200'
                  }`}
                >
                  <Radio className="w-4 h-4" />
                  {recordingClip ? '松开加密发送...' : '按住录 5s 喊话'}
                </button>
              </div>

              <div>
                <div className="mb-3 grid grid-cols-2 gap-2">
                  <button type="button" aria-pressed={deafened} onClick={onToggleDeafen}
                    className={`rounded-lg py-2 ${deafened ? 'bg-amber-900 text-amber-100' : 'bg-zinc-800'}`}>
                    {deafened ? '恢复通话' : '暂停通话'}
                  </button>
                  <button type="button" onClick={onVoiceSettings} className="rounded-lg bg-zinc-800 py-2">
                    麦克风设置
                  </button>
                </div>
              </div>
              <button type="button" className="rp-action" onClick={()=>nav.settings('audio')}>播放与混音</button>
              <button type="button" className="rp-action" onClick={()=>nav.push('members')}>成员与个人音量</button>
            </div>
          </div>
        )}
        {(activeTab === 'members' || activeTab === 'room') && (
          <div className="text-xs">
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
                          {!lab && (m.isLan ? '🏠内网 · ' : '🌐外网 · ')}{m.seatId ? `${m.seatId}座` : '未入座'}
                        </span>
                        {voiceConnected && m.userId !== user.userId && memberPaths?.[m.userId] && (
                          <span data-peer-path={memberPaths[m.userId]} className={memberPaths[m.userId]==='direct'?'text-[10px] text-emerald-400':'text-[10px] text-amber-300'}>
                            {{direct:routeLabels?.[m.userId]||'P2P 直连',checking:'协商中',relay:'服务器中继'}[memberPaths[m.userId]]}
                          </span>
                        )}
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
                            hidden={noMedia}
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
            {muteNotice}
            <section aria-label="表情快捷键" className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2.5">
              <h3 className="font-semibold text-zinc-200">表情快捷键</h3>
              <div className="flex flex-wrap gap-1.5">
                {THEATER_REACTION_SHORTCUTS.map(({ key, type, label }) => (
                  <button key={key} type="button" {...propControls} aria-keyshortcuts={key} onClick={() => triggerReaction(type)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 text-zinc-200 enabled:hover:bg-zinc-800 disabled:opacity-50 disabled:cursor-not-allowed">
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
                    {...propControls}
                    onClick={() => triggerReaction(type)}
                    className="flex items-center justify-center gap-1 rounded-lg bg-zinc-950 enabled:hover:bg-zinc-800 enabled:active:scale-95 border border-zinc-800 enabled:hover:border-amber-500/60 disabled:opacity-50 disabled:cursor-not-allowed py-1.5 px-2 text-[11px] font-medium text-zinc-100 transition"
                  >
                    <span className="text-sm">{emoji}</span>
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>

            <section aria-label="特殊音效" className="space-y-2.5">
            <h3 className="flex justify-between items-center font-semibold text-zinc-200">特殊音效
              <span className="text-[10px] font-normal text-zinc-400">{lab?'仅本房可用 · 关房清空':'全房共享'}</span>
            </h3>
            {lab&&!sounds.length?<p className="text-zinc-400">尚未收到音效库，请检查连接或协调服务版本。</p>:<>
            {roomState?.bgmTrack?.isPlaying&&<div className="flex items-center gap-2 bg-emerald-400/10 text-emerald-200 rounded-lg p-2">
              <span className="min-w-0 flex-1 truncate">♫ {sounds.find(s=>s.id===roomState.bgmTrack?.soundId)?.name||'中场音乐'}</span>
              {user.role==='host'&&<button type="button" onClick={()=>socket?.emit('bgm:set',{soundId:null})}>停止播放</button>}
            </div>}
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

            <details ref={uploader} onToggle={e=>{if(!e.currentTarget.open)previewRef.current?.pause()}}
              className="rounded-xl border border-zinc-800 bg-zinc-900/50">
              <summary className="cursor-pointer px-3 py-2 text-zinc-200">＋ 添加音效或歌曲</summary>
            <form
              onSubmit={handleUploadSound}
              className="border-t border-zinc-800 p-3 space-y-2"
            >
              <span className="font-semibold text-zinc-200 flex items-center gap-1">
                {e2eePassphrase ? (
                  <Lock className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Upload className="w-3.5 h-3.5 text-amber-400" />
                )}
                {lab?'仅房内成员可听 · 加密上传':e2eePassphrase?'加密上传音效或歌曲':'上传自定义梗语音 / 歌曲'}
              </span>
              <input
                ref={fileInputRef}
                aria-label="选择音频文件"
                disabled={uploading||!!lab&&propsMuted}
                onChange={e=>{setDuration(undefined);setSample(e.target.files?.[0]||null)}}
                type="file"
                required
                accept="audio/*,.mp3,.wav,.ogg,.m4a,.webm"
                className="w-full text-[11px] text-zinc-400"
              />
              {lab&&<p className="text-zinc-400 text-[11px]">{music?'歌曲 ≤ 8 MiB · 8 分钟 · 房主控制播放':'音效 ≤ 2 MiB · 15 秒 · 长音频请选择中场歌曲'}</p>}
              {sample&&<div className="space-y-1.5">
                <span className="text-zinc-300">仅自己试听 · {(sample.size/1048576).toFixed(2)} MiB{duration?' · '+duration.toFixed(1)+' 秒':''}</span>
                <audio ref={previewRef} controls preload="metadata" className="h-8 w-full"
                  onLoadedMetadata={e=>setDuration(Number.isFinite(e.currentTarget.duration)?e.currentTarget.duration:0)}
                  onError={e=>{if(e.currentTarget.hasAttribute('src'))setDuration(0)}}/>
                {invalid&&<div role="alert" className="text-rose-300">{invalid}</div>}
              </div>}
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  type="text"
                  maxLength={24}
                  value={uploadName}
                  onChange={(e) => setUploadName(e.target.value)}
                  placeholder="留空使用文件名" disabled={uploading}
                  className="col-span-2 rounded-lg bg-zinc-950 border border-zinc-700 px-2 py-1 text-white"
                />
                <input
                  type="text"
                  maxLength={4}
                  value={uploadEmoji}
                  onChange={(e) => setUploadEmoji(e.target.value)}
                  placeholder="Emoji" disabled={uploading}
                  className="rounded-lg bg-zinc-950 border border-zinc-700 px-2 py-1 text-center text-white"
                />
              </div>
              <div className="flex gap-2">
                <select
                  disabled={uploading} aria-label="音频分类"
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
                  disabled={uploading||!sample||!!lab&&(!duration||!!invalid||propsMuted||!e2eePassphrase)}
                  className="rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 px-3 py-1.5 font-semibold text-white"
                >
                  {uploading ? '上传中…' : '上传'}
                </button>
              </div>
              {uploading&&<button type="button" className="text-zinc-300" onClick={()=>sending.current?.abort()}>取消上传</button>}
            </form>
            </details>
            {!filteredSounds.length&&<p className="text-center text-zinc-400 py-3">此分类暂无音频</p>}
            <div className="grid grid-cols-2 gap-2">
              {filteredSounds.map((s) => {
                const canDelete =
                  !s.builtin &&
                  (user.role === 'host' ||
                    (Boolean(s.uploadedByUserId) && s.uploadedByUserId === user.userId));
                const song=lab&&s.category==='bgm';
                const isConfirming = confirmDeleteId === s.id;
                const isDeleting = deletingSoundId === s.id;
                return (
                  <div
                    key={s.id}
                    className="group relative min-w-0 flex flex-col justify-between rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 p-2.5 transition"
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
                      {...propControls}
                      disabled={propsMuted||!!song}
                      onClick={() => {
                        if (propsMuted||lab&&s.category==='bgm') return;
                        setConfirmDeleteId(null);
                        socket?.emit('sound:trigger', { soundId: s.id });
                      }}
                      className={`text-left ${song?'cursor-default':'disabled:opacity-50 disabled:cursor-not-allowed'} ${canDelete ? 'pr-6' : ''}`}
                    >
                      <div className="text-lg mb-0.5">{s.emoji}</div>
                      <div className="font-semibold text-zinc-100 truncate">{s.name}</div>
                      <div className="text-[10px] text-zinc-500 truncate">
                        {s.builtin
                          ? '内置道具'
                          : (lab&&s.category==='bgm'?'房主控制 · ':'')+(s.uploadedBy || '好友')}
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
            </>}
            </section>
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
          </div>
        )}
    </>
  );
};
