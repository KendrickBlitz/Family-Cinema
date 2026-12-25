import {clientVersion} from '../utils/clientVersion';
import {preferredCut} from '../utils/avatarPreferences';
import {getMotion,listenMotion} from '../utils/animationSettings';
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  ArrowRight, ChevronDown, Cloud, Dices, DoorOpen, Film, Home, Loader2, Lock,
  ArrowDownToLine, Plus, RefreshCw, Settings2, Wifi,
} from 'lucide-react';
import { LobbyConnectionDetails, LobbyDeployGuide } from './LobbyConnectionDetails';
import { RoomLabEntry, coordinator } from './RoomLabEntry';
import { LobbyAsciiWordmark } from './LobbyAsciiWordmark';
import { AccountCenter } from './AccountCenter';
import type { AccountModel } from '../hooks/useCinemaAccount';
import { FavoriteTeamPullCord, LobbyTeamBackdrop } from './LobbyTeamTheme';
import type { UpdateButtonProps } from './UpdateModal';
import type { AuthSessionBundle, FanAvatar } from '../types';
import { computeE2eeFingerprint, generateRandomPassphrase } from '../utils/e2eeCrypto';
import { applyFavoriteTeam, type FavoriteTeam } from '../utils/favoriteTeams';
import { localHostCredential, normalizeServerAddress, passwordForServer } from '../utils/serverAddress';
import './LobbyHome.css';

import type { RoomEntryPhase } from './RoomEntryTransition';

interface JoinLobbyModalProps {
  initialInvite?:import('../hooks/useCinemaFriends').InvitationIntent;
  clearInvite:()=>void;
  account: AccountModel;
  onAuthenticated: (bundle: AuthSessionBundle) => void;
  favoriteTeam?: FavoriteTeam;
  onOpenTeam: () => void;
  appVersion?: string;
  update?: UpdateButtonProps;
  entryPhase?: RoomEntryPhase;
  avatar: FanAvatar;
  onOpenSettings: () => void;
}

type EndpointSlot = 'lan' | 'home_wan' | 'cloud';
type RoomTask = 'host' | 'guest';
type Health = { status: 'ok'; e2eeRequired?: boolean; hostOnline?: boolean };

const connections = [
  { id: 'lan', label: '同一网络', icon: Wifi, description: '适合同一个 Wi-Fi 或局域网里的朋友。' },
  { id: 'home_wan', label: '家庭公网', icon: Home, description: '让异地好友连接你的电脑，需要公网地址与端口转发。' },
  { id: 'cloud', label: '云服务器', icon: Cloud, description: '通过已经部署的服务器和管理口令，以房主身份进入。' },
] as const;

const legacyPlaceholders = new Set([
  'https://192.168.1.50:8443',
  'https://home.example.com:8443',
  'https://cinema.example.com',
]);

function initialUrls(): Record<EndpointSlot, string> {
  const browser = location.protocol.startsWith('http') && !window.syncstageDesktop?.isDesktop;
  const defaults = {
    lan: browser ? (location.port === '5173' ? 'http://localhost:3001' : location.origin) : 'http://127.0.0.1:3001',
    home_wan: '',
    cloud: '',
  };
  for (const { id } of connections) {
    const stored = localStorage.getItem('syncstage_url_' + id);
    if (stored && !legacyPlaceholders.has(stored)) defaults[id] = stored;
  }
  return defaults;
}

function initialSlot(task: RoomTask): EndpointSlot {
  const saved = localStorage.getItem('syncstage_active_slot_' + task) ?? localStorage.getItem('syncstage_active_slot');
  return saved === 'home_wan' || saved === 'cloud' ? saved : 'lan';
}

function initialPassphrase() {
  return new URLSearchParams(location.hash.slice(1)).get('e2ee') || '';
}

async function readHealth(url: string, signal = AbortSignal.timeout(6000)): Promise<Health> {
  const response = await fetch(url + '/api/health', { signal });
  if (!response.ok) throw new Error('房间服务未连通');
  const data = await response.json();
  if (data.status !== 'ok' || data.service !== 'SyncStage-3D') throw new Error('该地址没有运行 SyncStage 房间服务');
  return data;
}

