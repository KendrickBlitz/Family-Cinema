import { normalizeServerAddress } from '../utils/serverAddress';
import React, { useCallback, useEffect, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  Server,
  ShieldCheck,
  DoorOpen,
  KeyRound,
  Loader2,
  CheckCircle2,
  XCircle,
  Wifi,
  Home,
  Cloud,
  Lock,
  Dices,
  Rocket,
  Square,
  FolderOpen,
  Copy,
  RefreshCw,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Check,
} from 'lucide-react';
import type { AuthSessionBundle, FanAvatar } from '../types';
import { computeE2eeFingerprint, generateRandomPassphrase } from '../utils/e2eeCrypto';

interface JoinLobbyModalProps {
  onAuthenticated: (bundle: AuthSessionBundle) => void;
}

type EndpointSlot = 'lan' | 'home_wan' | 'cloud';

const PRESET_JACKETS = ['#ef4444', '#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899'];
const PRESET_STICKS = ['#22d3ee', '#a855f7', '#facc15', '#4ade80', '#fb7185'];

const LEGACY_PLACEHOLDERS = new Set([
  'https://192.168.1.50:8443',
  'https://home.example.com:8443',
  'https://cinema.example.com',
]);

function extractHashE2eeKey(): string {
  if (typeof window === 'undefined') return '';
  const hash = window.location.hash || '';
  const m = /e2ee=([^&]+)/.exec(hash);
  if (m && m[1]) {
    const decoded = decodeURIComponent(m[1]);
    // 提取到内存后立即擦除地址栏锚点，防止截屏外泄（且 # 锚点永不通过 HTTP 发送给服务器）
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    return decoded;
  }
  return '';
}

function isDesktopApp(): boolean {
  return typeof window !== 'undefined' && Boolean(window.syncstageDesktop?.startLocalServer);
}

function getInitialSlotUrls(): Record<EndpointSlot, string> {
  const isHttp = typeof window !== 'undefined' && window.location.protocol.startsWith('http');
  const defaultLocal = isHttp && !window.syncstageDesktop?.isDesktop
    ? window.location.port === '5173'
      ? 'http://localhost:3001'
      : window.location.origin
    : 'http://127.0.0.1:3001';

  const savedLan = localStorage.getItem('syncstage_url_lan') || '';
  const savedHome = localStorage.getItem('syncstage_url_home_wan') || '';
  const savedCloud = localStorage.getItem('syncstage_url_cloud') || '';

  return {
    lan: savedLan && !LEGACY_PLACEHOLDERS.has(savedLan) ? savedLan : defaultLocal,
    home_wan: savedHome && !LEGACY_PLACEHOLDERS.has(savedHome) ? savedHome : '',
    cloud: savedCloud && !LEGACY_PLACEHOLDERS.has(savedCloud) ? savedCloud : '',
  };
}

function getInitialSlot(): EndpointSlot {
  const saved = localStorage.getItem('syncstage_active_slot') as EndpointSlot | null;
  if (saved === 'lan' || saved === 'home_wan' || saved === 'cloud') {
    const urls = getInitialSlotUrls();
    if (urls[saved]) return saved;
  }
  return 'lan';
}

