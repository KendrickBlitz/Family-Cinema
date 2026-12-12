import type { DecodedScreen } from '../utils/webcodecsScreen';
import React, { useEffect, useRef, useState } from 'react';
import { cinemaDistances, cinemaHeights, frameCinema, readCinemaView, saveCinemaView, type CinemaView } from '../utils/cinemaView';
import * as THREE from 'three';
import { CinemaVideoTexture } from '../utils/cinemaVideoTexture';
import { videoSampler } from '../utils/videoSampler';
import { createDanmakuSurface, DM_HEIGHT, DM_WIDTH } from '../utils/danmakuSurface';
import { createTheaterInterior } from '../utils/theaterInterior';
import { useBackgroundWindow, useLowLoad } from '../hooks/usePlaybackBudget';
import { availableLanes, reflowComments, takeLane } from '../utils/danmakuLayout';
import { getDanmakuPreferences } from '../hooks/useDanmakuPreferences';
import { danmakuGeometry } from '../utils/danmakuPreferences';
import { DanmakuPanel } from './DanmakuPanel';
import type { Socket } from 'socket.io-client';
import { animateAvatar, createAvatarModels, updateAvatarAppearance, updateAvatarName, type AvatarReaction } from '../utils/theaterAvatar';
import {
  DEFAULT_SCREEN_TRANSFORM,
  getSeatPosition3D,
  type ChatMessageItem,
  type RoomStateSnapshot,
  type TheaterCameraMode,
  type TheaterLook,
  type TheaterMember,
  type TheaterReactionEvent,
  type TheaterReactionType,
} from '../types';

interface Theater3DStageProps {
  captureTools?: React.ReactNode;
  renderPaused: boolean;
  decodedScreenRef?: React.RefObject<DecodedScreen | null>;
  activeVideoRef: React.RefObject<HTMLVideoElement | null>;
  roomState: RoomStateSnapshot | null;
  members: TheaterMember[];
  myUserId: string;
  socket: Socket | null;
  activeSpeakers: string[];
  cameraMode: TheaterCameraMode;
  houseLightsOn: boolean;
  onToggleHouseLights: () => void;
  showAvatarNames: boolean;
  latestReaction: TheaterReactionEvent | null;
  latestMessage: ChatMessageItem | null;
  nativeDanmaku: ChatMessageItem[];
  danmakuEnabled: boolean;
  onToggleDanmaku: (enabled: boolean) => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onChangeCameraMode: (mode: TheaterCameraMode) => void;
  onPickSeat: (seatId: number) => void;
  entryWakeRef?: React.RefObject<number>;
}

interface ScreenDanmakuItem {
  text: string;
  color: string;
  row: number;
  x: number;
  width: number;
}

interface FloatingReactionBillboard {
  sprite: THREE.Sprite;
  texture: THREE.CanvasTexture;
  material: THREE.SpriteMaterial;
  basePos: THREE.Vector3;
  bornAt: number;
  ttlMs: number;
}

const REACTION_META: Partial<
  Record<TheaterReactionType, { emoji: string; label: string; color: string; bg: string }>
> = {
  cheer: { emoji: '🎉', label: '欢呼!', color: '#facc15', bg: 'rgba(113, 63, 18, 0.92)' },
  oooh: { emoji: '😱', label: '卧槽?!', color: '#22d3ee', bg: 'rgba(22, 78, 99, 0.92)' },
  clap: { emoji: '👏', label: '666 鼓掌!', color: '#34d399', bg: 'rgba(6, 78, 59, 0.92)' },
  nooo: { emoji: '🍅', label: '飞番茄!', color: '#fb7185', bg: 'rgba(136, 19, 55, 0.92)' },
  fireworks: { emoji: '🎆', label: '绝杀烟花!', color: '#c084fc', bg: 'rgba(88, 28, 135, 0.92)' },
};

const THROWABLE_PROP_CONFIG: Partial<
  Record<
    TheaterReactionType,
    { emoji: string; splatColor: string; count: number; scale: number; spin: number }
  >
> = {
  nooo: { emoji: '🍅', splatColor: '#ef4444', count: 5, scale: 0.56, spin: 9 },
  throw_tomato: { emoji: '🍅', splatColor: '#ef4444', count: 6, scale: 0.58, spin: 9 },
  throw_egg: { emoji: '🥚', splatColor: '#fde047', count: 6, scale: 0.54, spin: 10 },
  throw_rose: { emoji: '🌹', splatColor: '#f43f5e', count: 7, scale: 0.6, spin: 6 },
  throw_popcorn: { emoji: '🍿', splatColor: '#fef08a', count: 9, scale: 0.5, spin: 11 },
  throw_slipper: { emoji: '🩴', splatColor: '#38bdf8', count: 4, scale: 0.72, spin: 14 },
  throw_confetti: { emoji: '🎊', splatColor: '#c084fc', count: 8, scale: 0.58, spin: 8 },
  throw_house: { emoji: '🏠', splatColor: '#fbbf88', count: 4, scale: 0.78, spin: 3 },
};

interface ThrownProjectile {
  object: THREE.Object3D;
  spriteMaterial?: THREE.SpriteMaterial;
  start: THREE.Vector3;
  end: THREE.Vector3;
  arcHeight: number;
  bornAt: number;
  flightMs: number;
  spinSpeed: number;
  splatColor: string;
}

function createHouseProp() {
  const house = new THREE.Group();
  const addPart = (geometry: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
    const part = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color }));
    part.position.set(x, y, z);
    house.add(part);
  };
  const roof = new THREE.Shape().moveTo(-0.47, 0.13).lineTo(0.47, 0.13).lineTo(0, 0.48).closePath();
  addPart(new THREE.ExtrudeGeometry(roof, { depth: 0.76, bevelEnabled: false }), 0xd84c3f, 0, 0, -0.38);
  addPart(new THREE.BoxGeometry(0.8, 0.55, 0.62), 0xffdc9f, 0, -0.145, 0);
  addPart(new THREE.BoxGeometry(0.15, 0.28, 0.025), 0x793b27, 0, -0.27, 0.32);
  for (const x of [-0.24, 0.24]) {
    addPart(new THREE.BoxGeometry(0.15, 0.14, 0.025), 0x32708c, x, -0.09, 0.32);
  }
  return house;
}

interface ParticleBurst {
  points: THREE.Points;
  velocities: Float32Array;
  bornAt: number;
  ttlMs: number;
  gravity: number;
}