function ConnectionChoices({ slot, onChange, title }: {
  slot: EndpointSlot;
  onChange: (slot: EndpointSlot) => void;
  title: string;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-medium">{title}</legend>
      <div className="lobby-choices">
        {connections.map(({ id, label, icon: Icon }) => (
          <label key={id} className="lobby-choice">
            <input type="radio" name={title} checked={slot === id} onChange={() => onChange(id)} />
            <span><Icon size={16} aria-hidden="true" /> {label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function JoinLobbyModal({
  onAuthenticated, favoriteTeam, onOpenTeam, appVersion, update, entryPhase = 'idle',
  avatar, onOpenSettings, account, initialInvite,clearInvite,
}: JoinLobbyModalProps) {
  const {lobby}=useSyncExternalStore(listenMotion,getMotion);
  const desktop = window.syncstageDesktop;
  const desktopMode = Boolean(desktop?.startLocalServer);
  const openFirewallPorts = desktop?.openFirewallPorts;
  const pickMoviesFolder = desktop?.pickMoviesFolder;
  const stopLocalServer = desktop?.stopLocalServer;
  const [directed,setDirected]=useState(initialInvite);
  const [lab, setLab] = useState(() => Boolean(initialInvite||coordinator && (!initialPassphrase() || new URLSearchParams(location.search).has('room'))));
  const [labBusy, setLabBusy] = useState(false);
  const [task, setTask] = useState<RoomTask>(() => (desktopMode || coordinator) && !initialPassphrase() ? 'host' : 'guest');
  const [hostSlot, setHostSlot] = useState<EndpointSlot>(() => initialSlot('host'));
  const [guestSlot, setGuestSlot] = useState<EndpointSlot>(() => initialSlot('guest'));
  const [urls, setUrls] = useState(initialUrls);
  const [existingServer, setExistingServer] = useState(false);
  const [manualLocalUrl, setManualLocalUrl] = useState('');
  const [nickname, setNickname] = useState(() => account.user?.profile.nickname ?? localStorage.getItem('syncstage_nick') ?? '');
  useEffect(()=>{
    setNickname(account.user?.profile.nickname ?? localStorage.getItem('syncstage_nick') ?? '');
  },[account.user?.id,account.user?.profile.nickname]);
  const [note, setNote] = useState('');
  const [hostCredential, setHostCredential] = useState({ url: '', value: '' });
  const [passphrase, setPassphrase] = useState(() => lab ? '' : initialPassphrase());
  const [keyFingerprint, setKeyFingerprint] = useState('');
  const [secretOpen, setSecretOpen] = useState(false);
  const [healthTick, setHealthTick] = useState(0);
  const [health, setHealth] = useState<{ url: string; tick: number; data?: Health } | null>(null);
  const [localServer, setLocalServer] = useState<LocalServerStatus | null>(null);
  const [localBusy, setLocalBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [checkingConnection, setCheckingConnection] = useState(false);
  const [hostLogin, setHostLogin] = useState(false);
  const [customPublicHost, setCustomPublicHost] = useState('');
  const [guestStatus, setGuestStatus] = useState<'connecting' | 'waiting' | null>(null);
  const [guestHostOnline, setGuestHostOnline] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef<Socket | null>(null);
  const details = useRef<HTMLDetailsElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const wordmarkAnchor = useRef<HTMLDivElement>(null);

  const slot = task === 'host' ? hostSlot : guestSlot;
  const localCreate = task === 'host' && desktopMode && slot !== 'cloud' && !existingServer;
  const connecting = labBusy || localBusy || hostLogin || checkingConnection || Boolean(guestStatus);
  const reportLobby = update?.onLobbyState;
  useEffect(() => {
    const hosting = localServer && (localServer.starting ||
      (localServer.running && !localServer.external));
    reportLobby?.(connecting || directed ? 'connecting' : hosting ? 'hosting' :
      !localServer && desktop?.getLocalServerStatus ? 'unknown' : 'idle');
  }, [reportLobby, connecting, directed, localServer, desktop]);
  useEffect(() => () => reportLobby?.('unknown'), [reportLobby]);
  const serverUrl = task === 'host' && slot === 'lan' && existingServer && manualLocalUrl ? manualLocalUrl : urls[slot];
  const normalizedServer = normalizeServerAddress(serverUrl, slot);
  const hostPassword = passwordForServer(hostCredential, normalizedServer);
  const checkedHealth = health?.url === normalizedServer && health.tick === healthTick ? health : null;
  const requiresPassphrase = slot === 'cloud'
    || Boolean(localCreate ? localServer?.deployMode === 'cloud' : checkedHealth?.data?.e2eeRequired);

  useEffect(() => {
    if (new URLSearchParams(location.hash.slice(1)).has('e2ee')) {
      history.replaceState(null, '', location.pathname + location.search);
    }
  }, []);

  useEffect(() => {
    let active = true;
    desktop?.getLocalServerStatus?.().then(status => {
      if (!active) return;
      setLocalServer(status);
      if (status.customPublicHost) setCustomPublicHost(previous => previous || status.customPublicHost || '');
    }).catch(() => {});
    return () => { active = false; };
  }, [desktop]);

  useEffect(() => {
    let active = true;
    setKeyFingerprint('');
    if (passphrase.trim()) {
      computeE2eeFingerprint(passphrase.trim()).then(fingerprint => {
        if (active) setKeyFingerprint(fingerprint);
      }).catch(() => {});
    }
    return () => { active = false; };
  }, [passphrase]);

  useEffect(() => {
    if (lab || localCreate || !normalizedServer) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      let data: Health | undefined;
      try {
        data = await readHealth(normalizedServer, AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]));
      } catch {}
      if (!controller.signal.aborted) setHealth({ url: normalizedServer, tick: healthTick, data });
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [normalizedServer, healthTick, localCreate, lab]);

  useEffect(() => () => {
    const socket = request.current;
    request.current = null;
    socket?.disconnect();
  }, []);

  function clearMessage() {
    setError('');
    setNotice('');
  }

  function switchTask(next: RoomTask) {
    if (connecting || next === task) return;
    setHostCredential({url:'',value:''});
    setTask(next);
    clearMessage();
  }

  function switchSlot(next: EndpointSlot) {
    if (task === 'host') {
      setHostCredential({url:'',value:''});
      setHostSlot(next);
      setExistingServer(false);
      setManualLocalUrl('');
    } else {
      setGuestSlot(next);
    }
    localStorage.setItem('syncstage_active_slot_' + task, next);
    clearMessage();
  }

  function updateUrl(value: string) {
    setHostCredential({url:'',value:''});
    const hash = value.indexOf('#');
    if (hash >= 0) {
      const key = new URLSearchParams(value.slice(hash + 1)).get('e2ee');
      if (key) setPassphrase(key);
      value = value.slice(0, hash);
    }
    setManualLocalUrl('');
    setUrls(previous => ({ ...previous, [slot]: value }));
    localStorage.setItem('syncstage_url_' + slot, value);
    clearMessage();
  }

  function showError(message: string, field?: string) {
    setError(message);
    if (field === 'lobby-passphrase') setSecretOpen(true);
    if (field) {
      window.requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('#' + field)?.focus());
    }
  }

  function validatePassphrase(required: boolean) {
    if (required && passphrase.trim().length < 6) {
      setSecretOpen(true);
      showError('请填写至少 6 位的端到端加密暗语。', 'lobby-passphrase');
      return false;
    }
    return true;
  }

  function casualAvatar(nick: string): FanAvatar {
    return { ...avatar, hairStyle:account.user?avatar.hairStyle:preferredCut(nick), badgeText: avatar.badgeText.trim() || nick.slice(0, 8) };
  }

  async function authenticateHost(url: string, password: string, nick: string) {
    const casual = casualAvatar(nick);
    const response = await fetch(url + '/api/auth/host', {
      redirect: 'error',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-SyncStage-Version': clientVersion },
      body: JSON.stringify({ nickname: nick, hostPassword: password, avatar: applyFavoriteTeam(casual, favoriteTeam) }),
      signal: AbortSignal.timeout(10000),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error || '房主登录失败');
    if(!account.user)localStorage.setItem('syncstage_nick', nick);
    onAuthenticated({ ...data, serverUrl: url, e2eePassphrase: passphrase.trim(), casualAvatar: casual });
  }

  function revealConnectionDetails() {
    window.requestAnimationFrame(() => { if (details.current) details.current.open = true; });
  }

  function useLocalAddress(status: LocalServerStatus) {
    setTask('host');
    setHostSlot('lan');
    setExistingServer(true);
    setManualLocalUrl(status.localUrl);
    setHostCredential(localHostCredential(status));
    clearMessage();
  }

  async function startLocalServer({ enterRoom, nick = '', publicMode = hostSlot === 'home_wan' }: {
    enterRoom: boolean;
    nick?: string;
    publicMode?: boolean;
  }) {
    if (!desktop?.startLocalServer || connecting || update?.canEnter?.() === false) return;
    if (enterRoom && !validatePassphrase(requiresPassphrase)) return;
    clearMessage();
    setLocalBusy(true);
    setStarting(true);
    try {
      const status = await desktop.startLocalServer({
        publicMode, customPublicHost: publicMode ? customPublicHost.trim() : '',
      });
      setLocalServer(status);
      if (!status.running) {
        showError(status.lastError || '本机服务启动失败，请检查监听端口。');
        return;
      }
      if (publicMode && status.external) {
        showError('本机端口由另一份服务占用。可以进入已有服务，或停止它后重试公网开服。');
        revealConnectionDetails();
        return;
      }
      if (publicMode && (!status.publicUrl || status.upnpReport?.isCgnatSuspected
        || status.upnpReport?.failedPorts.includes('TCP ' + status.port))) {
        setNotice('本机服务已启动。请在连接详情核对公网地址与端口映射，也可以先进入本机服务。');
        revealConnectionDetails();
        return;
      }
      if (!enterRoom) {
        setNotice(publicMode ? '本机服务已启动，请在异网核验公网地址。' : '本机服务已启动。');
        revealConnectionDetails();
        return;
      }
      setStarting(false);
      setHostLogin(true);
      const healthData = await readHealth(status.localUrl);
      if (!validatePassphrase(Boolean(healthData.e2eeRequired))) return;
      // A different server now owns the port. Require a fresh, explicit login.
      const {value: password} = localHostCredential(status);
      if (!password) {
        useLocalAddress(status);
        showError('请输入已有服务的房主管理口令。', 'lobby-password');
        return;
      }
      await authenticateHost(status.localUrl, password, nick);
    } catch (cause) {
      showError(cause instanceof Error ? cause.message : '本机开服失败。');
    } finally {
      setStarting(false);
      setLocalBusy(false);
      setHostLogin(false);
    }
  }

  async function runLocalAction(action: () => Promise<void>) {
    if (connecting) return;
    clearMessage();
    setLocalBusy(true);
    try {
      await action();
    } catch (cause) {
      showError(cause instanceof Error ? cause.message : '操作失败，请重试。');
    } finally {
      setLocalBusy(false);
    }
  }

  function finishGuest(socket: Socket) {
    if (request.current !== socket) return false;
    request.current = null;
    socket.disconnect();
    setGuestStatus(null);
    return true;
  }

  function startGuestRequest(nick: string) {
    const socket = io(normalizedServer + '/lobby', {
      auth: { clientVersion },
      // A cancellable lobby request must not share the room's Socket.IO manager.
      transports: ['websocket', 'polling'], forceNew: true, autoConnect: false, reconnection: false, timeout: 8000,
    });
    const casual = casualAvatar(nick);
    const secret = passphrase.trim();
    request.current = socket;
    setGuestStatus('connecting');
    if(!account.user)localStorage.setItem('syncstage_nick', nick);

    socket.once('connect', () => {
      if (request.current === socket) socket.emit('lobby:knock', {
        nickname: nick, note: note.trim(), avatar: applyFavoriteTeam(casual, favoriteTeam),
      });
    });
    socket.on('lobby:status', (data: { hostOnline?: boolean }) => {
      if (request.current === socket) setGuestHostOnline(Boolean(data.hostOnline));
    });
    socket.on('lobby:waiting', (data: { hostOnline?: boolean }) => {
      if (request.current !== socket) return;
      setGuestHostOnline(Boolean(data.hostOnline));
      setGuestStatus('waiting');
    });
    socket.once('lobby:approved', (bundle: Omit<AuthSessionBundle, 'serverUrl' | 'e2eePassphrase' | 'casualAvatar'>) => {
      if (finishGuest(socket)) onAuthenticated({ ...bundle, serverUrl: normalizedServer, e2eePassphrase: secret, casualAvatar: casual });
    });
    socket.once('lobby:rejected', (data: { reason?: string }) => {
      if (finishGuest(socket)) showError(data?.reason || '房主暂未同意加入。');
    });
    socket.once('lobby:error', (data: { message?: string }) => {
      if (finishGuest(socket)) showError(data?.message || '发送入场请求失败。');
    });
    socket.once('connect_error', (cause: Error) => {
      if (finishGuest(socket)) showError(cause.message.startsWith('请先更新 SyncStage') ? cause.message : cause.message === 'timeout' ? '连接等候室超时，请重试。' : '无法连接等候室，请检查房间地址。');
    });
    socket.once('disconnect', () => {
      if (finishGuest(socket)) showError('等候室连接已断开，请重新请求加入。');
    });
    socket.connect();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (connecting || update?.canEnter?.() === false) return;
    clearMessage();
    const nick = nickname.trim() || (localCreate ? '房主' : '');
    if (!nick) return showError('请输入你的昵称。', 'lobby-nickname');
    if (localCreate) return startLocalServer({ enterRoom: true, nick });
    if (!normalizedServer) return showError('请填写有效的房间地址。', 'lobby-address');
    if (!validatePassphrase(requiresPassphrase)) return;
    if (task === 'host' && !hostPassword.trim()) return showError('请输入房主管理口令。', 'lobby-password');
    let healthData = checkedHealth?.data;
    if (!healthData) {
      setCheckingConnection(true);
      try {
        healthData = await readHealth(normalizedServer);
        setHealth({ url: normalizedServer, tick: healthTick, data: healthData });
      } catch {
        setHealth({ url: normalizedServer, tick: healthTick });
        return showError('房间服务未连通。请检查地址或让房主确认服务已启动。', 'lobby-address');
      } finally {
        setCheckingConnection(false);
      }
    }
    if (!validatePassphrase(Boolean(healthData.e2eeRequired))) return;
    if (task === 'guest') return startGuestRequest(nick);
    setHostLogin(true);
    try {
      await authenticateHost(normalizedServer, hostPassword.trim(), nick);
    } catch (cause) {
      showError(cause instanceof Error ? cause.message : '无法以房主身份进入房间。', 'lobby-password');
    } finally {
      setHostLogin(false);
    }
  }

  const openSecret = requiresPassphrase || secretOpen;
  const hostNeedsPassword = task === 'host' && !localCreate;
  const submitLabel = task === 'guest' ? '请求加入' : !localCreate ? '以房主身份进入'
    : slot === 'lan' && localServer?.external ? '连接已有服务' : '创建并进入房间';

  const entryExiting = entryPhase === 'exiting' || entryPhase === 'falling' || entryPhase === 'blackout';
  const entryDiving = entryPhase === 'falling' || entryPhase === 'blackout';

  return (
    <div
      className="lobby-home" data-background-motion={lobby}
      data-themed={Boolean(favoriteTeam)}
      data-entry-exiting={entryExiting}
      data-entry-diving={entryDiving}
    >
      <LobbyTeamBackdrop team={favoriteTeam} />
      <LobbyAsciiWordmark anchor={wordmarkAnchor} animated={lobby} accent={favoriteTeam?.jacketColor} logoUrl={favoriteTeam?.logoUrl} hue={favoriteTeam?.accentColor} />
      <header className="lobby-header">
        <span className="lobby-brand"><Film size={20} aria-hidden="true" /><span>SyncStage 3D</span></span>
        {(update?.version || update?.checkFailed) && (
          <button type="button" className="lobby-update-notice" aria-haspopup={update.version ? 'dialog' : undefined}
            disabled={connecting || entryExiting || update.disabled || update.checking}
            onClick={update.onClick}>
            {update.version ? <ArrowDownToLine size={16} aria-hidden="true"/> : <RefreshCw size={15} aria-hidden="true"/>}
            <span>{update.version ? `新版本 v${update.version}` : '检查更新失败'}</span>
            <span>{update.checking ? '检查中…' : update.version ? update.status || '查看更新' : '重试'}</span>
            <ArrowRight size={14} aria-hidden="true"/>
          </button>
        )}
        <div className="lobby-header__actions">
          {account.available && <AccountCenter model={account} nickname={nickname} disabled={connecting||entryExiting}
            onGo={intent=>{setLab(true);setDirected(intent)}}/>}
          <button type="button" className="lobby-toolbar-button" aria-label="设置" aria-haspopup="dialog" onClick={onOpenSettings}>
            <Settings2 size={17} aria-hidden="true" /><span>设置</span>
          </button>
          <FavoriteTeamPullCord team={favoriteTeam} onOpen={onOpenTeam} />
        </div>
      </header>

      <main className="lobby-home__content">
        <div className="lobby-intro">
          <h1>一起看，也一起聊<span>。</span></h1>
          <p>{lab ? '创建私人放映厅，或加入朋友的房间。' : '常规开房 · 局域网、家庭公网与云服务器'}</p>
        </div>
        <div className="lobby-columns">
          <section className="lobby-panel" aria-label="房间操作">
            {!lab && <div className="lobby-task-switch" role="group" aria-label="房间操作方式">
              <button type="button" aria-pressed={task === 'host'} disabled={connecting} onClick={() => switchTask('host')}><Plus size={17} /> 创建房间</button>
              <button type="button" aria-pressed={task === 'guest'} disabled={connecting} onClick={() => switchTask('guest')}><DoorOpen size={17} /> 加入房间</button>
            </div>}
            {lab ? <RoomLabEntry canEnter={update?.canEnter} accountHosting={!!(account.user?.mailEnabled||account.policy?.mailEnabled)}
              directed={directed} viewer={account.user?.handle} onConsume={()=>{setDirected(undefined);clearInvite()}}
              canHost={account.user?.links.some(item=>!!item.active)} signedIn={!!account.user} avatar={avatar} team={favoriteTeam} nickname={nickname} onNickname={setNickname}
              onClassic={(address,mode) => {
                clearMessage();
                if (address) {
                  const [url,hash] = address.split('#');
                  setPassphrase(new URLSearchParams(hash || '').get('e2ee') || '');
                  setTask('guest');
                  setUrls(previous => ({...previous,[guestSlot]:url}));
                } else {
                  setTask('host');
                  setHostSlot(mode ?? 'lan');
                  setHostCredential({url:'',value:''});
                  setExistingServer(false);
                  setManualLocalUrl('');
                }
                setLab(false);
              }}
              enter={onAuthenticated} onBusy={setLabBusy}/> :
            <form key={task} ref={form} onSubmit={submit} className="lobby-form" aria-label={task === 'host' ? '创建房间' : '加入房间'}>
              <fieldset disabled={connecting} className="lobby-form-fields">
                {task === 'host' && <>
                  <label className="lobby-field" htmlFor="lobby-nickname">你的昵称
                    <input id="lobby-nickname" autoComplete="nickname" value={nickname} maxLength={20} onChange={event => setNickname(event.target.value)} placeholder={localCreate ? '房主' : '输入你的昵称'} />
                  </label>
                  <div>
                    <ConnectionChoices slot={slot} onChange={switchSlot} title="连接方式" />
                    <p className="lobby-muted mt-2">{connections.find(connection => connection.id === slot)?.description}</p>
                  </div>
                </>}

                {!localCreate && <div className="lobby-address">
                  <label className="lobby-field" htmlFor="lobby-address">{task === 'guest' ? '房间地址' : '服务器地址'}
                    <input id="lobby-address" value={serverUrl} onChange={event => updateUrl(event.target.value)}
                      placeholder={task === 'guest' ? '粘贴房间地址或邀请链接' : '填写已有服务器的地址'} autoComplete="off" spellCheck={false} />
                  </label>
                  <div className="lobby-health">
                    <span role="status" data-health={checkedHealth?.data ? 'ok' : checkedHealth ? 'fail' : 'idle'}>
                      {!normalizedServer ? '等待填写地址' : !checkedHealth ? '正在检查连接…' : checkedHealth.data
                        ? (task === 'guest' && !checkedHealth.data.hostOnline ? '服务可连接 · 房主暂未在线' : '房间服务可连接') : '房间服务未连通'}
                    </span>
                    <button type="button" className="lobby-icon-button" aria-label="重新检查连接" title="重新检查连接"
                      disabled={!normalizedServer} onClick={() => { clearMessage(); setHealthTick(value => value + 1); }}><RefreshCw size={15} /></button>
                  </div>
                </div>}

                {task === 'guest' && (
                  <label className="lobby-field" htmlFor="lobby-nickname">你的昵称
                    <input id="lobby-nickname" autoComplete="nickname" value={nickname} maxLength={20} onChange={event => setNickname(event.target.value)} placeholder="输入你的昵称" />
                  </label>
                )}
                {hostNeedsPassword && <label className="lobby-field" htmlFor="lobby-password">房主管理口令
                  <input id="lobby-password" type="password" autoComplete="off" value={hostPassword}
                    onChange={event => setHostCredential({url:normalizedServer,value:event.target.value})} placeholder="输入服务器的管理口令" />
                </label>}

                <div className="lobby-disclosure">
                  <div className="lobby-encryption">
                    <Lock size={16} aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <strong>端到端加密</strong>
                      <span className="lobby-muted ml-2">{passphrase.trim() ? '已设置暗语' : requiresPassphrase ? '需要暗语' : '未设置暗语'}</span>
                    </div>
                    {!requiresPassphrase && <button type="button" className="lobby-button" aria-expanded={openSecret}
                      aria-controls="lobby-secret-options" onClick={() => setSecretOpen(value => !value)}>{openSecret ? '收起' : '设置暗语'}</button>}
                  </div>
                  <div id="lobby-secret-options" hidden={!openSecret}>
                    <div className="lobby-disclosure__body">
                      <label className="lobby-field" htmlFor="lobby-passphrase">加密暗语 <small>{requiresPassphrase ? '必填，至少 6 位' : '可选'}</small>
                        <span className="lobby-secret-input">
                          <input id="lobby-passphrase" type="password" value={passphrase} onChange={event => setPassphrase(event.target.value)}
                            autoComplete="off" placeholder={task === 'guest' ? '输入房主提供的暗语' : '输入和朋友约定的暗语'} />
                          {task === 'host' && <button className="lobby-button" type="button" onClick={() => setPassphrase(generateRandomPassphrase())}><Dices size={16} /> 随机</button>}
                        </span>
                      </label>
                      <p className="lobby-muted">暗语与房主管理口令分开，请与朋友保持一致。{keyFingerprint ? ' 指纹 #' + keyFingerprint : ''}</p>
                    </div>
                  </div>
                </div>

                {task === 'host' && slot === 'cloud' && <LobbyDeployGuide />}
                {(task === 'guest' || (desktopMode && slot !== 'cloud') || !desktopMode) && (
                  <details className="lobby-disclosure">
                    <summary>{task === 'guest' ? '更多加入选项' : '高级网络设置'} <ChevronDown size={15} /></summary>
                    <div className="lobby-disclosure__body">
                      {task === 'guest' && <>
                        <label className="lobby-field" htmlFor="lobby-note">敲门备注 <small>可选</small>
                          <input id="lobby-note" value={note} maxLength={50} onChange={event => setNote(event.target.value)} placeholder="仅房主审核时可见" />
                        </label>
                        <ConnectionChoices slot={slot} onChange={switchSlot} title="地址类型" />
                      </>}
                      {task === 'host' && desktopMode && slot !== 'cloud' && (
                        <label className="flex min-h-10 items-center gap-2 text-sm">
                          <input type="checkbox" checked={existingServer} onChange={event => {
                            setExistingServer(event.target.checked); setManualLocalUrl(''); setHostCredential({url:'',value:''}); clearMessage();
                          }} /> 使用已有服务器
                        </label>
                      )}
                      {localCreate && slot === 'home_wan' && <>
                        <label className="lobby-field" htmlFor="lobby-ddns">自定义域名 <small>可选</small>
                          <input id="lobby-ddns" value={customPublicHost} onChange={event => setCustomPublicHost(event.target.value)} placeholder="留空时自动探测公网 IPv4" />
                        </label>
                        <button type="button" className="lobby-button" onClick={() => void startLocalServer({ enterRoom: false })}>只启动服务</button>
                      </>}
                      {!(task === 'host' && slot === 'cloud') && <LobbyDeployGuide />}
                    </div>
                  </details>
                )}

                {task === 'host' && localServer?.running && (
                  <details ref={details} className="lobby-disclosure">
                    <summary>连接详情 <span className="lobby-online">本机服务运行中</span><ChevronDown size={15} /></summary>
                    <LobbyConnectionDetails status={localServer} busy={connecting}
                      onUseLocalAddress={() => useLocalAddress(localServer)}
                      onSwitchToLan={localServer.publicMode && !localServer.external ? () => {
                        switchSlot('lan');
                        setExistingServer(false);
                        void startLocalServer({ enterRoom: false, publicMode: false });
                      } : undefined}
                      onOpenFirewall={openFirewallPorts && (() => void runLocalAction(async () => {
                        const response = await openFirewallPorts();
                        if (!response.ok) throw new Error(response.error || 'Windows 防火墙规则未添加。');
                        setNotice('Windows 防火墙放行规则已添加。');
                      }))}
                      onPickMovies={pickMoviesFolder && (() => void runLocalAction(async () => {
                        const response = await pickMoviesFolder();
                        if (response?.status) setLocalServer(response.status);
                      }))}
                      onStop={!localServer.external && stopLocalServer ? () => void runLocalAction(async () => {
                        const status = await stopLocalServer();
                        setHostCredential({url:'',value:''});
                        setLocalServer(status);
                        setHealthTick(value => value + 1);
                        setNotice(status.running ? '本机服务仍在运行。' : '本机服务已停止。');
                      }) : undefined} />
                  </details>
                )}
              </fieldset>

              {error && <p className="lobby-message lobby-message--error" role="alert">{error}</p>}
              {notice && <p className="lobby-message" role="status">{notice}</p>}
              {guestStatus ? (
                <div className="lobby-waiting" role="status">
                  <div><Loader2 size={16} className="lobby-spin" aria-hidden="true" />
                    {guestStatus === 'connecting' ? '正在连接等候室…' : '正在等待房主同意…'}</div>
                  {guestStatus === 'waiting' && !guestHostOnline && <p className="lobby-muted">房主暂未在线。</p>}
                  <button type="button" className="lobby-button" onClick={() => {
                    if (request.current && finishGuest(request.current)) setNotice('已取消请求。');
                  }}>取消请求</button>
                </div>
              ) : (
                <button type="submit" className="lobby-submit" disabled={connecting}>
                  {(starting || hostLogin || checkingConnection) && <Loader2 size={17} className="lobby-spin" aria-hidden="true" />}
                  {starting ? '正在启动房间…' : checkingConnection ? '正在检查连接…' : hostLogin ? '正在验证房主身份…' : submitLabel}
                  {!connecting && <ArrowRight size={17} aria-hidden="true" />}
                </button>
              )}
            </form>}
            {coordinator && !lab && <button type="button" className="lobby-button mt-3" disabled={connecting}
              onClick={()=>setLab(true)}>返回首页</button>}
          </section>

          <aside className="lobby-screen lobby-screen--wordmark">
            <div className="lobby-screen__wordmark" data-wordmark-anchor="true" ref={wordmarkAnchor} aria-hidden="true" />
          </aside>
        </div>
      </main>
      {appVersion && <span aria-label={'当前版本 ' + appVersion} className="lobby-version">v{appVersion}</span>}
    </div>
  );
}