export const JoinLobbyModal: React.FC<JoinLobbyModalProps> = ({ onAuthenticated }) => {
  const desktopMode = isDesktopApp();

  const [slot, setSlot] = useState<EndpointSlot>(getInitialSlot);
  const [slotUrls, setSlotUrls] = useState<Record<EndpointSlot, string>>(getInitialSlotUrls);
  const [healthTick, setHealthTick] = useState(0);

  const [serverReachable, setServerReachable] = useState<'idle' | 'checking' | 'ok' | 'fail'>('checking');
  const [hostOnline, setHostOnline] = useState<boolean>(false);
  const [detectedLan, setDetectedLan] = useState<boolean>(false);
  const [serverRequiresE2ee, setServerRequiresE2ee] = useState<boolean>(false);

  const [e2eePassphrase, setE2eePassphrase] = useState<string>(() => extractHashE2eeKey());
  const [keyFingerprint, setKeyFingerprint] = useState<string>('');

  const [tab, setTab] = useState<'guest' | 'host'>(() => (desktopMode ? 'host' : 'guest'));
  const [nickname, setNickname] = useState<string>(() => localStorage.getItem('syncstage_nick') || '');
  const [note, setNote] = useState<string>('');
  const [hostPassword, setHostPassword] = useState<string>('');

  const [avatar, setAvatar] = useState<FanAvatar>({
    jacketColor: '#3b82f6',
    hairStyle: 0,
    accessory: 'none',
    glowstickColor: '#22d3ee',
    badgeText: '',
  });

  const [waitingKnockId, setWaitingKnockId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [lobbySocket, setLobbySocket] = useState<Socket | null>(null);

  // Desktop embedded local server state
  const [localSrv, setLocalSrv] = useState<LocalServerStatus | null>(null);
  const [localBusy, setLocalBusy] = useState<boolean>(false);
  const [customPublicHost, setCustomPublicHost] = useState<string>('');
  const [firewallMsg, setFirewallMsg] = useState<string | null>(null);
  const [copiedText, setCopiedText] = useState<string | null>(null);

  // Cloud / deployment guide panel
  const [showDeployGuide, setShowDeployGuide] = useState<boolean>(false);
  const [cloudGuideHost, setCloudGuideHost] = useState<string>('');
  const [cloudGuideDomain, setCloudGuideDomain] = useState<string>('');

  const serverUrl = slotUrls[slot];
  const normalizedServer = normalizeServerAddress(serverUrl, slot);
  const mustHaveE2ee = slot === 'cloud' || serverRequiresE2ee;

  const markCopied = (tag: string, text: string) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedText(tag);
      window.setTimeout(() => setCopiedText((prev) => (prev === tag ? null : prev)), 2200);
    });
  };

  // Load desktop local server status on mount
  const refreshLocalServerStatus = useCallback(async () => {
    if (!window.syncstageDesktop?.getLocalServerStatus) return null;
    try {
      const st = await window.syncstageDesktop.getLocalServerStatus();
      setLocalSrv(st);
      if (st.customPublicHost) {
        setCustomPublicHost((prev) => prev || st.customPublicHost || '');
      }
      if (st.running) {
        setSlotUrls((prev) => {
          const next = {
            ...prev,
            lan: st.localUrl,
            ...(st.publicUrl ? { home_wan: st.publicUrl } : {}),
          };
          localStorage.setItem('syncstage_url_lan', st.localUrl);
          if (st.publicUrl) localStorage.setItem('syncstage_url_home_wan', st.publicUrl);
          return next;
        });
        if (!st.external && st.hostPassword) {
          setHostPassword((prev) => prev || st.hostPassword);
        }
        setHealthTick((t) => t + 1);
      }
      return st;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    refreshLocalServerStatus();
  }, [refreshLocalServerStatus]);

  useEffect(() => {
    let cancelled = false;
    if (!e2eePassphrase.trim()) {
      setKeyFingerprint('');
      return;
    }
    computeE2eeFingerprint(e2eePassphrase.trim()).then((fp) => {
      if (!cancelled) setKeyFingerprint(fp);
    });
    return () => {
      cancelled = true;
    };
  }, [e2eePassphrase]);

  const updateCurrentUrl = (val: string) => {
    const hashAt = val.indexOf('#');
    if (hashAt >= 0) {
      const key = new URLSearchParams(val.slice(hashAt + 1)).get('e2ee');
      if (key) setE2eePassphrase(key);
      val = val.slice(0, hashAt);
    }
    setSlotUrls((prev) => {
      const next = { ...prev, [slot]: val };
      localStorage.setItem(`syncstage_url_${slot}`, val);
      return next;
    });
  };

  const switchSlot = (nextSlot: EndpointSlot) => {
    if (waitingKnockId) return;
    setSlot(nextSlot);
    localStorage.setItem('syncstage_active_slot', nextSlot);
    setErrorMsg(null);
  };

  useEffect(() => {
    if (!normalizedServer) {
      setServerReachable('idle');
      setHostOnline(false);
      setServerRequiresE2ee(slot === 'cloud');
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setServerReachable('checking');

    const timer = window.setTimeout(() => {
      fetch(`${normalizedServer}/api/health`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]) })
        .then((r) => r.json())
        .then((data) => {
          if (cancelled) return;
          if (data?.status === 'ok' && data?.service === 'SyncStage-3D') {
            setServerReachable('ok');
            setHostOnline(Boolean(data.hostOnline));
            setDetectedLan(Boolean(data.clientIsLan));
            setServerRequiresE2ee(Boolean(data.e2eeRequired));
          } else {
            setServerReachable('fail');
          }
        })
        .catch(() => {
          if (!cancelled) setServerReachable('fail');
        });
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [normalizedServer, slot, healthTick]);

  useEffect(() => {
    return () => {
      lobbySocket?.disconnect();
    };
  }, [lobbySocket]);

  const performHostAuth = async (targetUrl: string, pwd: string, nick: string, e2eeKey: string) => {
    const cleanUrl = targetUrl.trim().replace(/\/+$/, '');
    const resp = await fetch(`${cleanUrl}/api/auth/host`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nickname: nick,
        hostPassword: pwd,
        avatar: {
          ...avatar,
          badgeText: avatar.badgeText.trim() || nick.slice(0, 8),
        },
      }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data?.error || '房主登录失败');
    }
    onAuthenticated({
      ...data,
      serverUrl: cleanUrl,
      e2eePassphrase: e2eeKey,
    });
  };

  // 一键在本机启动内置服务器（支持局域网模式 & 家庭公网 IP 一键开服模式）
  const handleOneClickLocalHost = async (autoEnter: boolean, publicMode = false) => {
    if (!window.syncstageDesktop?.startLocalServer) return;
    setErrorMsg(null);
    setFirewallMsg(null);
    setLocalBusy(true);
    try {
      const st = await window.syncstageDesktop.startLocalServer({
        publicMode,
        customPublicHost: publicMode ? customPublicHost.trim() : '',
      });
      setLocalSrv(st);
      if (!st.running) {
        setErrorMsg(st.lastError || '本机服务器启动失败，请检查 3001 端口是否被占用');
        return;
      }

      setSlot('lan');
      localStorage.setItem('syncstage_active_slot', 'lan');
      setSlotUrls((prev) => {
        const next = {
          ...prev,
          lan: st.localUrl,
          ...(st.publicUrl ? { home_wan: st.publicUrl } : {}),
        };
        localStorage.setItem('syncstage_url_lan', st.localUrl);
        if (st.publicUrl) localStorage.setItem('syncstage_url_home_wan', st.publicUrl);
        return next;
      });
      setTab('host');
      if (!st.external && st.hostPassword) {
        setHostPassword(st.hostPassword);
      }
      setServerReachable('ok');
      setDetectedLan(true);
      setServerRequiresE2ee(false);
      setHealthTick((t) => t + 1);

      if (publicMode && st.external) {
        setErrorMsg('本机端口由另一份放映厅服务占用。请在那份服务中配置公网，或停止它后用本程序开服。');
        return;
      }
      if (publicMode && (!st.publicUrl || st.upnpReport?.isCgnatSuspected ||
          st.upnpReport?.failedPorts.includes(`TCP ${st.port}`))) {
        setErrorMsg(`本机服务已启动。请先核对上方公网地址，并用异网设备访问 /api/health。若已手动转发 TCP ${st.port}，可在下方以房主身份进入。`);
        return;
      }
      if (autoEnter) {
        const effectiveNick = nickname.trim() || '房主';
        setNickname(effectiveNick);
        localStorage.setItem('syncstage_nick', effectiveNick);
        const effectivePwd = st.external ? hostPassword.trim() || st.hostPassword : st.hostPassword;
        if (!effectivePwd) {
          setErrorMsg('检测到外部已有服务在运行，请在下方输入对应的房主管理口令后点击开房');
          return;
        }
        await performHostAuth(st.localUrl, effectivePwd, effectiveNick, e2eePassphrase.trim());
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '本机开服失败');
    } finally {
      setLocalBusy(false);
    }
  };

  const handleOpenFirewall = async () => {
    if (!window.syncstageDesktop?.openFirewallPorts) return;
    setFirewallMsg('正在请求管理员权限添加 Windows 防火墙放行规则...');
    const res = await window.syncstageDesktop.openFirewallPorts();
    if (res.ok) {
      setFirewallMsg('✅ 已放行 Windows 防火墙 TCP 3001/7880/7881 与 UDP 7882/3478 端口！');
    } else {
      setFirewallMsg(`⚠️ 防火墙未放行：${res.error || '请手动允许应用通过防火墙'}`);
    }
  };

  const handleStopLocalServer = async () => {
    if (!window.syncstageDesktop?.stopLocalServer) return;
    setLocalBusy(true);
    try {
      const st = await window.syncstageDesktop.stopLocalServer();
      setLocalSrv(st);
      setHealthTick((t) => t + 1);
    } finally {
      setLocalBusy(false);
    }
  };

  const handlePickMoviesFolder = async () => {
    if (!window.syncstageDesktop?.pickMoviesFolder) return;
    setLocalBusy(true);
    try {
      const res = await window.syncstageDesktop.pickMoviesFolder();
      if (res?.status) {
        setLocalSrv(res.status);
        setHealthTick((t) => t + 1);
      }
    } finally {
      setLocalBusy(false);
    }
  };

  const handleGuestKnock = (e: React.FormEvent) => {
    e.preventDefault();
    if (!normalizedServer) {
      setErrorMsg('请先填写房主发给你的服务器地址（例如 http://192.168.x.x:3001 或云域名）');
      return;
    }
    const cleanNick = nickname.trim();
    const cleanE2ee = e2eePassphrase.trim();
    if (!cleanNick) {
      setErrorMsg('请输入你的昵称');
      return;
    }
    if (mustHaveE2ee && cleanE2ee.length < 6) {
      setErrorMsg('云服务器零知识模式下必须填写至少 6 位的端到端加密暗语（请向房主索取，该暗语永不发往云服务器）');
      return;
    }
    setErrorMsg(null);
    localStorage.setItem('syncstage_nick', cleanNick);

    lobbySocket?.disconnect();
    const sock = io(`${normalizedServer}/lobby`, {
      transports: ['websocket', 'polling'],
    });
    setLobbySocket(sock);
    setSubmitting(true);

    const finalAvatar: FanAvatar = {
      ...avatar,
      badgeText: avatar.badgeText.trim() || cleanNick.slice(0, 8),
    };

    sock.on('connect', () => {
      sock.emit('lobby:knock', {
        nickname: cleanNick,
        note: note.trim(),
        avatar: finalAvatar,
      });
    });

    sock.on('lobby:status', (d: { hostOnline: boolean }) => {
      setHostOnline(Boolean(d?.hostOnline));
    });

    sock.on('lobby:waiting', (d: { knockId: string; hostOnline: boolean }) => {
      setSubmitting(false);
      setWaitingKnockId(d.knockId);
      setHostOnline(Boolean(d.hostOnline));
      setStatusMsg('已敲门！正在等候室等待房主实时审核放行...');
    });

    sock.on('lobby:approved', (bundle: Omit<AuthSessionBundle, 'serverUrl' | 'e2eePassphrase'>) => {
      sock.disconnect();
      onAuthenticated({
        ...bundle,
        serverUrl: normalizedServer,
        e2eePassphrase: cleanE2ee,
      });
    });

    sock.on('lobby:rejected', (d: { reason?: string }) => {
      setWaitingKnockId(null);
      setSubmitting(false);
      setStatusMsg(null);
      setErrorMsg(d?.reason || '房主拒绝了本次入场请求');
      sock.disconnect();
    });

    sock.on('connect_error', () => {
      setSubmitting(false);
      setWaitingKnockId(null);
      setErrorMsg('无法连接到目标服务器，请检查地址是否正确或确认房主已开服');
    });
  };

  const handleHostLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!normalizedServer) {
      setErrorMsg(
        desktopMode
          ? '请先点击上方「一键本机开服」，或填入你部署好的云服务器地址'
          : '请填写服务器地址'
      );
      return;
    }
    const cleanNick = nickname.trim();
    const cleanE2ee = e2eePassphrase.trim();
    if (!cleanNick || !hostPassword) {
      setErrorMsg('请输入房主昵称与服务器管理口令');
      return;
    }
    if (mustHaveE2ee && cleanE2ee.length < 6) {
      setErrorMsg('云服务器零知识模式下必须设置至少 6 位的端到端加密暗语（或点击右侧骰子一键生成随机密钥）');
      return;
    }
    setErrorMsg(null);
    setSubmitting(true);
    localStorage.setItem('syncstage_nick', cleanNick);

    try {
      await performHostAuth(normalizedServer, hostPassword, cleanNick, cleanE2ee);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '无法连接目标服务器，请检查服务器 URL');
      setSubmitting(false);
    }
  };

  const cloudDeployScript = [
    '# 1) 在你的 Linux 云服务器（已装 Docker）中进入项目目录并初始化',
    'chmod +x scripts/init.sh scripts/verify.sh && ./scripts/init.sh',
    '# 2) 切换为云服务器零知识 E2EE 模式',
    `sed -i 's|^DEPLOY_MODE=.*|DEPLOY_MODE=cloud|' .env`,
    `sed -i 's|^CLOUD_FORCE_E2EE=.*|CLOUD_FORCE_E2EE=true|' .env`,
    `sed -i 's|^HTTPS_PORT=.*|HTTPS_PORT=443|' .env`,
    cloudGuideDomain.trim()
      ? `sed -i 's|^DOMAIN=.*|DOMAIN=${cloudGuideDomain.trim()}|' .env`
      : `# 如有域名请将 DOMAIN 改为你的域名，无域名可直接用公网 IP`,
    cloudGuideHost.trim()
      ? `sed -i 's|^PUBLIC_IP=.*|PUBLIC_IP=${cloudGuideHost.trim()}|' .env`
      : `# PUBLIC_IP 已在 init.sh 中自动探测，如需手动覆盖可编辑 .env`,
    '# 3) 刷新配置并启动全部容器（Caddy + LiveKit + SyncStage）',
    './scripts/init.sh && docker compose up -d --build && ./scripts/verify.sh',
  ].join('\n');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/95 p-4 overflow-y-auto">
      <div className="w-full max-w-xl rounded-2xl border border-zinc-800 bg-zinc-900/95 p-5 shadow-2xl my-auto">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h1 className="text-xl font-bold text-white tracking-tight">SyncStage 3D · 零知识私人放映厅</h1>
            <p className="text-xs text-zinc-400 mt-0.5">
              本机一键开服 · 局域网千兆直连 · 本地电影库放映 · 云服务器 E2EE 大包间
            </p>
          </div>
          <ShieldCheck className="w-7 h-7 text-emerald-400 shrink-0" />
        </div>

        {/* 桌面端专属：内置本机服务器一键开服区 */}
        {desktopMode && (
          <div className="mb-3 rounded-xl border border-sky-500/40 bg-gradient-to-br from-sky-950/60 via-zinc-950/90 to-emerald-950/40 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Rocket className="w-4 h-4 text-sky-400 shrink-0" />
                <span className="text-xs font-semibold text-white">
                  本机 Windows 一键开服（无需 Docker / 无需手填地址）
                </span>
              </div>
              {localSrv?.running ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 border border-emerald-500/50 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  运行中
                </span>
              ) : (
                <span className="text-[11px] text-zinc-400">未启动</span>
              )}
            </div>

            {!localSrv?.running ? (
              <div className="space-y-2">
                <p className="text-[11px] text-zinc-300 leading-relaxed">
                  把当前电脑当服务器：支持<strong>局域网一键开服</strong>与<strong>家庭公网 IP 一键开服</strong>（自动探测公网 IP、自动尝试路由器 UPnP 映射端口、自动配置 LiveKit 公网双向中继）。
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={localBusy}
                    onClick={() => handleOneClickLocalHost(true, false)}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-sky-600 to-emerald-600 hover:from-sky-500 hover:to-emerald-500 disabled:opacity-60 py-2.5 px-3 text-xs font-semibold text-white shadow-lg transition"
                  >
                    {localBusy ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" /> 启动中...
                      </>
                    ) : (
                      <>
                        <Rocket className="w-4 h-4" /> 一键局域网开服并进房
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={localBusy}
                    onClick={() => handleOneClickLocalHost(true, true)}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-500 hover:to-orange-500 disabled:opacity-60 py-2.5 px-3 text-xs font-semibold text-white shadow-lg transition"
                  >
                    {localBusy ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" /> 探测公网 & UPnP...
                      </>
                    ) : (
                      <>
                        <Home className="w-4 h-4" /> 一键家庭公网开服并进房
                      </>
                    )}
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={customPublicHost}
                    onChange={(e) => setCustomPublicHost(e.target.value)}
                    placeholder="可选：填写家宽 DDNS 域名（留空则自动探测家庭公网 IPv4）"
                    className="flex-1 rounded-lg bg-zinc-950/90 border border-zinc-800 px-2.5 py-1.5 text-[11px] text-zinc-200 focus:border-amber-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={localBusy}
                    onClick={() => handleOneClickLocalHost(false, true)}
                    className="shrink-0 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-60 px-2.5 py-1.5 text-[11px] font-medium text-amber-200 border border-zinc-700 transition"
                  >
                    仅开公网服查看地址
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2 text-[11px]">
                {localSrv.publicMode && (
                  <div className="rounded-lg bg-amber-950/50 border border-amber-500/60 p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-amber-200">
                        🌐 家庭公网模式已就绪 · 发给外网好友的加入地址
                      </span>
                      <button
                        type="button"
                        disabled={localBusy}
                        onClick={() => handleOneClickLocalHost(false, false)}
                        className="rounded bg-zinc-900 hover:bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-300 border border-zinc-700"
                      >
                        切回局域网模式
                      </button>
                    </div>
                    {localSrv.publicUrl ? (
                      <div className="flex items-center justify-between gap-1.5 rounded bg-zinc-950/90 border border-amber-700/50 px-2 py-1">
                        <code className="text-amber-300 font-mono truncate">{localSrv.publicUrl}</code>
                        <button
                          type="button"
                          onClick={() => markCopied('pub', localSrv.publicUrl!)}
                          className="shrink-0 inline-flex items-center gap-1 rounded bg-amber-600 hover:bg-amber-500 px-2 py-0.5 text-[10px] font-semibold text-white"
                        >
                          {copiedText === 'pub' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          {copiedText === 'pub' ? '已复制公网地址' : '复制公网地址'}
                        </button>
                      </div>
                    ) : (
                      <div className="text-rose-300">未探测到公网 IPv4，请检查网络连接或手动填写公网 IP/DDNS 后重开</div>
                    )}

                    {localSrv.upnpReport && (
                      <div
                        className={`rounded px-2 py-1 text-[10px] leading-relaxed ${
                          localSrv.upnpReport.isCgnatSuspected
                            ? 'bg-rose-950/70 text-rose-200 border border-rose-700/60'
                            : localSrv.upnpReport.failedPorts.length === 0
                            ? 'bg-emerald-950/70 text-emerald-200 border border-emerald-700/50'
                            : 'bg-zinc-950/80 text-zinc-300 border border-zinc-800'
                        }`}
                      >
                        <div>{localSrv.upnpReport.note}</div>
                        {localSrv.upnpReport.failedPorts.length > 0 && (
                          <div className="mt-1 text-zinc-400">
                            路由器手动端口转发目标内网 IP：<code className="text-zinc-200">{localSrv.lanIp}</code> · 端口：
                            <code className="text-amber-200">TCP {localSrv.port}, 7880, 7881</code> +{' '}
                            <code className="text-sky-300">UDP 7882, 3478</code>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                      <span className="text-[10px] text-zinc-300">
                        💡 <strong>外网好友也能直接投屏</strong>：好友无需公网 IP/端口映射，用 <strong>SyncStage3D 桌面端</strong> 进房、房主点「批准+可投屏」即可双向 60fps 投屏！
                      </span>
                      <button
                        type="button"
                        onClick={handleOpenFirewall}
                        className="shrink-0 rounded bg-sky-700 hover:bg-sky-600 px-2 py-0.5 text-[10px] font-medium text-white"
                      >
                        🛡️ 一键放行 Windows 防火墙
                      </button>
                    </div>
                    {firewallMsg && <div className="text-[10px] text-sky-200">{firewallMsg}</div>}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div className="rounded-lg bg-zinc-950/80 border border-zinc-800 p-2">
                    <div className="text-zinc-400 mb-0.5">同 Wi-Fi / 局域网好友加入地址</div>
                    <div className="flex items-center justify-between gap-1.5">
                      <code className="text-emerald-300 font-mono truncate">{localSrv.lanUrl}</code>
                      <button
                        type="button"
                        onClick={() => markCopied('lan', localSrv.lanUrl)}
                        className="shrink-0 inline-flex items-center gap-1 rounded bg-zinc-800 hover:bg-zinc-700 px-1.5 py-0.5 text-[10px] text-zinc-200"
                      >
                        {copiedText === 'lan' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                        {copiedText === 'lan' ? '已复制' : '复制'}
                      </button>
                    </div>
                  </div>
                  <div className="rounded-lg bg-zinc-950/80 border border-zinc-800 p-2">
                    <div className="text-zinc-400 mb-0.5">本机房主口令 (已自动填入)</div>
                    <div className="flex items-center justify-between gap-1.5">
                      <code className="text-amber-300 font-mono truncate">{localSrv.hostPassword}</code>
                      <button
                        type="button"
                        onClick={() => markCopied('pwd', localSrv.hostPassword)}
                        className="shrink-0 inline-flex items-center gap-1 rounded bg-zinc-800 hover:bg-zinc-700 px-1.5 py-0.5 text-[10px] text-zinc-200"
                      >
                        {copiedText === 'pwd' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                        {copiedText === 'pwd' ? '已复制' : '复制'}
                      </button>
                    </div>
                  </div>
                </div>

                {!localSrv.publicMode && !localSrv.external && (
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-amber-950/30 border border-amber-800/50 px-2.5 py-1.5">
                    <span className="text-[10px] text-amber-200/90">
                      需要外网朋友直连？一键切换为家庭公网 IP 开服（自动 UPnP 映射 + 好友双向投屏）
                    </span>
                    <button
                      type="button"
                      disabled={localBusy}
                      onClick={() => handleOneClickLocalHost(false, true)}
                      className="shrink-0 rounded bg-amber-600 hover:bg-amber-500 px-2 py-0.5 text-[10px] font-semibold text-white"
                    >
                      切到家庭公网模式
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zinc-950/60 border border-zinc-800/80 px-2.5 py-1.5">
                  <div className="flex items-center gap-1.5 min-w-0 flex-1 text-zinc-300">
                    <FolderOpen className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span className="truncate" title={localSrv.moviesDir}>
                      电影库目录：{localSrv.moviesDir}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={localBusy}
                      onClick={handlePickMoviesFolder}
                      className="rounded bg-zinc-800 hover:bg-zinc-700 px-2 py-0.5 text-[11px] text-zinc-200"
                    >
                      更换目录
                    </button>
                    {!localSrv.external && (
                      <button
                        type="button"
                        disabled={localBusy}
                        onClick={handleStopLocalServer}
                        className="inline-flex items-center gap-1 rounded bg-rose-900/70 hover:bg-rose-800 px-2 py-0.5 text-[11px] text-rose-100"
                      >
                        <Square className="w-2.5 h-2.5 fill-current" /> 停止服务
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span>
                    {localSrv.livekitRunning
                      ? `✅ ${localSrv.livekitNote || 'LiveKit 语音与 1080p60 桌面投屏引擎运行中 (端口 7880/7881/7882)'}`
                      : `ℹ️ ${localSrv.livekitNote || 'LiveKit 未启动（同步放映与弹幕不受影响）'}`}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 三栖节点切换（连接本机 / 家宽 / 云服务器） */}
        <div className="mb-3 rounded-xl bg-zinc-950/90 border border-zinc-800 p-3 space-y-2">
          <div className="grid grid-cols-3 gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => switchSlot('lan')}
              className={`flex items-center justify-center gap-1 rounded-lg py-1.5 font-medium border transition ${
                slot === 'lan'
                  ? 'bg-emerald-600/25 border-emerald-500 text-emerald-200'
                  : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Wifi className="w-3.5 h-3.5" /> 本机/局域网
            </button>
            <button
              type="button"
              onClick={() => switchSlot('home_wan')}
              className={`flex items-center justify-center gap-1 rounded-lg py-1.5 font-medium border transition ${
                slot === 'home_wan'
                  ? 'bg-amber-600/25 border-amber-500 text-amber-200'
                  : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Home className="w-3.5 h-3.5" /> 家宽公网直连
            </button>
            <button
              type="button"
              onClick={() => switchSlot('cloud')}
              className={`flex items-center justify-center gap-1 rounded-lg py-1.5 font-medium border transition ${
                slot === 'cloud'
                  ? 'bg-sky-600/25 border-sky-500 text-sky-200'
                  : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Cloud className="w-3.5 h-3.5" /> 云服务器节点
            </button>
          </div>

          <label className="flex items-center justify-between text-xs font-medium text-zinc-400">
            <span className="flex items-center gap-1.5">
              <Server className="w-3.5 h-3.5 text-sky-400" />
              {slot === 'lan'
                ? '本机或局域网房主地址'
                : slot === 'home_wan'
                ? '家庭公网 / NAS 地址'
                : '自建云服务器地址'}
            </span>
            <div className="flex items-center gap-1.5">
              {serverReachable === 'idle' && (
                <span className="text-zinc-500">请填写地址或一键开服</span>
              )}
              {serverReachable === 'checking' && (
                <span className="text-zinc-500 flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" /> 探测中
                </span>
              )}
              {serverReachable === 'ok' && (
                <span className="text-emerald-400 flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {detectedLan ? '🏠 内网直通' : '🌐 公网可达'} ({hostOnline ? '房主在线' : '待开房'})
                </span>
              )}
              {serverReachable === 'fail' && (
                <span className="text-rose-400 flex items-center gap-1">
                  <XCircle className="w-3.5 h-3.5" />
                  {slot === 'home_wan' ? '房间服务未响应，请核对地址、TCP 端口转发及防火墙' : '房间服务未连通'}
                </span>
              )}
              {normalizedServer && (
                <button
                  type="button"
                  onClick={() => setHealthTick((t) => t + 1)}
                  title="重新探测服务器连接"
                  className="rounded p-0.5 text-zinc-400 hover:text-white hover:bg-zinc-800"
                >
                  <RefreshCw className="w-3 h-3" />
                </button>
              )}
            </div>
          </label>
          <input
            type="text"
            value={serverUrl}
            onChange={(e) => updateCurrentUrl(e.target.value)}
            disabled={Boolean(waitingKnockId)}
            placeholder={
              slot === 'lan'
                ? 'http://127.0.0.1:3001 或 http://192.168.x.x:3001'
                : slot === 'home_wan'
                ? 'http://房主家庭公网IP:3001 或 https://家宽域名:8443'
                : 'https://你的云服务器域名 或 https://云服务器公网IP'
            }
            className="w-full rounded-lg bg-zinc-900 border border-zinc-700 px-3 py-1.5 text-sm text-zinc-100 focus:border-sky-500 focus:outline-none"
          />

          {/* 折叠式部署要求与云服务器一键命令向导 */}
          <button
            type="button"
            onClick={() => setShowDeployGuide((v) => !v)}
            className="w-full flex items-center justify-between text-[11px] text-sky-300/90 hover:text-sky-200 pt-1"
          >
            <span className="inline-flex items-center gap-1">
              <BookOpen className="w-3.5 h-3.5" />
              不清楚怎么部署服务器？点此查看「本机开服 vs 云服务器部署要求与一键命令」
            </span>
            {showDeployGuide ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>

          {showDeployGuide && (
            <div className="rounded-lg bg-zinc-900/90 border border-zinc-800 p-2.5 text-[11px] text-zinc-300 space-y-2">
              <div>
                <div className="font-semibold text-emerald-300 mb-0.5">
                  方案 A：开房者 Windows 电脑本机开服（零成本）
                </div>
                <p className="text-zinc-400 leading-relaxed">
                  直接点最上方「🚀 一键本机开服并直接进房」即可启动，无需买服务器。家里/同 Wi-Fi 好友填你的 <code className="text-zinc-200">http://192.168.x.x:3001</code> 即可加入；外网好友可配合 Tailscale / ZeroTier 异地组网或路由器转发端口（TCP 3001/7881 + UDP 7882）直连。
                </p>
              </div>
              <div className="border-t border-zinc-800 pt-2 space-y-1.5">
                <div className="font-semibold text-sky-300">
                  方案 B：租用云服务器部署（多人外网大包间 + 零知识 E2EE）
                </div>
                <ul className="list-disc pl-4 text-zinc-400 space-y-0.5">
                  <li>配置要求：Linux VPS（Ubuntu/Debian，2 核 2G 起，带宽建议 ≥ 5Mbps，已装 Docker）。</li>
                  <li>云安全组/防火墙需放行：<code className="text-zinc-200">TCP 80, 443, 7881</code> 与 <code className="text-zinc-200">UDP 7882, 3478</code>。</li>
                </ul>
                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  <input
                    type="text"
                    value={cloudGuideHost}
                    onChange={(e) => setCloudGuideHost(e.target.value)}
                    placeholder="云服务器公网 IP (可选)"
                    className="rounded bg-zinc-950 border border-zinc-700 px-2 py-1 text-[11px] text-white"
                  />
                  <input
                    type="text"
                    value={cloudGuideDomain}
                    onChange={(e) => setCloudGuideDomain(e.target.value)}
                    placeholder="绑定域名 (可选，如 tv.xxx.com)"
                    className="rounded bg-zinc-950 border border-zinc-700 px-2 py-1 text-[11px] text-white"
                  />
                </div>
                <pre className="rounded bg-zinc-950 border border-zinc-800 p-2 text-[10px] font-mono text-zinc-300 overflow-x-auto whitespace-pre-wrap">
                  {cloudDeployScript}
                </pre>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => markCopied('cloudCmd', cloudDeployScript)}
                    className="inline-flex items-center gap-1 rounded bg-sky-700 hover:bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white"
                  >
                    {copiedText === 'cloudCmd' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedText === 'cloudCmd' ? '已复制云服务器部署命令' : '复制云服务器部署命令'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 零知识端到端加密密钥栏（绝不发往云服务器） */}
        <div className="mb-3 rounded-xl border border-emerald-800/70 bg-emerald-950/25 p-3 space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 font-semibold text-emerald-300">
              <Lock className="w-3.5 h-3.5" />
              零知识端到端加密暗语 {mustHaveE2ee ? '(云端强制开启)' : '(本机/内网可选)'}
            </span>
            {keyFingerprint && (
              <span className="rounded bg-emerald-900/70 px-1.5 py-0.5 text-[10px] font-mono text-emerald-200">
                指纹 #{keyFingerprint}
              </span>
            )}
          </div>
          <div className="flex gap-1.5">
            <input
              type="password"
              disabled={Boolean(waitingKnockId)}
              value={e2eePassphrase}
              onChange={(e) => setE2eePassphrase(e.target.value)}
              placeholder={
                mustHaveE2ee
                  ? '必填：与好友约定的本场暗语（永不上传云服务器）'
                  : '选填：留空可直接免密进房，填写则开启全链路端到端加密'
              }
              className="flex-1 rounded-lg bg-zinc-950 border border-emerald-700/60 px-3 py-1.5 text-xs text-white focus:border-emerald-400 focus:outline-none"
            />
            <button
              type="button"
              disabled={Boolean(waitingKnockId)}
              onClick={() => setE2eePassphrase(generateRandomPassphrase())}
              title="随机生成 128-bit 高强度本场密钥（进房后可一键复制含 #e2ee 锚点的免密邀请链接）"
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 hover:bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white"
            >
              <Dices className="w-3.5 h-3.5" /> 随机
            </button>
          </div>
        </div>

        {/* 身份切换 */}
        <div className="grid grid-cols-2 gap-2 rounded-xl bg-zinc-950 p-1 mb-3">
          <button
            type="button"
            onClick={() => {
              setTab('guest');
              setErrorMsg(null);
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-medium transition ${
              tab === 'guest' ? 'bg-sky-600 text-white shadow' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <DoorOpen className="w-4 h-4" />
            访客敲门入场（即时审核）
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('host');
              setWaitingKnockId(null);
              lobbySocket?.disconnect();
              setErrorMsg(null);
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-medium transition ${
              tab === 'host' ? 'bg-amber-600 text-white shadow' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <KeyRound className="w-4 h-4" />
            房主口令开房
          </button>
        </div>

        {/* 3D 小人形象 */}
        <div className="mb-3 rounded-xl border border-zinc-800 bg-zinc-950/50 p-2.5">
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <div>
              <span className="text-zinc-400 block mb-1">队服配色</span>
              <div className="flex gap-1.5">
                {PRESET_JACKETS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setAvatar((a) => ({ ...a, jacketColor: c }))}
                    style={{ backgroundColor: c }}
                    className={`w-5 h-5 rounded-full border-2 ${
                      avatar.jacketColor === c ? 'border-white scale-110' : 'border-transparent opacity-75'
                    }`}
                  />
                ))}
              </div>
            </div>
            <div>
              <span className="text-zinc-400 block mb-1">应援棒颜色</span>
              <div className="flex gap-1.5">
                {PRESET_STICKS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setAvatar((a) => ({ ...a, glowstickColor: c }))}
                    style={{ backgroundColor: c }}
                    className={`w-5 h-5 rounded-full border-2 ${
                      avatar.glowstickColor === c ? 'border-white scale-110' : 'border-transparent opacity-75'
                    }`}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>

        {tab === 'guest' ? (
          <form onSubmit={handleGuestKnock} className="space-y-2.5">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">你的昵称</label>
                <input
                  type="text"
                  required
                  maxLength={20}
                  disabled={Boolean(waitingKnockId)}
                  value={nickname}
                  onChange={(e) => setNickname(e.target.value)}
                  placeholder="例如：阿泽"
                  className="w-full rounded-lg bg-zinc-950 border border-zinc-700 px-3 py-1.5 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">敲门备注</label>
                <input
                  type="text"
                  maxLength={50}
                  disabled={Boolean(waitingKnockId)}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="房主审核可见"
                  className="w-full rounded-lg bg-zinc-950 border border-zinc-700 px-3 py-1.5 text-sm text-white"
                />
              </div>
            </div>

            {errorMsg && (
              <div className="rounded-lg bg-rose-950/70 border border-rose-800 px-3 py-2 text-xs text-rose-200">
                {errorMsg}
              </div>
            )}

            {waitingKnockId ? (
              <div className="rounded-xl bg-sky-950/60 border border-sky-700/70 p-3 text-center space-y-1.5">
                <Loader2 className="w-5 h-5 text-sky-400 animate-spin mx-auto" />
                <p className="text-xs font-medium text-sky-200">{statusMsg}</p>
                <button
                  type="button"
                  onClick={() => {
                    lobbySocket?.disconnect();
                    setWaitingKnockId(null);
                    setStatusMsg(null);
                  }}
                  className="text-xs text-zinc-400 underline hover:text-white"
                >
                  取消敲门
                </button>
              </div>
            ) : (
              <button
                type="submit"
                disabled={submitting || serverReachable !== 'ok'}
                className="w-full rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 py-2.5 text-sm font-semibold text-white transition"
              >
                {submitting
                  ? '正在连接等候室...'
                  : serverReachable !== 'ok'
                  ? '请先连接可用的服务器地址'
                  : '敲门申请进入放映厅'}
              </button>
            )}
          </form>
        ) : (
          <form onSubmit={handleHostLogin} className="space-y-2.5">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">房主昵称</label>
                <input
                  type="text"
                  required
                  maxLength={20}
                  value={nickname}
                  onChange={(e) => setNickname(e.target.value)}
                  placeholder="房主昵称"
                  className="w-full rounded-lg bg-zinc-950 border border-zinc-700 px-3 py-1.5 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">管理口令 (HOST_PASSWORD)</label>
                <input
                  type="password"
                  required
                  value={hostPassword}
                  onChange={(e) => setHostPassword(e.target.value)}
                  placeholder="本机开服将自动填入"
                  className="w-full rounded-lg bg-zinc-950 border border-zinc-700 px-3 py-1.5 text-sm text-white"
                />
              </div>
            </div>

            {errorMsg && (
              <div className="rounded-lg bg-rose-950/70 border border-rose-800 px-3 py-2 text-xs text-rose-200">
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || serverReachable !== 'ok'}
              className="w-full rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 py-2.5 text-sm font-semibold text-white transition"
            >
              {submitting
                ? '验证中...'
                : serverReachable !== 'ok'
                ? desktopMode && slot === 'lan'
                  ? '请先点击上方「🚀 一键本机开服」'
                  : '请先填入已部署且连通的服务器地址'
                : '以房主身份开启放映厅'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