export const Theater3DStage: React.FC<Theater3DStageProps> = ({
  captureTools,
  activeVideoRef, decodedScreenRef,
  renderPaused,
  roomState,
  members,
  myUserId,
  socket,
  activeSpeakers,
  cameraMode,
  houseLightsOn,
  onToggleHouseLights,
  showAvatarNames,
  latestReaction,
  latestMessage,
  nativeDanmaku,
  danmakuEnabled,
  onToggleDanmaku,
  isFullscreen,
  onToggleFullscreen,
  onChangeCameraMode,
  onPickSeat,
  entryWakeRef,
}) => {
  const setRenderPausedRef = useRef<((paused: boolean) => void) | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lowLoad = useLowLoad();
  const suspended = useBackgroundWindow() || renderPaused;
  const [view, setView] = useState(readCinemaView);
  const adjustView = (next: CinemaView) => {
    setView(next);
    saveCinemaView(next);
  };

  // 用 Ref 持有全部动态状态（含活跃 videoRef 与回调），供 60fps 渲染循环热读取，彻底杜绝切源时重建 WebGL 上下文
  const state = {
    view,
    activeVideoRef, decodedScreenRef,
    onPickSeat, socket,
    members,
    myUserId,
    activeSpeakers,
    cameraMode,
    houseLightsOn,
    showAvatarNames,
    renderPaused: suspended, lowLoad,
    sharingLocally: Boolean(myUserId && roomState?.screenSharerIdentity === myUserId),
    curtainOpen: roomState?.curtainOpen ?? true,
    screenTransform: roomState?.screenTransform ?? DEFAULT_SCREEN_TRANSFORM,
    danmakuEnabled,
    entryWakeRef,
  };
  const stateRef = useRef(state);
  stateRef.current = state;

  const lookOffsetRef = useRef({ yaw: 0, pitch: 0, dragging: false, lastX: 0, lastY: 0 });
  const lookTimerRef = useRef<number | null>(null);
  const remoteLookRef = useRef(new Map<string, TheaterLook>());
  const reactionMapRef = useRef(new Map<string, AvatarReaction>());
  const pendingReactionsRef = useRef<TheaterReactionEvent[]>([]);
  const pendingDanmakuRef = useRef<ChatMessageItem[]>([]);
  const liveQueue = useRef<ChatMessageItem[]>([]);

  useEffect(() => {
    if (!latestReaction || stateRef.current.renderPaused) return;
    reactionMapRef.current.set(latestReaction.userId, {
      type: latestReaction.type,
      startedAt: Date.now(),
    });
    pendingReactionsRef.current.push(latestReaction);
  }, [latestReaction]);

  useEffect(() => {
    if (stateRef.current.renderPaused || !latestMessage || !latestMessage.danmaku || !latestMessage.text) return;
    if (!stateRef.current.danmakuEnabled) return;
    if (pendingDanmakuRef.current.length >= 32) pendingDanmakuRef.current.shift();
    pendingDanmakuRef.current.push(latestMessage);
  }, [latestMessage]);

  useEffect(() => {
    if (stateRef.current.renderPaused || !stateRef.current.danmakuEnabled || !nativeDanmaku.length) return;
    const queue = liveQueue.current;
    queue.push(...nativeDanmaku.slice(-24));
    if (queue.length > 24) queue.splice(0, queue.length - 24);
  }, [nativeDanmaku]);

  function queueLook() {
    if (lookTimerRef.current !== null) return;
    lookTimerRef.current = window.setTimeout(() => {
      lookTimerRef.current = null;
      const connection = stateRef.current.socket;
      if (!connection?.connected) return;
      const { yaw, pitch } = lookOffsetRef.current;
      connection.emit('theater:look', { yaw, pitch });
    }, 100);
  }

  useEffect(() => {
    const updateLook = (look: TheaterLook & { userId: string }) => {
      if (!look?.userId || !Number.isFinite(look.yaw) || !Number.isFinite(look.pitch) || !Number.isFinite(look.updatedAt)) return;
      const previous = remoteLookRef.current.get(look.userId);
      if (!previous || look.updatedAt >= previous.updatedAt) remoteLookRef.current.set(look.userId, look);
    };
    socket?.on('theater:look', updateLook);
    socket?.on('connect', queueLook);
    if (socket?.connected) queueLook();
    return () => {
      socket?.off('theater:look', updateLook);
      socket?.off('connect', queueLook);
      remoteLookRef.current.clear();
      if (lookTimerRef.current !== null) window.clearTimeout(lookTimerRef.current);
      lookTimerRef.current = null;
    };
  }, [socket]);

  useEffect(() => {
    const look = lookOffsetRef.current;
    look.dragging = false;
    if (look.yaw || look.pitch) {
      look.yaw = 0;
      look.pitch = 0;
      queueLook();
    }
  }, [cameraMode]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#07070a');
    scene.fog = new THREE.FogExp2('#07070a', 0.025);

    const camera = new THREE.PerspectiveCamera(
      56,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.1,
      60
    );
    camera.position.set(0, 1.8, 1.2);
    camera.lookAt(0, 3.0, -8.8);

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    // 上限 1.5x 避免 4K/200% 缩放屏渲染 4 倍像素挤占 GPU 投屏硬件编码带宽
    const scaleForBudget = () => Math.min(1, 1600 / Math.max(1, container.clientWidth), 900 / Math.max(1, container.clientHeight));
    let lastBudget = stateRef.current.lowLoad;
    renderer.setPixelRatio(lastBudget ? scaleForBudget() : Math.min(window.devicePixelRatio, 1.5));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(renderer.domElement);

    const tints = { left: new THREE.Color(0), center: new THREE.Color(0), right: new THREE.Color(0) };
    const interior = createTheaterInterior(scene, tints);

    const screenMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      fog: false,
      toneMapped: false, // 关键：禁用色调映射，确保比赛计分牌与电影原画 100% 锐利无偏色
    });
    const screenMesh = new THREE.Mesh<THREE.PlaneGeometry, THREE.Material>(
      new THREE.PlaneGeometry(9.6, 5.4), interior.idle
    );
    screenMesh.position.set(0, 3.05, -8.8);
    scene.add(screenMesh);

    // 紧贴 3D 电影荧幕表面的透明弹幕投影层（弹幕随 3D 银幕透视移动，绝不飘到墙壁或浏览器空白处）
    const surfaceDM = createDanmakuSurface();
    const { group: dmMesh, pen: dmCtx } = surfaceDM;
    scene.add(dmMesh);

    const activeDanmaku: ScreenDanmakuItem[] = [];
    const laneTails = new Float32Array(20);
    let displayPrefs = getDanmakuPreferences();
    let reduced = stateRef.current.lowLoad;
    let layout = danmakuGeometry(displayPrefs, DM_HEIGHT, reduced);

    // Keep the three video-driven bounce lights. Static architecture uses baked light maps.
    const ambientLight = new THREE.HemisphereLight('#fff4ec', '#706487', 0.44);
    const leftBounce = new THREE.PointLight('#38bdf8', 3.2, 16, 1.4);
    leftBounce.position.set(-5.6, 3.2, -5.5);
    const rightBounce = new THREE.PointLight('#818cf8', 3.2, 16, 1.4);
    rightBounce.position.set(5.6, 3.2, -5.5);
    const centerBounce = new THREE.PointLight('#e2e8f0', 2.4, 15, 1.5);
    centerBounce.position.set(0, 4.4, -4.5);
    const houseLights = new THREE.HemisphereLight('#fff0dc', '#9896aa', 0);
    let lightLevel = stateRef.current.houseLightsOn ? 1 : 0;
    scene.add(ambientLight, leftBounce, rightBounce, centerBounce, houseLights);

    const avatarsRoot = new THREE.Group();
    scene.add(avatarsRoot);
    const avatarModels = createAvatarModels();
    const avatarRigs = new Map<string, ReturnType<typeof avatarModels.create>>();
    let avatarMembers: TheaterMember[] | null = null;

    // ==================== 6. 3D 烟花、纯享投掷物抛物线与座位头顶发光气泡 ====================
    const activeBursts: ParticleBurst[] = [];
    const activeBillboards: FloatingReactionBillboard[] = [];
    const activeProjectiles: ThrownProjectile[] = [];
    const emojiTexCache = new Map<string, THREE.CanvasTexture>();
    let houseProp: THREE.Group | undefined;

    function getEmojiTexture(emoji: string): THREE.CanvasTexture {
      const existing = emojiTexCache.get(emoji);
      if (existing) return existing;
      const c = document.createElement('canvas');
      c.width = 128;
      c.height = 128;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '92px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';
        ctx.fillText(emoji, 64, 70);
      }
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      emojiTexCache.set(emoji, tex);
      return tex;
    }

    function spawnThrownProps(ev: TheaterReactionEvent) {
      const cfg = THROWABLE_PROP_CONFIG[ev.type];
      if (!cfg) return;
      const originSeat = ev.seatId ? getSeatPosition3D(ev.seatId) : [0, 0.9, 0.5];
      const tex = ev.type === 'throw_house' ? undefined : getEmojiTexture(cfg.emoji);
      const now = Date.now();

      for (let i = 0; i < cfg.count; i++) {
        const spriteMaterial = tex && new THREE.SpriteMaterial({
          map: tex,
          transparent: true,
          depthWrite: false,
        });
        const object = spriteMaterial ? new THREE.Sprite(spriteMaterial) : (houseProp ??= createHouseProp()).clone();
        const start = new THREE.Vector3(
          originSeat[0] + (Math.random() - 0.5) * 0.45,
          originSeat[1] + 0.95 + Math.random() * 0.25,
          originSeat[2] - 0.2
        );
        const end = new THREE.Vector3(
          (Math.random() - 0.5) * 7.6,
          1.2 + Math.random() * 3.7,
          -8.62
        );
        object.position.copy(start);
        object.scale.setScalar(cfg.scale);
        object.visible = false;
        scene.add(object);

        activeProjectiles.push({
          object,
          spriteMaterial,
          start,
          end,
          arcHeight: 1.4 + Math.random() * 1.4,
          bornAt: now + 150 + i * 55,
          flightMs: 560 + Math.random() * 240,
          spinSpeed: (Math.random() > 0.5 ? 1 : -1) * cfg.spin,
          splatColor: cfg.splatColor,
        });
      }
    }

    function spawnReactionBillboard(ev: TheaterReactionEvent) {
      const meta = REACTION_META[ev.type];
      if (!meta) return;
      const origin = ev.seatId ? getSeatPosition3D(ev.seatId) : [0, 0.9, 0];

      const c = document.createElement('canvas');
      c.width = 420;
      c.height = 148;
      const ctx = c.getContext('2d');
      if (!ctx) return;

      // 发光圆角气泡
      const pad = 12;
      const w = c.width - pad * 2;
      const h = c.height - pad * 2;
      const r = 28;
      ctx.beginPath();
      ctx.moveTo(pad + r, pad);
      ctx.lineTo(pad + w - r, pad);
      ctx.quadraticCurveTo(pad + w, pad, pad + w, pad + r);
      ctx.lineTo(pad + w, pad + h - r);
      ctx.quadraticCurveTo(pad + w, pad + h, pad + w - r, pad + h);
      ctx.lineTo(pad + r, pad + h);
      ctx.quadraticCurveTo(pad, pad + h, pad, pad + h - r);
      ctx.lineTo(pad, pad + r);
      ctx.quadraticCurveTo(pad, pad, pad + r, pad);
      ctx.closePath();

      ctx.fillStyle = meta.bg;
      ctx.fill();
      ctx.lineWidth = 5;
      ctx.strokeStyle = meta.color;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = 'bold 46px "Segoe UI Emoji", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(`${meta.emoji} ${meta.label}`, c.width / 2, 62);

      ctx.font = 'bold 26px "Microsoft YaHei", sans-serif';
      ctx.fillStyle = meta.color;
      const seatPrefix = ev.seatId ? `${ev.seatId}座 · ` : '';
      ctx.fillText(`${seatPrefix}${ev.nickname.slice(0, 10)}`, c.width / 2, 108);

      const texture = new THREE.CanvasTexture(c);
      texture.colorSpace = THREE.SRGBColorSpace;
      const material = new THREE.SpriteMaterial({
        map: texture,
        transparent: true,
        depthTest: false,
      });
      const sprite = new THREE.Sprite(material);
      const basePos = new THREE.Vector3(origin[0], origin[1] + 1.55, origin[2]);
      sprite.position.copy(basePos);
      sprite.scale.set(1.65, 0.58, 1);
      scene.add(sprite);

      activeBillboards.push({
        sprite,
        texture,
        material,
        basePos,
        bornAt: Date.now(),
        ttlMs: 2800,
      });
    }

    function spawnBurst(origin: THREE.Vector3, colorHex: string, count: number, isTomato = false) {
      const positions = new Float32Array(count * 3);
      const velocities = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        positions[i * 3] = origin.x;
        positions[i * 3 + 1] = origin.y;
        positions[i * 3 + 2] = origin.z;
        if (isTomato) {
          velocities[i * 3] = (Math.random() - 0.5) * 1.4;
          velocities[i * 3 + 1] = 2.6 + Math.random() * 1.2;
          velocities[i * 3 + 2] = -6.5 - Math.random() * 2.0;
        } else {
          const theta = Math.random() * Math.PI * 2;
          const phi = Math.random() * Math.PI;
          const speed = 1.6 + Math.random() * 2.8;
          velocities[i * 3] = Math.sin(phi) * Math.cos(theta) * speed;
          velocities[i * 3 + 1] = Math.cos(phi) * speed + 1.0;
          velocities[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * speed;
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const mat = new THREE.PointsMaterial({
        color: colorHex,
        size: isTomato ? 0.22 : 0.15,
        transparent: true,
        opacity: 1,
      });
      const points = new THREE.Points(geo, mat);
      scene.add(points);
      activeBursts.push({
        points,
        velocities,
        bornAt: Date.now(),
        ttlMs: 1700,
        gravity: isTomato ? 6.5 : 2.8,
      });
    }

    // ==================== 7. 鼠标转头环顾 & 点击空座位换座 ====================
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let pointerDownPos = { x: 0, y: 0 };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      lookOffsetRef.current.dragging = true;
      lookOffsetRef.current.lastX = e.clientX;
      lookOffsetRef.current.lastY = e.clientY;
      pointerDownPos = { x: e.clientX, y: e.clientY };
    };

    const onPointerMove = (e: PointerEvent) => {
      const mode = stateRef.current.cameraMode;
      if (!lookOffsetRef.current.dragging || (mode !== 'seat' && mode !== 'cinema')) return;
      const dx = e.clientX - lookOffsetRef.current.lastX;
      const dy = e.clientY - lookOffsetRef.current.lastY;
      lookOffsetRef.current.lastX = e.clientX;
      lookOffsetRef.current.lastY = e.clientY;
      lookOffsetRef.current.yaw = Math.max(-1.3, Math.min(1.3, lookOffsetRef.current.yaw - dx * 0.0045));
      lookOffsetRef.current.pitch = Math.max(-0.55, Math.min(0.6, lookOffsetRef.current.pitch - dy * 0.004));
      queueLook();
    };

    const cancelLookDrag = () => {
      const look = lookOffsetRef.current;
      look.dragging = false;
      if (stateRef.current.cameraMode === 'cinema' && (look.yaw || look.pitch)) {
        look.yaw = look.pitch = 0;
        queueLook();
      }
    };
    const onPointerUp = (e: PointerEvent) => {
      if (!lookOffsetRef.current.dragging) return;
      cancelLookDrag();
      if (stateRef.current.cameraMode === 'cinema') return;
      const moved = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
      if (moved > 6) return;

      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const [hit] = raycaster.intersectObject(interior.seats, false);
      if (hit?.instanceId !== undefined) stateRef.current.onPickSeat(hit.instanceId + 1);
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', cancelLookDrag);
    window.addEventListener('blur', cancelLookDrag);

    const onResize = () => {
      if (!container) return;
      camera.aspect = container.clientWidth / Math.max(1, container.clientHeight);
      const ratio = stateRef.current.lowLoad ? scaleForBudget() : Math.min(window.devicePixelRatio, 1.5);
      if (ratio !== renderer.getPixelRatio()) renderer.setPixelRatio(ratio);
      camera.updateProjectionMatrix();
      renderer.setSize(container.clientWidth, container.clientHeight);
    };
    window.addEventListener('resize', onResize);
    const resizeObserver = new ResizeObserver(() => onResize());
    resizeObserver.observe(container);

    // ==================== 8. 视频纹理与离屏 Ambilight 色彩采样 ====================
    let boundCanvas: HTMLCanvasElement | null = null;
    let revision = -1, canvasWidth = 0, canvasHeight = 0;
    let videoTexture: THREE.Texture | null = null;
    let boundVideo: HTMLVideoElement | null = null;
    const sampler = videoSampler(8, 4);
    const sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = 8;
    sampleCanvas.height = 4;
    const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
    let lastSampleAt = 0;
    let projection = 0;
    const targetTints = { left: new THREE.Color(0), center: new THREE.Color(0), right: new THREE.Color(0) };
    const sampleRegion = (pixels: Uint8ClampedArray, start: number, end: number, target: THREE.Color) => {
      let r = 0, g = 0, b = 0;
      for (let y = 0; y < 4; y++) {
        for (let x = start; x < end; x++) {
          const i = (8 * y + x) * 4;
          r += pixels[i];
          g += pixels[i + 1];
          b += pixels[i + 2];
        }
      }
      const weight = 1 / (255 * 4 * (end - start));
      target.setRGB(r * weight, g * weight, b * weight, THREE.SRGBColorSpace);
    };

    const applyTints = (pixels: Uint8ClampedArray) => {
      sampleRegion(pixels, 0, 2, targetTints.left);
      sampleRegion(pixels, 2, 6, targetTints.center);
      sampleRegion(pixels, 6, 8, targetTints.right);
      leftBounce.color.lerp(targetTints.left, 0.2);
      centerBounce.color.lerp(targetTints.center, 0.2);
      rightBounce.color.lerp(targetTints.right, 0.2);
    };
    const targetCamPos = new THREE.Vector3();
    const targetLookAt = new THREE.Vector3();
    const targetCamBasis = new THREE.Matrix4();
    const targetCamRotation = new THREE.Quaternion();
    const baseDir = new THREE.Vector3();
    const lookRotation = new THREE.Euler(0, 0, 0, 'YXZ');
    let framing: { view: CinemaView; aspect: number; x: number; y: number; frame: ReturnType<typeof frameCinema> } | undefined;
    let lastFrameTime = performance.now();
    let nextRender = 0;
    let animId = 0;

    const animate = (nowPerf: number) => {
      animId = requestAnimationFrame(animate);
      const backgroundShare = !window.syncstageDesktop?.onWindowMinimized && stateRef.current.sharingLocally && (document.hidden || !document.hasFocus());
      if (backgroundShare && nowPerf - lastFrameTime < 100) return;
      const economy = stateRef.current.lowLoad;
      if (economy && nowPerf + 0.75 < nextRender) return;
      if (economy) nextRender = (nowPerf - nextRender > 1000 / 60 ? nowPerf : nextRender) + 1000 / 60;
      if (lastBudget !== economy) {
        lastBudget = economy;
        renderer.setPixelRatio(economy ? scaleForBudget() : Math.min(window.devicePixelRatio, 1.5));
      }
      const dt = Math.min(0.05, (nowPerf - lastFrameTime) / 1000);
      lastFrameTime = nowPerf;
      const nowMs = Date.now();
      const cur = stateRef.current;
      // One fade drives both the actual lights and the baked fixture highlights.
      lightLevel = THREE.MathUtils.damp(lightLevel, cur.houseLightsOn ? 1 : 0, 7, dt);
      houseLights.intensity = 1.9 * lightLevel;

      // 动态热切换当前活跃的 <video>（直链流、NAS 影片或 LiveKit 投屏流），零 WebGL 重建
      const surface = cur.decodedScreenRef?.current;
      const canvas = surface?.canvas;
      const activeVideoEl = canvas ? null : cur.activeVideoRef.current;
      if (canvas && (boundCanvas !== canvas || canvas.width !== canvasWidth || canvas.height !== canvasHeight)) {
        videoTexture?.dispose();
        boundVideo = null;
        boundCanvas = canvas;
        canvasWidth = canvas.width; canvasHeight = canvas.height;
        videoTexture = new THREE.CanvasTexture(canvas);
        videoTexture.colorSpace = THREE.SRGBColorSpace;
        videoTexture.generateMipmaps = false;
        videoTexture.minFilter = THREE.LinearFilter;
        screenMat.map = videoTexture;
        screenMat.needsUpdate = true;
        revision = -1;
      }
      if (surface && videoTexture && revision !== surface.revision) {
        revision = surface.revision;
        videoTexture.needsUpdate = true;
      }
      if (activeVideoEl && activeVideoEl !== boundVideo) {
        videoTexture?.dispose();
        videoTexture = new CinemaVideoTexture(activeVideoEl);
        videoTexture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
        screenMat.map = videoTexture;
        screenMat.needsUpdate = true;
        boundCanvas = null;
        boundVideo = activeVideoEl;
      }

      const hasActiveSignal = Boolean(canvas) || Boolean(
        activeVideoEl &&
          (activeVideoEl.srcObject || activeVideoEl.currentSrc || activeVideoEl.getAttribute('src')) &&
          activeVideoEl.readyState >= 2 &&
          activeVideoEl.videoWidth > 0
      );

      // Keep the WebRTC receiver playing; texture invalidation belongs to CinemaVideoTexture.
      if (hasActiveSignal && activeVideoEl?.srcObject && activeVideoEl.paused) {
        activeVideoEl.play().catch(() => {});
      }
      screenMesh.material = hasActiveSignal ? screenMat : interior.idle;

      // OBS 风格动态比例与四边裁剪映射（彻底消除 21:9 / 4:3 / 竖屏窗口拉伸变形，同时联动银幕弹幕层）
      const media = canvas || activeVideoEl;
      const width = canvas?.width ?? activeVideoEl?.videoWidth ?? 0;
      const height = canvas?.height ?? activeVideoEl?.videoHeight ?? 0;
      if (videoTexture && hasActiveSignal && height > 0) {
        const tf = cur.screenTransform || DEFAULT_SCREEN_TRANSFORM;
        const cL = Math.max(0, Math.min(0.45, tf.cropLeft || 0));
        const cR = Math.max(0, Math.min(0.45, tf.cropRight || 0));
        const cT = Math.max(0, Math.min(0.45, tf.cropTop || 0));
        const cB = Math.max(0, Math.min(0.45, tf.cropBottom || 0));

        let repU = Math.max(0.1, 1 - cL - cR);
        let repV = Math.max(0.1, 1 - cT - cB);
        let offU = cL;
        let offV = cB;

        const screenRatio = 9.6 / 5.4;
        const srcAspect = (width / height) * (repU / repV);

        let scaleX = 1;
        let scaleY = 1;

        if (tf.aspectMode === 'cover') {
          if (srcAspect > screenRatio) {
            const visibleU = repU * (screenRatio / srcAspect);
            offU += (repU - visibleU) / 2;
            repU = visibleU;
          } else if (srcAspect < screenRatio) {
            const visibleV = repV * (srcAspect / screenRatio);
            offV += (repV - visibleV) / 2;
            repV = visibleV;
          }
        } else if (tf.aspectMode !== 'stretch') {
          const targetAspect =
            tf.aspectMode === '16:9'
              ? 16 / 9
              : tf.aspectMode === '21:9'
              ? 21 / 9
              : tf.aspectMode === '4:3'
              ? 4 / 3
              : srcAspect;
          if (targetAspect > screenRatio) {
            scaleY = screenRatio / targetAspect;
          } else {
            scaleX = targetAspect / screenRatio;
          }
        }

        screenMesh.scale.set(scaleX, scaleY, 1);
        // 弹幕层固定保持 16:9 银幕原比例，避免非标准比例视频/窗口把弹幕字体压扁或拉长
        dmMesh.scale.set(1, 1, 1);
        videoTexture.repeat.set(repU, repV);
        videoTexture.offset.set(offU, offV);
      } else {
        screenMesh.scale.set(1, 1, 1);
        dmMesh.scale.set(1, 1, 1);
      }

      // Transfer video snapshots to a worker instead of waiting for GPU readback
      // on the animation thread. Canvas-based desktop shares keep their own path.
      if (!backgroundShare && media && videoTexture && hasActiveSignal && nowPerf - lastSampleAt > (economy ? 360 : 120)) {
        lastSampleAt = nowPerf;
        const { repeat, offset } = videoTexture;
        const x = offset.x * width, y = (1 - offset.y - repeat.y) * height;
        const w = repeat.x * width, h = repeat.y * height;
        const asyncSample = activeVideoEl && sampler.sample([activeVideoEl], ([pixels]) => {
          if (activeVideoEl === boundVideo) applyTints(pixels);
        }, [x,y,w,h]);
        if (!asyncSample && sampleCtx && !lookOffsetRef.current.dragging) {
          try {
            sampleCtx.drawImage(media,x,y,w,h,0,0,8,4);
            applyTints(sampleCtx.getImageData(0,0,8,4).data);
          } catch { sampleCanvas.width = 8; }
        }
      }

      // Room lights take priority. Fade the decorative lighting independently of
      // movie brightness, so a flash or a black frame cannot turn the fixtures on.
      projection = THREE.MathUtils.damp(projection, hasActiveSignal && cur.curtainOpen ? 1 : 0, 3.8, dt);
      // Smooth the screen surround between samples. Prop effects can still
      // override the room lights without flashing the perimeter of the movie.
      const mix = 1 - Math.exp(-2 * dt);
      tints.left.lerp(targetTints.left, mix);
      tints.center.lerp(targetTints.center, mix);
      tints.right.lerp(targetTints.right, mix);
      const { r, g, b } = tints.center;
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const darkAmbient = THREE.MathUtils.lerp(0.44, 0.044 + 0.08 * luma, projection);
      ambientLight.intensity = THREE.MathUtils.lerp(darkAmbient, 3.85, lightLevel);
      leftBounce.intensity = rightBounce.intensity = THREE.MathUtils.lerp(0.95 - 0.40 * projection, 3.2, lightLevel);
      centerBounce.intensity = THREE.MathUtils.lerp(1.3 - 0.52 * projection, 2.4, lightLevel);

      // 消费新弹幕并绘制到 3D 电影荧幕表面
      if (dmCtx) {
        const friends = pendingDanmakuRef.current;
        const live = liveQueue.current;
        if (!cur.danmakuEnabled) {
          friends.length = live.length = activeDanmaku.length = 0;
        }
        const next = getDanmakuPreferences();
        if (displayPrefs !== next || reduced !== economy) {
          const previous = layout;
          displayPrefs = next;
          reduced = economy;
          layout = danmakuGeometry(next, DM_HEIGHT, economy);
          if (previous.font !== layout.font) {
            dmCtx.font = layout.font;
            for (const item of activeDanmaku) item.width = Math.ceil(dmCtx.measureText(item.text).width);
          }
          if (previous.rows !== layout.rows || previous.font !== layout.font || previous.gap !== layout.gap ||
              previous.overlap !== layout.overlap) {
            reflowComments(laneTails, activeDanmaku, layout.rows, layout.gap, layout.overlap);
          }
        }
        while (live.length && nowMs - live[0].timestamp > 2800) live.shift();
        if (friends.length || live.length) availableLanes(laneTails, activeDanmaku, layout.overlap);
        const limit = economy ? 40 : (layout.overlap ? 120 : 80);
        while ((friends.length || live.length) && activeDanmaku.length < limit) {
          const bestRow = takeLane(laneTails, DM_WIDTH, layout.rows, layout.gap);
          if (bestRow < 0) break;
          const msg = friends.shift() ?? live.shift()!;
          const display = msg.text;
          dmCtx.font = layout.font;
          const tw = Math.ceil(dmCtx.measureText(display).width);
          activeDanmaku.push({
            text: display,
            color: msg.color || '#ffffff',
            row: bestRow,
            x: DM_WIDTH + 24,
            width: tw,
          });
        }

        for (let i = activeDanmaku.length - 1; i >= 0; i--) {
          const item = activeDanmaku[i];
          item.x -= layout.speed * dt;
          if (item.x + item.width < -40) activeDanmaku.splice(i, 1);
        }
        surfaceDM.draw(activeDanmaku, layout);
      }
      dmMesh.visible = cur.danmakuEnabled && activeDanmaku.length > 0;
      interior.update(cur.curtainOpen, lightLevel, projection, screenMesh.scale, dt, nowPerf);

      if (avatarMembers !== cur.members) {
        avatarMembers = cur.members;
        const seated = new Set(cur.members.filter((member) => member.seatId).map((member) => member.userId));
        for (const [userId, rig] of avatarRigs) {
          if (seated.has(userId)) continue;
          avatarsRoot.remove(rig.group);
          rig.dispose();
          avatarRigs.delete(userId);
          reactionMapRef.current.delete(userId);
        }
        for (const userId of remoteLookRef.current.keys()) {
          if (!seated.has(userId)) remoteLookRef.current.delete(userId);
        }
      }

      for (const member of cur.members) {
        if (!member.seatId) continue;
        let rig = avatarRigs.get(member.userId);
        if (!rig) {
          rig = avatarModels.create();
          avatarRigs.set(member.userId, rig);
          avatarsRoot.add(rig.group);
        }
        updateAvatarAppearance(rig, member.avatar);
        const [x, y, z] = getSeatPosition3D(member.seatId);
        const mine = member.userId === cur.myUserId;
        rig.group.visible = !(mine && (cur.cameraMode === 'seat' || cur.cameraMode === 'cinema'));
        updateAvatarName(rig, member.nickname, cur.showAvatarNames && rig.group.visible);
        rig.group.position.set(x, y, z);
        rig.group.rotation.y = Math.atan2(x, z + 8.8);
        const screenPitch = Math.atan2(3.05 - (y + 0.68), Math.hypot(x, z + 8.8));
        const liveLook = remoteLookRef.current.get(member.userId);
        const latestLook = liveLook && liveLook.updatedAt >= (member.look?.updatedAt ?? 0) ? liveLook : member.look;
        const look = mine ? lookOffsetRef.current : latestLook;
        let reaction = reactionMapRef.current.get(member.userId);
        if (reaction && nowMs - reaction.startedAt > 2800) {
          reactionMapRef.current.delete(member.userId);
          reaction = undefined;
        }
        animateAvatar(rig, dt, nowMs, look?.yaw ?? 0, look?.pitch ?? 0, screenPitch,
          cur.activeSpeakers.includes(member.userId), reaction);
      }

      // 消费新触发的快捷键和投掷道具，播放飞行与撞击效果。
      while (pendingReactionsRef.current.length > 0) {
        const ev = pendingReactionsRef.current.shift()!;
        const originSeat = ev.seatId ? getSeatPosition3D(ev.seatId) : [0, 1.0, 0];

        if (THROWABLE_PROP_CONFIG[ev.type]) {
          spawnThrownProps(ev);
        }
        if (REACTION_META[ev.type]) {
          spawnReactionBillboard(ev);
        }

        if (ev.type === 'fireworks') {
          spawnBurst(new THREE.Vector3(-4.2, 4.9, -8.1), '#facc15', 85, false);
          spawnBurst(new THREE.Vector3(0, 5.3, -8.1), '#c084fc', 95, false);
          spawnBurst(new THREE.Vector3(4.2, 4.9, -8.1), '#38bdf8', 85, false);
          leftBounce.color.set('#facc15');
          rightBounce.color.set('#c084fc');
          centerBounce.color.set('#38bdf8');
        } else if (ev.type === 'nooo') {
          leftBounce.color.set('#dc2626');
          rightBounce.color.set('#dc2626');
        } else if (ev.type === 'cheer') {
          spawnBurst(
            new THREE.Vector3(originSeat[0], originSeat[1] + 1.1, originSeat[2]),
            '#facc15',
            45,
            false
          );
          centerBounce.color.set('#facc15');
        } else if (ev.type === 'oooh') {
          spawnBurst(
            new THREE.Vector3(originSeat[0], originSeat[1] + 1.1, originSeat[2]),
            '#22d3ee',
            40,
            false
          );
          leftBounce.color.set('#22d3ee');
          rightBounce.color.set('#22d3ee');
        } else if (ev.type === 'clap') {
          spawnBurst(
            new THREE.Vector3(originSeat[0], originSeat[1] + 1.0, originSeat[2]),
            '#34d399',
            38,
            false
          );
        }
      }

      // 更新 3D 投掷道具抛物线飞行与撞击银幕爆裂效果
      for (let i = activeProjectiles.length - 1; i >= 0; i--) {
        const p = activeProjectiles[i];
        const age = nowMs - p.bornAt;
        if (age < 0) {
          p.object.visible = false;
          continue;
        }
        p.object.visible = true;
        const t = Math.min(1, age / p.flightMs);
        p.object.position.lerpVectors(p.start, p.end, t);
        p.object.position.y += 4 * p.arcHeight * t * (1 - t);
        if (p.spriteMaterial) {
          p.spriteMaterial.rotation += p.spinSpeed * dt;
        } else {
          p.object.rotation.y += p.spinSpeed * dt;
          p.object.rotation.z = Math.sin(t * Math.PI) * 0.3;
        }
        if (t >= 1) {
          spawnBurst(p.end.clone(), p.splatColor, 18, false);
          scene.remove(p.object);
          p.spriteMaterial?.dispose();
          activeProjectiles.splice(i, 1);
        }
      }

      // 更新座位头顶发光气泡上浮与淡出
      for (let i = activeBillboards.length - 1; i >= 0; i--) {
        const bb = activeBillboards[i];
        const age = nowMs - bb.bornAt;
        if (age >= bb.ttlMs) {
          scene.remove(bb.sprite);
          bb.texture.dispose();
          bb.material.dispose();
          activeBillboards.splice(i, 1);
          continue;
        }
        const progress = age / bb.ttlMs;
        const popScale = progress < 0.12 ? 0.4 + (progress / 0.12) * 0.7 : 1.05;
        bb.sprite.scale.set(1.65 * popScale, 0.58 * popScale, 1);
        bb.sprite.position.set(bb.basePos.x, bb.basePos.y + progress * 0.65, bb.basePos.z);
        bb.material.opacity = progress > 0.72 ? (1 - progress) / 0.28 : 1;
      }

      for (let i = activeBursts.length - 1; i >= 0; i--) {
        const b = activeBursts[i];
        const age = nowMs - b.bornAt;
        if (age >= b.ttlMs) {
          scene.remove(b.points);
          b.points.geometry.dispose();
          (b.points.material as THREE.PointsMaterial).dispose();
          activeBursts.splice(i, 1);
          continue;
        }
        const posAttr = b.points.geometry.getAttribute('position') as THREE.BufferAttribute;
        const arr = posAttr.array as Float32Array;
        for (let k = 0; k < arr.length / 3; k++) {
          b.velocities[k * 3 + 1] -= b.gravity * dt;
          arr[k * 3] += b.velocities[k * 3] * dt;
          arr[k * 3 + 1] += b.velocities[k * 3 + 1] * dt;
          arr[k * 3 + 2] += b.velocities[k * 3 + 2] * dt;
        }
        posAttr.needsUpdate = true;
        (b.points.material as THREE.PointsMaterial).opacity = 1 - age / b.ttlMs;
      }

      // 插值相机位姿。观众席正面与观影方向相反，旋转不会穿过零方向。
      const me = cur.members.find((m) => m.userId === cur.myUserId);
      const mySeatPos = me?.seatId ? getSeatPosition3D(me.seatId) : [0, 0.58, 0.35];

      let viewFov = 56;
      const look = lookOffsetRef.current;
      const lookingAround = look.dragging && Math.hypot(look.yaw, look.pitch) > 0.04;
      if (cur.cameraMode === 'cinema' && !lookingAround) {
        const { x, y } = screenMesh.scale;
        const { aspect } = camera;
        if (!framing || framing.view !== cur.view || framing.x !== x || framing.y !== y || framing.aspect !== aspect) {
          framing = { view: cur.view, aspect, x, y, frame: frameCinema(cur.view, 9.6 * x, 5.4 * y, aspect) };
        }
        const { frame } = framing;
        targetLookAt.copy(screenMesh.position);
        targetLookAt.y += frame.rise;
        targetCamPos.copy(targetLookAt);
        targetCamPos.z += frame.distance;
        viewFov = frame.fov;
        // Keep comments inside the framed picture without distorting glyphs.
        dmMesh.scale.setScalar(Math.min(screenMesh.scale.x, screenMesh.scale.y));
      } else if (cur.cameraMode === 'focus') {
        targetCamPos.set(0, 3.05, -3.25);
        targetLookAt.set(0, 3.05, -8.8);
      } else if (cur.cameraMode === 'overview') {
        targetCamPos.set(6.4, 4.9, 5.2);
        targetLookAt.set(0, 2.0, -4.5);
      } else if (cur.cameraMode === 'audience') {
        targetCamPos.set(0, 2.26, -8.22);
        targetLookAt.set(0, 1.18, 0.35);
      } else {
        targetCamPos.set(mySeatPos[0], mySeatPos[1] + 0.86, mySeatPos[2] + 0.08);
        baseDir.set(
          0 - mySeatPos[0],
          3.05 - (mySeatPos[1] + 0.86),
          -8.8 - mySeatPos[2]
        ).normalize();
        const wakeLag = Math.max(0, 1 - (cur.entryWakeRef?.current ?? 1));
        const { pitch, yaw } = lookOffsetRef.current;
        baseDir.applyEuler(lookRotation.set(pitch - wakeLag * 0.16, yaw, 0));
        targetLookAt.copy(targetCamPos).add(baseDir.multiplyScalar(8));
      }

      const wakeFovBoost = Math.max(0, 1 - (cur.entryWakeRef?.current ?? 1)) * 7;
      const targetFov = (cur.cameraMode === 'audience'
        ? THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan2(4.8, 6.2 * camera.aspect)), 56, 100)
        : viewFov) + wakeFovBoost;
      if (Math.abs(camera.fov - targetFov) > 0.01) {
        camera.fov = THREE.MathUtils.damp(camera.fov, targetFov, 9, dt);
        camera.updateProjectionMatrix();
      }
      targetCamBasis.lookAt(targetCamPos, targetLookAt, camera.up);
      targetCamRotation.setFromRotationMatrix(targetCamBasis);
      camera.position.lerp(targetCamPos, 1 - Math.exp(-6.3 * dt));
      camera.quaternion.slerp(targetCamRotation, 1 - Math.exp(-7.7 * dt));

      renderer.render(scene, camera);
    };

    setRenderPausedRef.current = (paused) => {
      cancelAnimationFrame(animId);
      if (paused) {
        pendingReactionsRef.current.length = 0;
        pendingDanmakuRef.current.length = 0;
        liveQueue.current.length = activeDanmaku.length = 0;
      } else {
        lastFrameTime = performance.now();
        animId = requestAnimationFrame(animate);
      }
    };

    return () => {
      setRenderPausedRef.current = null;
      cancelAnimationFrame(animId);
      sampler.dispose();
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', cancelLookDrag);
      window.removeEventListener('blur', cancelLookDrag);
      window.removeEventListener('resize', onResize);
      for (const rig of avatarRigs.values()) rig.dispose();
      avatarModels.dispose();
      for (const p of activeProjectiles) {
        p.spriteMaterial?.dispose();
      }
      houseProp?.traverse((node) => {
        if (!(node instanceof THREE.Mesh)) return;
        node.geometry.dispose();
        node.material.dispose();
      });
      for (const tex of emojiTexCache.values()) {
        tex.dispose();
      }
      emojiTexCache.clear();
      for (const bb of activeBillboards) {
        bb.texture.dispose();
        bb.material.dispose();
      }
      for (const b of activeBursts) {
        b.points.geometry.dispose();
        (b.points.material as THREE.PointsMaterial).dispose();
      }
      activeBursts.length = 0;
      interior.dispose();
      screenMesh.geometry.dispose();
      screenMat.dispose();
      surfaceDM.dispose();
      videoTexture?.dispose();
      renderer.dispose();
      container.removeChild(renderer.domElement);
    };
  }, []);

  useEffect(() => {
    setRenderPausedRef.current?.(suspended);
  }, [suspended]);

  return (
    <div ref={containerRef} className="relative w-full h-full overflow-hidden cursor-grab active:cursor-grabbing">
      {cameraMode === 'cinema' && (
        <div className="cinema-controls" title="仅自己可见 · 按住画面拖动可临时环顾">
          <div role="group" aria-label="观影距离">
            <span>距离</span>
            {cinemaDistances.map(distance => (
              <button key={distance} type="button" aria-pressed={view.distance === distance}
                onClick={() => adjustView({ ...view, distance })}>{distance}</button>
            ))}
          </div>
          <div role="group" aria-label="视线高度">
            <span>视线</span>
            {cinemaHeights.map(height => (
              <button key={height} type="button" aria-pressed={view.height === height}
                onClick={() => adjustView({ ...view, height })}>{height}</button>
            ))}
          </div>
          <button type="button" onClick={() => onChangeCameraMode('seat')}>回到座位</button>
        </div>
      )}
      {/* 全屏模式下右上角精简悬浮控制条 */}
      {isFullscreen && (
        <div className="cinema-fullscreen-bar absolute top-3 right-3 z-30 flex flex-wrap items-center gap-1.5 rounded-xl bg-zinc-950/75 border border-zinc-700/80 px-2.5 py-1.5 text-xs text-zinc-200 backdrop-blur opacity-80 hover:opacity-100 transition">
          {captureTools}
          <DanmakuPanel enabled={danmakuEnabled} onToggle={onToggleDanmaku} />
          <button type="button" aria-pressed={cameraMode === 'cinema'}
            onClick={() => onChangeCameraMode(cameraMode === 'cinema' ? 'seat' : 'cinema')}
            className="rounded-lg bg-zinc-800 px-2.5 py-1 text-[11px] hover:bg-zinc-700 aria-pressed:bg-sky-600">
            沉浸观影
          </button>
          <button
            type="button"
            onClick={() => onChangeCameraMode(cameraMode === 'focus' ? 'seat' : 'focus')}
            className="rounded-lg bg-zinc-800 hover:bg-zinc-700 px-2.5 py-1 text-[11px]"
          >
            {cameraMode === 'focus' ? '切回座位视角 (F)' : '满屏贴屏观影 (F)'}
          </button>
          <button type="button" aria-pressed={cameraMode === 'audience'}
            onClick={() => onChangeCameraMode(cameraMode === 'audience' ? 'seat' : 'audience')}
            className="rounded-lg bg-zinc-800 px-2.5 py-1 text-[11px] hover:bg-zinc-700">
            {cameraMode === 'audience' ? '座位视角' : '观众席正面'}
          </button>
          <button type="button" aria-pressed={houseLightsOn} onClick={onToggleHouseLights}
            title={houseLightsOn ? '全房关灯' : '全房开灯'}
            className="rounded-lg bg-zinc-800 px-2.5 py-1 text-[11px] hover:bg-zinc-700 aria-pressed:bg-amber-700">
            {houseLightsOn ? '关灯' : '开灯'}
          </button>
          <button
            type="button"
            onClick={onToggleFullscreen}
            className="rounded-lg bg-rose-700/80 hover:bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white"
          >
            退出全屏 (Esc)
          </button>
        </div>
      )}

    </div>
  );
};
