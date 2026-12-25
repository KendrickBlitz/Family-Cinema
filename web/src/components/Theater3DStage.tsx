import {AudienceBudget,sameLook} from '../utils/audienceBudget';
import {displayedAvatar,hiddenPaint,listenPaint} from '../utils/avatarPreferences';
import {bindSpatialAim} from '../utils/spatialAim';
import {ChevronRight,LogOut} from 'lucide-react';
import {approachRadius,createHallFixtures,type Fixture,type SeatControls} from '../utils/hallFixtures';
import {aimPage,bindSeatLook,headYaw,seatedTurn,rotateSeat,SeatMotion,SteadyMouse,type SeatLook} from '../utils/seatLook';
import {emptyScreen, getMotion} from '../utils/animationSettings';
import {HdrFirstLook} from './HdrFirstLook';
import {hdrTrace} from '../utils/hdrTrace';
import {HdrCinema} from '../utils/hdrCinema';
import { AudienceVisibility, settleCamera } from '../utils/environmentCache';
import { getSceneMode, reportSceneQuality } from '../hooks/useSceneQuality';
import { SceneBudget, RepeatFrameBudget, sceneScale } from '../utils/sceneQuality';
import { createScenePass } from '../utils/scenePass';
import { Reconstruction, strategies } from '../utils/reconstruction';
import { getPicture, comparingPicture, reportStrategy } from '../hooks/usePicture';
import { options as pictureOptions, pictureAllowed } from '../utils/picture';
import { ReceiverSR, engineName } from '../utils/receiverSR';
import { RtxPass } from '../utils/rtxPass';
import { ScreenFootprint } from '../utils/screenFootprint';
import { screenFrame, frameRatio, broadcastHeight } from '../utils/screenTransport';
import { createPicturePass, screenSampler } from '../utils/picturePass';
import type { DecodedScreen } from '../utils/webcodecsScreen';
import {sceneAnchors,neutralRail,stageRail} from '../utils/sceneAnchors';
import {AudienceCard,type AudienceActions} from './AudienceCard';
import React, { useEffect, useRef, useState } from 'react';
import { frameCinema, frameSeat, seatedLensShift, seatEye, seatNearPlane, type CinemaView } from '../utils/cinemaView';
import * as THREE from 'three';
import { bindCinemaTexture, CinemaCanvasTexture, CinemaVideoTexture } from '../utils/cinemaVideoTexture';
import { createScreenLight } from '../utils/screenLight';
import { createProjector } from '../utils/projectorBeam';
import { getScreenLight } from '../hooks/useScreenLight';
import { createDanmakuSurface, DM_HEIGHT, DM_WIDTH } from '../utils/danmakuSurface';
import { createHouseFade, createTheaterInterior, overviewEye, overviewFov, overviewTarget } from '../utils/theaterInterior';
import { useBackgroundWindow, useLowLoad } from '../hooks/usePlaybackBudget';
import { availableLanes, reflowComments, takeLane } from '../utils/danmakuLayout';
import { getDanmakuPreferences } from '../hooks/useDanmakuPreferences';
import { danmakuGeometry } from '../utils/danmakuPreferences';
import type { Socket } from 'socket.io-client';
import { animateAvatar, createAvatarModels, placeProp, propReleaseMs, updateAvatarAppearance, updateAvatarName, type AvatarReaction } from '../utils/theaterAvatar';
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
  screenControls?:React.RefObject<HTMLDivElement>;
  seatLook?:SeatLook;
  seatControls?:SeatControls;
  audienceActions?:AudienceActions;
  view: CinemaView;
  renderPaused: boolean;
  screenIdle?: boolean;
  receiverIdle?: 'audio'|'off';
  publishingScreen?: boolean;
  decodedScreenRef?: React.RefObject<DecodedScreen | null>;
  activeVideoRef: React.RefObject<HTMLVideoElement | null>;
  roomState: RoomStateSnapshot | null;
  members: TheaterMember[];
  myUserId: string;
  socket: Socket | null;
  activeSpeakers: string[];
  cameraMode: TheaterCameraMode;
  houseLightsOn: boolean;
  animateLights: boolean;
  showAvatarNames: boolean;
  latestReaction: TheaterReactionEvent | null;
  latestMessage: ChatMessageItem | null;
  nativeDanmaku: ChatMessageItem[];
  danmakuEnabled: boolean;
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

interface ThrowOrigin {
  position: THREE.Vector3;
  userId:string;
  seatId?:number|null;
  released:boolean;
  startedAt:number;
}

interface ThrownProjectile {
  object: THREE.Object3D;
  spriteMaterial?: THREE.SpriteMaterial;
  origin: ThrowOrigin;
  lead:boolean;
  scale:number;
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
  // A single through-depth inset reads from both sides during the spin.
  addPart(new THREE.BoxGeometry(0.15, 0.28, 0.64), 0x793b27, 0, -0.27, 0);
  for (const x of [-0.24, 0.24]) {
    addPart(new THREE.BoxGeometry(0.15, 0.14, 0.64), 0x32708c, x, -0.09, 0);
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
  view,
  activeVideoRef, decodedScreenRef, screenControls, audienceActions, seatLook, seatControls,
  renderPaused, screenIdle, receiverIdle, publishingScreen,
  roomState,
  members:audience,
  myUserId,
  socket,
  activeSpeakers,
  cameraMode,
  houseLightsOn,
  animateLights,
  showAvatarNames,
  latestReaction,
  latestMessage,
  nativeDanmaku,
  danmakuEnabled,
  onPickSeat,
  entryWakeRef,
}) => {
  const hidePaint=React.useSyncExternalStore(listenPaint,hiddenPaint,hiddenPaint);
  const members=React.useMemo(()=>hidePaint?audience.map(member=>{
    if(member.userId===myUserId)return member;
    const avatar=displayedAvatar(member.avatar,true);
    return avatar===member.avatar?member:{...member,avatar};
  }):audience,[audience,myUserId,hidePaint]);
  const setRenderPausedRef = useRef<((paused: boolean) => void) | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fixtureHint=useRef<HTMLButtonElement>(null);
  const activateFixture=useRef<()=>void>();
  const returnButton=useRef<HTMLButtonElement>(null);
  const memberCard=useRef<HTMLDivElement>(null);
  const [lookHint,setLookHint]=useState('');
  const mouseLook=useRef<ReturnType<typeof bindSeatLook>>();
  const [selected,select]=useState('');
  const person=selected?members.find(m=>m.userId===selected&&m.seatId):undefined;
  useEffect(()=>{
    if(!selected)return;
    if(!person||renderPaused){select('');return}
    const close=()=>select('');
    function outside(e:PointerEvent){
      if(e.target instanceof Node&&!containerRef.current?.contains(e.target))close();
    }
    function escape(e:KeyboardEvent){
      if(e.key==='Escape'&&!e.defaultPrevented&&!document.querySelector('dialog[open]'))close();
    }
    document.addEventListener('pointerdown',outside,true);
    document.addEventListener('keydown',escape);
    window.addEventListener('blur',close);
    return ()=>{
      document.removeEventListener('pointerdown',outside,true);
      document.removeEventListener('keydown',escape);
      window.removeEventListener('blur',close);
    };
  },[selected,!!person,renderPaused]);
  const lowLoad = useLowLoad();
  const suspended = useBackgroundWindow() || renderPaused;
  // 用 Ref 持有全部动态状态（含活跃 videoRef 与回调），供 60fps 渲染循环热读取，彻底杜绝切源时重建 WebGL 上下文
  const state = {
    view,
    activeVideoRef, decodedScreenRef, screenIdle, receiverIdle,
    onPickSeat, socket, selected,seatControls,seatLook:seatLook&&{...seatLook,blocked:seatLook.blocked||suspended},interactive:!!audienceActions,
    members,
    myUserId,
    activeSpeakers,
    cameraMode,
    houseLightsOn,
    animateLights,
    showAvatarNames,
    renderPaused: suspended, lowLoad,
    vacant: emptyScreen(roomState),
    watchingShare: roomState?.sourceMode==='webrtc_screenshare',
    publishingScreen: !!publishingScreen,
    sharingLocally: Boolean(myUserId && roomState?.screenSharerIdentity === myUserId),
    nasTicket: roomState?.sourceMode === 'nas_movie' ? roomState.nasMovie?.ticket : undefined,
    curtainOpen: roomState?.curtainOpen ?? true,
    screenTransform: roomState?.screenTransform ?? DEFAULT_SCREEN_TRANSFORM,
    danmakuEnabled,
    entryWakeRef,
  };
  const stateRef = useRef(state);
  stateRef.current = state;

  const poseYawRef=useRef(0);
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
    poseYawRef.current=headYaw(lookOffsetRef.current.yaw,poseYawRef.current);
    if (lookTimerRef.current !== null) return;
    lookTimerRef.current = window.setTimeout(() => {
      lookTimerRef.current = null;
      const connection = stateRef.current.socket;
      if (!connection?.connected) return;
      const { pitch } = lookOffsetRef.current;
      connection.emit('theater:look', { yaw:poseYawRef.current, pitch:Math.min(.6,Math.max(-.55,pitch)) });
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
    select('');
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
    const roomBlack = new THREE.Color('#07070a');
    const background = scene.background = roomBlack.clone();
    const fog = scene.fog = new THREE.FogExp2(roomBlack, 0.025);
    // Clearing and fog bypass Three's material exposure. An offscreen
    // environment keeps its original values until the final blend.
    const exposeAtmosphere = (gain:number) => {
      background.copy(roomBlack).multiplyScalar(gain);
      fog.color.copy(background);
    };

    const camera = new THREE.PerspectiveCamera(
      56,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.1,
      60
    );
    camera.position.set(0, 1.8, 1.2);
    camera.lookAt(0, screenFrame.y, screenFrame.z);

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    // 上限 1.5x 避免 4K/200% 缩放屏渲染 4 倍像素挤占 GPU 投屏硬件编码带宽
    const scaleForBudget = () => Math.min(1, 1600 / Math.max(1, container.clientWidth), 900 / Math.max(1, container.clientHeight));
    let lastBudget = stateRef.current.lowLoad;
    renderer.setPixelRatio(lastBudget ? scaleForBudget() : Math.min(window.devicePixelRatio, 1.5));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Keep the same shaders across monitor changes. Only the output
    // exposure uniform varies. Projection and comment materials opt out.
    renderer.toneMapping = THREE.LinearToneMapping;
    container.appendChild(renderer.domElement);
    const hdr=new HdrCinema(renderer.domElement);

    const lightField = createScreenLight(renderer, new URL('../assets/hall-arc-light.png', import.meta.url).href);
    const projector = createProjector(scene,lightField);
    const gl = renderer.getContext();
    const interior = createTheaterInterior(scene, lightField, gl.getParameter(gl.SAMPLES) > 1);

    const fixtures=createHallFixtures(scene);
    const reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)');
    let seenCue=stateRef.current.seatControls?.cue;
    let nearby:Fixture|undefined;
    let lastArmX=-1,lastArmY=-1;
    const armPoint=new THREE.Vector3();
    const screenMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      fog: false,
      toneMapped: false, // 关键：禁用色调映射，确保比赛计分牌与电影原画 100% 锐利无偏色
    });
    let picture: ReturnType<typeof createPicturePass> | undefined;
    const reconstruction=new Reconstruction();
    const receiverSR=new ReceiverSR();
    const screenArea = new ScreenFootprint(screenFrame);
    const sceneBudget = new SceneBudget();
    const repeats = new RepeatFrameBudget();
    const maxFilter = renderer.capabilities.getMaxAnisotropy();
    const sceneLimit = Math.min(renderer.capabilities.maxTextureSize,gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
    const audience = new AudienceVisibility();
    const turn = new THREE.Quaternion();
    const turnEuler = new THREE.Euler(0,0,0,'YXZ');
    let scenePass: ReturnType<typeof createScenePass> | undefined;
    const restoreScene = () => {
      picture?.dispose();
      picture=undefined;
      scenePass?.dispose();
      scenePass = undefined;
      sceneBudget.reset();
    };
    renderer.domElement.addEventListener('webglcontextrestored', restoreScene);
    const nativeAA = new THREE.MeshBasicMaterial({fog:false, toneMapped:false});
    const updateNativeAA = screenSampler(nativeAA);
    let pictureFailed = false;
    let rtx: RtxPass | undefined;
    function stopRtx() {
      rtx?.release();
      rtx = undefined;
    }
    const screenMesh = new THREE.Mesh<THREE.PlaneGeometry, THREE.Material>(
      new THREE.PlaneGeometry(screenFrame.width,screenFrame.height), interior.standbyScreen.waiting
    );
    screenMesh.position.set(0,screenFrame.y,screenFrame.z);
    screenMesh.scale.y=broadcastHeight/screenFrame.height;
    scene.add(screenMesh);

    // 紧贴 3D 电影荧幕表面的透明弹幕投影层（弹幕随 3D 银幕透视移动，绝不飘到墙壁或浏览器空白处）
    const surfaceDM = createDanmakuSurface();
    const { group: dmMesh, pen: dmCtx } = surfaceDM;
    dmMesh.position.copy(screenMesh.position);
    dmMesh.position.z+=.012;
    scene.add(dmMesh);

    const activeDanmaku: ScreenDanmakuItem[] = [];
    const laneTails = new Float32Array(20);
    let displayPrefs = getDanmakuPreferences();
    let reduced = stateRef.current.lowLoad;
    let layout = danmakuGeometry(displayPrefs, DM_HEIGHT, reduced);

    // The original point lights now serve reactions and the idle room only.
    const ambientLight = new THREE.HemisphereLight('#fff4ec', '#706487', 0.44);
    const leftBounce = new THREE.PointLight('#38bdf8', 3.2, 16, 1.4);
    leftBounce.position.set(-5.6, 3.2, -5.5);
    const rightBounce = new THREE.PointLight('#818cf8', 3.2, 16, 1.4);
    rightBounce.position.set(5.6, 3.2, -5.5);
    const centerBounce = new THREE.PointLight('#e2e8f0', 2.4, 15, 1.5);
    centerBounce.position.set(0, 4.4, -4.5);
    const houseLights = new THREE.HemisphereLight('#fff0dc', '#9896aa', 0);
    const houseFade = createHouseFade(stateRef.current.houseLightsOn);
    scene.add(ambientLight, leftBounce, rightBounce, centerBounce, houseLights);

    const avatarsRoot = new THREE.Group();
    scene.add(avatarsRoot);
    const avatarModels = createAvatarModels(lightField);
    const parallel=renderer.extensions.has('KHR_parallel_shader_compile');
    let warmAudience=parallel,warmLayers=parallel;
    const avatarRigs = new Map<string, ReturnType<typeof avatarModels.create>>();
    const avatarBudget=new AudienceBudget();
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
      const now = reactionMapRef.current.get(ev.userId)?.startedAt??Date.now();
      const origin:ThrowOrigin={
        userId:ev.userId,seatId:ev.seatId,startedAt:now,released:false,
        position:new THREE.Vector3(originSeat[0],originSeat[1]+.69,originSeat[2]-.5)
      };
      for (let i = 0; i < cfg.count; i++) {
        const spriteMaterial = tex && new THREE.SpriteMaterial({
          map: tex,
          transparent: true,
          depthWrite: false,
        });
        const object = spriteMaterial ? new THREE.Sprite(spriteMaterial) : (houseProp ??= createHouseProp()).clone();
        const end = new THREE.Vector3(
          (Math.random() - 0.5) * 7.6,
          1.2 + Math.random() * 3.7,
          -8.62
        );
        object.visible = false;
        scene.add(object);

        activeProjectiles.push({
          object,
          spriteMaterial,
          origin,lead:i===0,scale:cfg.scale,
          end,
          arcHeight: 1.4 + Math.random() * 1.4,
          bornAt: now + propReleaseMs + i * 55,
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
    const anchors=sceneAnchors(container,screenControls?.current??null,memberCard.current!);
    const shell=container.closest<HTMLElement>('.room-shell');
    const head=new THREE.Vector3();
    const blocker=new THREE.Raycaster();
    let lastOcclusion=0;
    const neutral=new THREE.Vector2();
    let centerDetached=false;
    const railEye=new THREE.Vector3(Infinity,0,0);
    const railRay=new THREE.Raycaster();
    const silhouette=new THREE.Sphere();
    let nextRailTest=0,seatBlocked=false,guestBlocked=false;
    function railBlocked(){
      // The line from the eye to the rail is invariant under camera rotation.
      // Check the detailed chairs only when the eye actually changes.
      const now=performance.now();
      if(now<nextRailTest)return seatBlocked||guestBlocked;
      nextRailTest=now+140;
      if(railEye.distanceToSquared(camera.position)>.000001){
        railEye.copy(camera.position);
        railRay.ray.origin.copy(railEye);
        railRay.ray.direction.subVectors(stageRail,railEye);
        railRay.far=railRay.ray.direction.length()-.025;
        railRay.ray.direction.normalize();
        seatBlocked=!!interior.pickSeat(railRay);
      }
      guestBlocked=false;
      if(!seatBlocked)for(const rig of avatarRigs.values()){
        if(!rig.group.visible||!rig.group.parent)continue;
        rig.head.getWorldPosition(silhouette.center);
        silhouette.radius=.162;
        if(railEye.distanceToSquared(silhouette.center)<railRay.far**2&&railRay.ray.intersectsSphere(silhouette)){
          guestBlocked=true;break;
        }
        silhouette.center.set(0,.22,0);
        rig.torso.localToWorld(silhouette.center);
        silhouette.radius=.21;
        if(railEye.distanceToSquared(silhouette.center)<railRay.far**2&&railRay.ray.intersectsSphere(silhouette)){
          guestBlocked=true;break;
        }
      }
      return seatBlocked||guestBlocked;
    }
    let pointerDownPos = { x:0,y:0,id:-1,moved:false };
    function hitAvatar(){
      let nearest=Infinity;
      let selected='';
      const hits:THREE.Intersection[]=[];
      for(const [id,rig] of avatarRigs){
        if(!rig.group.visible||!rig.group.parent)continue;
        rig.group.traverseVisible(obj=>{
          if(!(obj instanceof THREE.Mesh)||obj===rig.halo)return;
          hits.length=0;
          raycaster.intersectObject(obj,false,hits);
          if(hits.length&&hits[0].distance<nearest){nearest=hits[0].distance;selected=id}
        });
      }
      return {selected,nearest};
    }

    const seatMotion=new SeatMotion();
    function turnMouse(dx:number,dy:number){
      const now=performance.now();
      const gain=(stateRef.current.seatLook?.sensitivity??100)*.006*(aim?.gain(now)??1);
      if(rotateSeat(lookOffsetRef.current,dx,dy,gain,true)){
        seatMotion.input(now,lookOffsetRef.current,stateRef.current.seatLook?.inertia);
        queueLook();
      }
    }
    const steady=new SteadyMouse(turnMouse);
    const clearMouse=()=>{
      steady.clear();
      const look=lookOffsetRef.current;
      if(stateRef.current.cameraMode==='seat'&&seatMotion.active(performance.now())){
        seatMotion.stop(look);
        queueLook();
      }
    };
    shell?.addEventListener('syncstage-unlock',clearMouse);
    if(shell&&stateRef.current.seatLook){
      mouseLook.current=bindSeatLook(renderer.domElement,shell,()=>stateRef.current.seatLook,(dx,dy)=>{
        if(reducedMotion.matches||stateRef.current.seatLook?.response==='直接')turnMouse(dx,dy);
        else steady.push(dx,dy,performance.now());
      },setLookHint,()=>{
        steady.clear();
        aim?.clear();
        if(aimPage(shell.dataset.panel))stateRef.current.seatControls?.closePanel();
        lookOffsetRef.current.yaw=lookOffsetRef.current.pitch=0;
        seatMotion.reset(lookOffsetRef.current);
        restDue=0;
        queueLook();
      });
    }

    const fixtureRay=new THREE.Raycaster();
    const hint=fixtureHint.current!;
    const arm=stateRef.current.seatControls?.armControls.current;
    if(arm)arm.inert=true;
    let width=container.clientWidth,height=container.clientHeight;
    let cursorX=0,cursorY=0,tracking=false,overGlass=false,outside=false,nextCheck=0;
    const clearFixture=()=>{
      if(!nearby)return;
      nearby=undefined;
      if(arm){arm.dataset.visible='false';arm.inert=true}
      hint.dataset.visible='false';
      renderer.domElement.style.cursor='';
    };
    function visibleFixture(x:number,y:number){
      const cur=stateRef.current;
      if(!cur.seatControls||cur.seatLook?.blocked||cur.cameraMode!=='seat'||cur.selected||cur.renderPaused||shell?.dataset.panel)return;
      pointer.set(2*x/width-1,1-2*y/height);
      fixtureRay.setFromCamera(pointer,camera);
      const seat=cur.members.find(m=>m.userId===cur.myUserId)?.seatId||0;
      const target=fixtures.hit(fixtureRay,seat);
      if(!target)return;
      raycaster.ray.copy(fixtureRay.ray);
      raycaster.far=target.distance-.002;
      const blocked=interior.pickSeat(raycaster)||hitAvatar().selected;
      raycaster.far=Infinity;
      if(!blocked)return target.fixture;
    }
    const fixtureAt=(e:PointerEvent)=>visibleFixture(e.offsetX,e.offsetY);
    function act(target:Fixture){
      const controls=stateRef.current.seatControls;
      if(!controls)return;
      if(target.kind==='arm')controls.inspectArm();
      else controls.leave();
    }
    const projected=new THREE.Vector3();
    const centerOf=(target:Fixture)=>projected.copy(target.center).project(camera);
    activateFixture.current=()=>{
      if(!nearby||shell?.dataset.freeLook)return;
      const p=centerOf(nearby);
      if(visibleFixture((p.x+1)*width/2,(1-p.y)*height/2)===nearby)act(nearby);
    };
    let aimedBeforeMove=false;
    function samplePanel(dx:number,dy:number){
      aim?.update(performance.now(),false,dx,dy);
      aimedBeforeMove=true;
    }
    let centerSheet:HTMLElement|null=null;
    const aim=shell&&bindSpatialAim(shell,container,confirm=>{
      const cur=stateRef.current;
      if(cur.cameraMode!=='seat'||!cur.seatLook?.ready||cur.seatLook.blocked||cur.selected||
          cur.renderPaused)return;
      if(confirm&&document.querySelector('dialog[open],[data-room-modal],.rp-pop'))return;
      if(shell.dataset.panel){
        if(aimPage(shell.dataset.panel)&&shell.dataset.pinned){
          if(!centerSheet?.isConnected)centerSheet=shell.querySelector<HTMLElement>('#room-side-panel');
          if(centerSheet?.dataset.center==='true'&&!centerSheet.hidden)return centerSheet;
        }
        return;
      }
      if(nearby){
        if(confirm){
          const p=centerOf(nearby);
          if(visibleFixture((p.x+1)*width/2,(1-p.y)*height/2)!==nearby)return;
        }
        return nearby.kind==='arm'?arm??undefined:hint;
      }
      const rail=screenControls?.current;
      if(rail?.dataset.placement==='world'&&rail.dataset.gaze==='true'&&!rail.inert){
        if(confirm){nextRailTest=0;if(railBlocked())return}
        return rail;
      }
    },()=>mouseLook.current?.release(),()=>{
      const cur=stateRef.current;
      if(cur.cameraMode!=='seat'||cur.seatLook?.blocked||cur.renderPaused||cur.selected||
          document.querySelector('dialog[open],[data-room-modal],.rp-pop'))return;
      steady.clear();
      seatMotion.stop(lookOffsetRef.current);
      queueLook();
      cur.seatControls?.toggleControls();
    },()=>mouseLook.current?.suspend());
    function hover(e:PointerEvent){
      overGlass=hint.contains(e.target as Node)||!!arm?.contains(e.target as Node);
      tracking=e.target===renderer.domElement&&e.pointerType==='mouse'&&!shell?.dataset.freeLook;
      outside=!tracking&&!overGlass&&!shell?.dataset.freeLook;
      if(tracking){cursorX=e.offsetX;cursorY=e.offsetY}
      if(outside)clearFixture();
    }
    function checkApproach(now:number,seat:number){
      const cur=stateRef.current;
      const free=!!shell?.dataset.freeLook;
      const holding=!free&&(overGlass||!!arm?.matches(':focus-within')||hint.matches(':focus-visible'));
      if(!cur.seatControls||cur.cameraMode!=='seat'||cur.seatLook?.blocked||lookOffsetRef.current.dragging||
          cur.selected||shell?.dataset.panel||!width||!height||
          (!free&&!holding&&(outside||shell?.dataset.cinemaIdle))){
        clearFixture();return;
      }
      const gaze=free||!tracking;
      camera.updateMatrixWorld();
      let candidate:Fixture|undefined,x=0,y=0,best=Infinity;
      const mx=gaze?width/2:cursorX,my=gaze?height/2:cursorY;
      for(const f of fixtures.fixtures){
        if(f.kind==='arm'&&(f.seat!==seat||!arm))continue;
        const p=centerOf(f);
        if(Math.abs(p.z)>1||Math.abs(p.x)>1||Math.abs(p.y)>1)continue;
        const px=(1+p.x)*width/2,py=(1-p.y)*height/2;
        const active=nearby===f;
        const distance=active&&holding?0:Math.hypot(px-mx,py-my);
        let near=distance<=approachRadius(f.kind,active,height);
        if(f.kind==='arm'){
          // The centre of the glass is a point above this seat's physical pad.
          armPoint.copy(f.center);armPoint.y+=.095;armPoint.project(camera);
          if(Math.abs(armPoint.z)>1||Math.abs(armPoint.x)>1||Math.abs(armPoint.y)>1)continue;
          const ax=(1+armPoint.x)*width/2,ay=(1-armPoint.y)*height/2;
          const pad=(active?36:10)+(free?30:0);
          // Keep the arm in reach when the system cursor returns away from it.
          near=near||(!free&&Math.abs(ax-width/2)<120&&Math.abs(ay-height/2)<85)||
            (Math.abs(ax-mx)<=Math.min(150,width/2)+pad&&Math.abs(ay-my)<=100+pad);
        }
        if(distance<best&&near){candidate=f;x=px;y=py;best=distance}
      }
      if(!candidate){clearFixture();return}
      if(nearby!==candidate||now>=nextCheck){
        nextCheck=now+65;
        if(visibleFixture(x,y)!==candidate){clearFixture();return}
        if(nearby!==candidate){
          clearFixture();
          nearby=candidate;
          if(candidate.kind==='arm'&&arm){
            arm.inert=false;
            arm.dataset.visible='true';
          }else hint.dataset.visible='true';
        }
        renderer.domElement.style.cursor=tracking&&best<=75&&visibleFixture(cursorX,cursorY)===candidate?'pointer':'';
      }
      if(candidate.kind==='arm'&&arm){
        const left=Math.round((armPoint.x+1)*width*4)/8,top=Math.round((1-armPoint.y)*height*4)/8;
        if(lastArmX!==left||lastArmY!==top){
          lastArmX=left;lastArmY=top;
          arm.style.setProperty('--arm-x',left+'px');
          arm.style.setProperty('--arm-y',top+'px');
        }
      }else{
        const left=Math.max(104,Math.min(width-104,Math.round(x)));
        const top=Math.max(80,Math.min(height-85,Math.round(y)-(y>148?58:-58)));
        if(hint.style.left!==left+'px')hint.style.left=left+'px';
        if(hint.style.top!==top+'px')hint.style.top=top+'px';
      }
    }
    const leaveStage=(event:Event)=>{
      if(event instanceof PointerEvent&&event.relatedTarget instanceof Node&&arm?.contains(event.relatedTarget))return;
      outside=true;overGlass=false;clearFixture();
    };
    window.addEventListener('pointermove',hover);
    container.addEventListener('pointerleave',leaveStage);
    window.addEventListener('blur',leaveStage);
    let pressedFixture:Fixture|undefined;
    let draggingPanel=false;
    const onPointerDown = (e: PointerEvent) => {
      if(document.pointerLockElement||shell?.dataset.freeLook)return;
      clearFixture();
      // A docked sheet also allows dragging the uncovered scene. Only
      // dismiss it on a tap, and never pass that tap through to a seat.
      draggingPanel=aimPage(shell?.dataset.panel);
      if(e.button!==0||!e.isPrimary||(shell?.dataset.panel&&!draggingPanel)||document.querySelector('dialog[open],[data-room-modal],.rp-pop'))return;
      pressedFixture=fixtureAt(e);
      lookOffsetRef.current.dragging = true;
      lookOffsetRef.current.lastX = e.clientX;
      lookOffsetRef.current.lastY = e.clientY;
      pointerDownPos = {x:e.clientX,y:e.clientY,id:e.pointerId,moved:false};
    };

    const onPointerMove = (e: PointerEvent) => {
      if(e.pointerId!==pointerDownPos.id||!lookOffsetRef.current.dragging)return;
      if(Math.hypot(e.clientX-pointerDownPos.x,e.clientY-pointerDownPos.y)>6)pointerDownPos.moved=true;
      if(!pointerDownPos.moved)return;
      const mode = stateRef.current.cameraMode;
      if (mode !== 'seat' && mode !== 'cinema' && mode !== 'audience') return;
      const dx = e.clientX - lookOffsetRef.current.lastX;
      const dy = e.clientY - lookOffsetRef.current.lastY;
      lookOffsetRef.current.lastX = e.clientX;
      lookOffsetRef.current.lastY = e.clientY;
      if(rotateSeat(lookOffsetRef.current,dx,dy,1,mode!=='cinema'&&!!stateRef.current.seatControls))queueLook();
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
      if (!lookOffsetRef.current.dragging||pointerDownPos.id!==e.pointerId) return;
      cancelLookDrag();
      if(draggingPanel){
        if(!pointerDownPos.moved)stateRef.current.seatControls?.closePanel();
        return;
      }
      if(pointerDownPos.moved||e.target!==renderer.domElement)return;
      const cur=stateRef.current;
      if (cur.selected){select('');return}
      if (cur.cameraMode==='focus'||cur.cameraMode==='cinema'||cur.cameraMode==='audience'&&cur.seatControls?.closeUp)return;
      const moved = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
      if (moved > 6) return;

      const target=fixtureAt(e);
      if(target!==pressedFixture)return;
      if(target&&cur.seatControls){
        act(target);
        return;
      }
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hit=cur.interactive?hitAvatar():undefined;
      // A seat back in front of a more distant head wins the hit test.
      raycaster.far=hit?.nearest??Infinity;
      const seat=interior.pickSeat(raycaster);
      raycaster.far=Infinity;
      const who=seat?cur.members.find(m=>m.seatId===seat)?.userId:hit?.selected;
      if(who&&cur.interactive){
        if(who!==cur.myUserId)select(who);
      }else if(seat)cur.onPickSeat(seat);
      else if(e.pointerType==='mouse'&&cur.cameraMode==='seat')mouseLook.current?.request();
    };

    const retryDriver=()=>{
      stopRtx();
      receiverSR.policy.retryDriver();
    };
    window.addEventListener('syncstage-driver-retry',retryDriver);
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', cancelLookDrag);
    window.addEventListener('blur', cancelLookDrag);

    const onResize = () => {
      if (!container) return;
      width=container.clientWidth;height=container.clientHeight;
      camera.aspect = container.clientWidth / Math.max(1, container.clientHeight);
      const ratio = stateRef.current.lowLoad ? scaleForBudget() : Math.min(window.devicePixelRatio, 1.5);
      if (ratio !== renderer.getPixelRatio()) renderer.setPixelRatio(ratio);
      camera.updateProjectionMatrix();
      renderer.setSize(container.clientWidth, container.clientHeight);
    };
    window.addEventListener('resize', onResize);
    const resizeObserver = new ResizeObserver(() => onResize());
    resizeObserver.observe(container);

    // ==================== 8. 视频纹理与银幕光照 ====================
    let boundCanvas: HTMLCanvasElement | null = null;
    let revision = -1, canvasWidth = 0, canvasHeight = 0;
    let videoTexture: CinemaCanvasTexture | CinemaVideoTexture | null = null;
    let boundVideo: HTMLVideoElement | null = null;
    let lastHdr=false;
    let projection = 0;
    const restingLeft = leftBounce.color.clone(), restingRight = rightBounce.color.clone();
    const restingCenter = centerBounce.color.clone(), unlit = new THREE.Color(0);
    const targetCamPos = new THREE.Vector3();
    const targetLookAt = new THREE.Vector3();
    const targetCamBasis = new THREE.Matrix4();
    const targetCamRotation = new THREE.Quaternion();
    const baseDir = new THREE.Vector3();
    const lookRotation = new THREE.Euler(0, 0, 0, 'YXZ');
    let framing: { view: CinemaView; aspect: number; x: number; y: number; frame: ReturnType<typeof frameCinema> } | undefined;
    let lastFrameTime = performance.now();
    let nextRender = 0;
    let restDue = 0;
    let artAfter = 0;
    let restCamera = stateRef.current.cameraMode;
    let restLights = stateRef.current.houseLightsOn;
    let animId = 0;

    const animate = (nowPerf: number) => {
      animId = requestAnimationFrame(animate);
      const backgroundShare = !window.syncstageDesktop?.onWindowMinimized && stateRef.current.sharingLocally && (document.hidden || !document.hasFocus());
      if (backgroundShare && nowPerf - lastFrameTime < 100) return;
      // Only pace a settled, solitary, empty hall. A new video or an
      // interaction wakes it on the first rAF, including high-Hz mice.
      const cur = stateRef.current;
      const freeLook=cur.cameraMode==='seat'&&!!shell?.dataset.freeLook;
      if(freeLook&&steady.pending)steady.flush(performance.now());
      const turning=freeLook&&(steady.pending||seatMotion.active(nowPerf));
      const resting=!turning&&cur.vacant && !cur.screenIdle && !cur.publishingScreen && !cur.sharingLocally &&
        !cur.decodedScreenRef?.current && !cur.activeVideoRef.current?.srcObject &&
        !cur.activeVideoRef.current?.currentSrc && !cur.activeVideoRef.current?.getAttribute('src') &&
        cur.curtainOpen && cur.members.length<=1 && !cur.activeSpeakers.length &&
        cur.cameraMode===restCamera && cur.houseLightsOn===restLights &&
        !lookOffsetRef.current.dragging && !pendingReactionsRef.current.length &&
        !pendingDanmakuRef.current.length && !liveQueue.current.length &&
        !reactionMapRef.current.size && (cur.entryWakeRef?.current??1)>=1;
      if(resting && nowPerf+.5<restDue)return;
      const economy = cur.lowLoad;
      const sceneMode = getSceneMode();
      if (economy && nowPerf + 0.75 < nextRender) return;
      if (economy) nextRender = (nowPerf - nextRender > 1000 / 60 ? nowPerf : nextRender) + 1000 / 60;
      if (lastBudget !== economy) {
        lastBudget = economy;
        renderer.setPixelRatio(economy ? scaleForBudget() : Math.min(window.devicePixelRatio, 1.5));
      }
      const elapsed = (nowPerf - lastFrameTime) / 1000;
      const dt = Math.min(0.05, elapsed);
      lastFrameTime = nowPerf;
      const nowMs = Date.now();
      const smoothMotion=cur.animateLights&&!reducedMotion.matches;
      const zones = houseFade.update(cur.houseLightsOn, smoothMotion, elapsed);
      const lightLevel = zones.ambient;
      houseLights.intensity = 1.9 * lightLevel;

      // 动态热切换当前活跃的 <video>（直链流、NAS 影片或 LiveKit 投屏流），零 WebGL 重建
      if (cur.screenIdle && videoTexture) {
        videoTexture.dispose();
        videoTexture = null;
        boundVideo = null;
        boundCanvas = null;
        revision = -1;
      }
      const surface = cur.screenIdle ? null : cur.decodedScreenRef?.current;
      const canvas = surface?.canvas;
      const activeVideoEl = canvas || cur.screenIdle ? null : cur.activeVideoRef.current;
      if (canvas && (boundCanvas !== canvas || canvas.width !== canvasWidth || canvas.height !== canvasHeight)) {
        videoTexture?.dispose();
        boundVideo = null;
        boundCanvas = canvas;
        canvasWidth = canvas.width; canvasHeight = canvas.height;
        videoTexture = new CinemaCanvasTexture(canvas);
        bindCinemaTexture(screenMat, videoTexture);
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
        bindCinemaTexture(screenMat, videoTexture);
        boundCanvas = null;
        boundVideo = activeVideoEl;
      }

      const frameReady = Boolean(canvas) || Boolean(
        activeVideoEl &&
          (activeVideoEl.srcObject || activeVideoEl.currentSrc || activeVideoEl.getAttribute('src')) &&
          activeVideoEl.readyState >= 2 &&
          activeVideoEl.videoWidth > 0
      );

      // Keep the last picture, its crop and the screen lighting through a seek.
      const hasActiveSignal = frameReady || (activeVideoEl !== null && videoTexture instanceof CinemaVideoTexture &&
        videoTexture.canHoldFrame(cur.nasTicket));
      // Keep the WebRTC receiver playing; texture invalidation belongs to CinemaVideoTexture.
      if (frameReady && activeVideoEl?.srcObject && activeVideoEl.paused) {
        activeVideoEl.play().catch(() => {});
      }
      // A seek, buffering, disabled viewing or a missing first frame must
      // never reveal the standby art. Playback bypasses even the idle clock.
      const standbyScreen=interior.standbyScreen;
      // A stop/reselect can briefly publish an empty snapshot. Give switches
      // 1.5 s of black between sources, never delaying an arriving frame.
      if(!cur.vacant || hasActiveSignal || cur.screenIdle || cur.publishingScreen || cur.sharingLocally){
        artAfter=nowPerf+1500;
      }
      // Local opt-out uses a quiet, static screen. Never reuse a captured frame.
      const receiverRest=cur.screenIdle && !cur.publishingScreen && cur.receiverIdle;
      screenMesh.material = hasActiveSignal ? screenMat :
        receiverRest ? standbyScreen.receiver(receiverRest) :
        (nowPerf>=artAfter && (cur.curtainOpen || !interior.curtainStable))
          ? standbyScreen.present(elapsed, getMotion(), economy || document.hidden || sceneMode==='performance',
              getScreenLight().reduceFlashes,renderer,cur.members,cur.activeSpeakers)
          : standbyScreen.waiting;
      if(receiverRest || screenMesh.material===screenMat || screenMesh.material===standbyScreen.waiting)standbyScreen.sleep(elapsed);

      // OBS 风格动态比例与四边裁剪映射（彻底消除 21:9 / 4:3 / 竖屏窗口拉伸变形，同时联动银幕弹幕层）
      const width = canvas?.width ?? activeVideoEl?.videoWidth ?? 0;
      const height = canvas?.height ?? activeVideoEl?.videoHeight ?? 0;
      if (videoTexture && frameReady && height > 0) {
        const tf = cur.screenTransform || DEFAULT_SCREEN_TRANSFORM;
        const cL = Math.max(0, Math.min(0.45, tf.cropLeft || 0));
        const cR = Math.max(0, Math.min(0.45, tf.cropRight || 0));
        const cT = Math.max(0, Math.min(0.45, tf.cropTop || 0));
        const cB = Math.max(0, Math.min(0.45, tf.cropBottom || 0));

        let repU = Math.max(0.1, 1 - cL - cR);
        let repV = Math.max(0.1, 1 - cT - cB);
        let offU = cL;
        let offV = cB;

        const screenRatio = frameRatio;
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
        videoTexture.repeat.set(repU, repV);
        videoTexture.offset.set(offU, offV);
      } else if (!hasActiveSignal) {
        screenMesh.scale.set(1,broadcastHeight/screenFrame.height,1);
      }
      // Keep the 16:9 comment layout inside the active picture without stretching glyphs.
      dmMesh.scale.setScalar(Math.min(screenFrame.width*screenMesh.scale.x,
        screenFrame.height*screenMesh.scale.y*DM_WIDTH/DM_HEIGHT));

      projection = THREE.MathUtils.damp(projection, hasActiveSignal && cur.curtainOpen ? 1 : 0, 3.8, dt);
      const litScreen = hasActiveSignal && cur.curtainOpen;
      // Mark a decoded frame before the light pass, even when looking away from
      // the screen. WebGLTextures shares the same upload with the main render.
      const skipLighting = backgroundShare || (cur.sharingLocally && !document.hasFocus());
      if (frameReady && videoTexture instanceof CinemaVideoTexture) videoTexture.prepareFrame(nowPerf, cur.nasTicket);
      const lighting = getScreenLight();
      const fade = 1 - Math.exp(-4 * dt);
      leftBounce.color.lerp(litScreen ? unlit : restingLeft, fade);
      rightBounce.color.lerp(litScreen ? unlit : restingRight, fade);
      centerBounce.color.lerp(litScreen ? unlit : restingCenter, fade);
      const darkAmbient = THREE.MathUtils.lerp(0.44, .0055 * lighting.ambient, projection);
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
      interior.update(cur.curtainOpen, lightLevel, projection, dt, nowPerf, cur.cameraMode==='overview',zones);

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

      const first=avatarBudget.begin(cur.members.length);
      const reducedDetail=economy||sceneMode==='performance'||cur.publishingScreen||cur.sharingLocally;
      for(let offset=0;offset<cur.members.length;offset++){
        const index=(first+offset)%cur.members.length;
        const member=cur.members[index];
        if(!member.seatId)continue;
        let rig=avatarRigs.get(member.userId);
        const mine=member.userId===cur.myUserId;
        const printName=cur.showAvatarNames?member.nickname:'';
        const relocating=rig&&rig.seat!==member.seatId;
        const reactionActive=reactionMapRef.current.has(member.userId);
        if(rig&&sameLook(rig.appearance,member.avatar))rig.appearance=member.avatar;
        const changed=!rig||rig.appearance!==member.avatar||relocating||rig.printName!==printName;
        const apply=changed&&avatarBudget.allow(index,rig?.appearance,member.avatar,
          mine||!!relocating||!rig&&reactionActive||!!rig?.printName&&!printName,performance.now());
        if(!rig){
          if(!apply)continue;
          rig=avatarModels.create(member.nickname||member.userId);
          avatarRigs.set(member.userId,rig);
        }
        const [x,y,z]=getSeatPosition3D(member.seatId);
        rig.group.position.set(x,y,z);
        rig.group.visible=!(mine&&(cur.cameraMode==='seat'||cur.cameraMode==='cinema'));
        const distance=camera.position.distanceToSquared(rig.group.position);
        if(apply)updateAvatarAppearance(rig,member.avatar,member.seatId,printName,distance,reducedDetail);
        else if(rig.group.visible)rig.setDetail(distance,reducedDetail);
        updateAvatarName(rig,member.nickname,cur.showAvatarNames&&rig.group.visible);
        // Submit the first rig even if its body starts outside the frame.
        if(apply&&(warmAudience||warmLayers&&member.avatar.art)){
          warmAudience=false;
          if(member.avatar.art)warmLayers=false;
          renderer.compile(rig.group,camera,scene);
        }
        // Hidden idle poses are still advanced at 30 Hz. Gestures and
        // speech retain the full cadence, including off-camera prop releases.
        const speaking=cur.activeSpeakers.includes(member.userId);
        if(!rig.group.parent&&!apply&&!reactionActive&&!speaking&&rig.skipped+dt<1/30){
          rig.skipped+=dt;
          continue;
        }
        const step=Math.min(.05,rig.skipped+dt);
        rig.skipped=0;
        rig.group.rotation.y = Math.atan2(x, z-screenFrame.z);
        const screenPitch = Math.atan2(screenFrame.y - (y + 0.68), Math.hypot(x, z-screenFrame.z));
        const liveLook = remoteLookRef.current.get(member.userId);
        const latestLook = liveLook && liveLook.updatedAt >= (member.look?.updatedAt ?? 0) ? liveLook : member.look;
        const look = mine ? lookOffsetRef.current : latestLook;
        let reaction = reactionMapRef.current.get(member.userId);
        if (reaction && nowMs - reaction.startedAt > 2800) {
          reactionMapRef.current.delete(member.userId);
          reaction = undefined;
        }
        animateAvatar(rig, step, nowMs, seatedTurn(mine?poseYawRef.current:look?.yaw ?? 0), Math.min(.6,Math.max(-.55,look?.pitch ?? 0)), screenPitch,
          speaking, reaction, smoothMotion);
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
        const origin=p.origin;
        if(!origin.released&&p.lead){
          const rig=avatarRigs.get(origin.userId);
          const sameGesture=reactionMapRef.current.get(origin.userId)?.startedAt===origin.startedAt;
          if(rig&&rig.seat===origin.seatId&&sameGesture)rig.arms[1].prop.getWorldPosition(origin.position);
          origin.released=age>=0||!sameGesture;
        }
        const t=placeProp(p.object,origin.position,p.end,age,p.flightMs,p.arcHeight,p.scale,
          p.lead&&(age>=0||(!origin.released&&!!avatarRigs.get(origin.userId)?.group.visible)));
        if(age<0)continue;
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
      const mySeatPos = getSeatPosition3D(me?.seatId || 11);

      const closeUp=cur.cameraMode==='audience'&&cur.seatControls?.closeUp&&me?.seatId;
      const eyeHeight=seatEye.height+(cur.seatControls?.offset??0);
      let viewFov = 56, lensShift = 0;
      const look = lookOffsetRef.current;
      if (cur.cameraMode === 'cinema') {
        const { x, y } = screenMesh.scale;
        const { aspect } = camera;
        if (!framing || framing.view !== cur.view || framing.x !== x || framing.y !== y || framing.aspect !== aspect) {
          framing = { view: cur.view, aspect, x, y, frame: frameCinema(cur.view, screenFrame.width*x, screenFrame.height*y, aspect) };
        }
        const { frame } = framing;
        targetLookAt.copy(screenMesh.position);
        targetLookAt.y += frame.rise;
        targetCamPos.copy(targetLookAt);
        targetCamPos.z += frame.distance;
        viewFov = frame.fov;
      } else if (cur.cameraMode === 'focus') {
        targetCamPos.set(0,screenFrame.y,-3.25);
        targetLookAt.copy(screenMesh.position);
        const fit=Math.max(screenFrame.width*screenMesh.scale.x/camera.aspect,screenFrame.height*screenMesh.scale.y);
        viewFov=THREE.MathUtils.radToDeg(2*Math.atan2(fit,2*(targetCamPos.z-screenFrame.z)*.99));
      } else if (cur.cameraMode === 'overview') {
        targetCamPos.set(...overviewEye);
        targetLookAt.set(...overviewTarget);
        viewFov = overviewFov(camera.aspect);
      } else if(closeUp){
        const [x,y,z]=mySeatPos;
        const angle=Math.atan2(x,z-screenFrame.z);
        targetCamPos.set(x-1.38*Math.sin(angle),y+.68,z-1.38*Math.cos(angle));
        targetLookAt.set(x,y+.43,z-.18);
        viewFov=THREE.MathUtils.clamp(2*Math.atan2(.68,1.2*Math.min(1,camera.aspect))*180/Math.PI,59,100);
      } else if (cur.cameraMode === 'audience') {
        targetCamPos.set(0, 2.32, -8.32);
        targetLookAt.set(0, 3.10, 0.35);
      } else {
        targetCamPos.set(mySeatPos[0], mySeatPos[1]+eyeHeight, mySeatPos[2]+seatEye.depth);
        const seat = frameSeat(targetCamPos.x, targetCamPos.y, targetCamPos.z, camera.aspect,screenFrame);
        viewFov = seat.fov;
        lensShift = seat.shift;
        neutralRail(targetCamPos,viewFov,lensShift,neutral);
        baseDir.subVectors(screenMesh.position, targetCamPos);
        const forwardYaw=Math.atan2(-baseDir.x,-baseDir.z);
        const wakeLag = Math.max(0, 1 - (cur.entryWakeRef?.current ?? 1));
        const cue=cur.seatControls?.cue;
        if(cue&&cue!==seenCue){
          seenCue=cue;
          tracking=overGlass=outside=false;
          if(cue.target==='arm'&&me?.seatId){
            const target=fixtures.fixtures[me.seatId-1];
            const delta=armPoint.subVectors(target.center,targetCamPos);
            delta.y+=.095;
            const angle=Math.atan2(-delta.x,-delta.z)-forwardYaw;
            look.yaw=Math.atan2(Math.sin(angle),Math.cos(angle));
            look.pitch=Math.atan2(delta.y,Math.hypot(delta.x,delta.z));
          }else look.pitch=look.yaw=0;
          steady.clear();
          aim?.clear();
          seatMotion.reset(look);
          queueLook();
        }
        // Match the clock used by input callbacks. rAF's timestamp can be
        // older than the most recent packet delivered in this frame.
        const response=reducedMotion.matches?'直接':cur.seatLook?.response??'柔和';
        const {pitch,yaw}=freeLook?seatMotion.sample(look,performance.now(),dt,response):look;
        lensShift=seatedLensShift(lensShift,pitch);
        if(cur.seatControls&&returnButton.current){
          const hide=!!(shell?.dataset.freeLook||shell?.dataset.panel||cur.selected||Math.abs(yaw)<.8&&pitch>-.5);
          if(returnButton.current.hidden!==hide)returnButton.current.hidden=hide;
        }
        baseDir.set(0,0,-1).applyEuler(lookRotation.set(pitch - wakeLag * 0.16, forwardYaw+yaw, 0));
        targetLookAt.copy(targetCamPos).add(baseDir.multiplyScalar(8));
      }

      if(cur.cameraMode!=='seat'&&returnButton.current&&!returnButton.current.hidden)returnButton.current.hidden=true;
      const wakeFovBoost = Math.max(0, 1 - (cur.entryWakeRef?.current ?? 1)) * 7;
      const targetFov = (cur.cameraMode === 'audience'&&!closeUp
        ? THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan2(4.8, 6.2 * camera.aspect)), 63, 100)
        : viewFov) + wakeFovBoost;
      targetCamBasis.lookAt(targetCamPos, targetLookAt, camera.up);
      targetCamRotation.setFromRotationMatrix(targetCamBasis);
      if(cur.cameraMode==='cinema' && look.dragging){
        // Keep the cinema lens and pivot. Crossing a drag threshold used to
        // swap both position and field of view with the physical seat.
        targetCamRotation.multiply(turn.setFromEuler(turnEuler.set(look.pitch,look.yaw,0)));
      }
      // Apply mouse rotation without the cinematic interpolation used for camera transitions.
      if(!freeLook)seatMotion.reset(look);
      const direct=cur.cameraMode==='seat'&&(!smoothMotion||freeLook);
      const rotated=direct&&!camera.quaternion.equals(targetCamRotation);
      if(direct)camera.quaternion.copy(targetCamRotation);
      if(!smoothMotion&&cur.cameraMode==='seat')camera.position.copy(targetCamPos);
      // Direct rotation was already copied above, so settleCamera alone
      // cannot tell the idle and repeated-frame budgets that we moved.
      const moving=settleCamera(camera,targetCamPos,targetCamRotation,targetFov,dt,renderer.domElement.height,lensShift,freeLook)||rotated||turning;
      restCamera=cur.cameraMode;
      restLights=cur.houseLightsOn;
      if(resting && !hasActiveSignal && !moving && interior.curtainStable && zones.settled &&
        projection<.001 && !activeDanmaku.length && !activeProjectiles.length &&
        !activeBursts.length && !activeBillboards.length){
        const interval=1000/(getMotion().standby && !economy && sceneMode!=='performance'?60:30);
        restDue=(nowPerf-restDue>=interval?nowPerf:restDue)+interval;
      }else restDue=0;
      const insideSeat=lightField.setSeatEye(camera.position,eyeHeight,cur.cameraMode==='seat'?mySeatPos:undefined);
      const near=insideSeat?seatNearPlane(camera.projectionMatrix.elements):.1;
      if(Math.abs(camera.near-near)>1e-6){
        camera.near=near;
        camera.updateProjectionMatrix();
      }
      // The local avatar must not reappear around the eye as we start to
      // leave the seat for the audience or overview camera.
      if(insideSeat && me && cur.cameraMode!=='seat'){
        const self=avatarRigs.get(me.userId);
        if(self)self.group.visible=false;
      }

      // Evaluate the CURRENT camera, including the latest mouse sample.
      // A detached root avoids Three's recursive matrix updates even for
      // invisible children. Both parents have the identity transform.
      audience.update(camera);
      for(const rig of avatarRigs.values()){
        const actor=rig.group;
        if(actor.visible&&audience.intersects(actor.position)){
          if(!actor.parent)avatarsRoot.add(actor);
        }else if(actor.parent)avatarsRoot.remove(actor);
      }
      aimedBeforeMove=false;
      checkApproach(nowPerf,me?.seatId||0);
      fixtures.update(cur.cameraMode==='seat'?me?.seatId||0:0,lightLevel,nearby);
      if(cur.selected||screenControls?.current){
        const page=shell?.dataset.panel;
        const seated=cur.cameraMode==='seat';
        const centerOpen=aimPage(page);
        // Don't pin to a camera flying from the audience back to the seat.
        if(!centerOpen)centerDetached=false;
        else if(!seated)centerDetached=true;
        if(!anchors.panel(camera,centerOpen&&!centerDetached,lightLevel,me?.seatId??0,freeLook?samplePanel:undefined)){
          cur.seatControls?.closePanel();
        }
        if(seated)anchors.world(camera,neutral,railBlocked);
        else anchors.screen(camera,screenMesh,cur.cameraMode==='focus'||cur.cameraMode==='audience');
      }
      if(freeLook&&!aimedBeforeMove)aim?.update(performance.now());
      if(cur.selected){
        const rig=avatarRigs.get(cur.selected);
        let visible=!!rig?.group.visible;
        if(rig&&visible){
          rig.head.getWorldPosition(head);
          const distance=camera.position.distanceTo(head);
          head.project(camera);
          visible=anchors.person(head);
          if(visible&&nowPerf-lastOcclusion>200){
            lastOcclusion=nowPerf;
            blocker.setFromCamera(pointer.set(head.x,head.y),camera);
            blocker.far=distance;
            const seat=interior.pickSeat(blocker);
            if(seat&&seat!==rig.seat)visible=false;
          }
        }
        if(!visible)select('');
      }
      const prefs = getPicture();
      const smart=prefs.mode==='smart';
      if(surface)surface.retainSdr=!economy&&!cur.publishingScreen&&!cur.sharingLocally&&
        !document.hidden&&cur.curtainOpen&&hdr.wantsSdr;
      const hdrActive=hdr.update(nowPerf,camera,screenMesh,videoTexture,activeVideoEl,surface?.hdrFrame,
        hasActiveSignal && cur.curtainOpen && !economy && !cur.publishingScreen && !cur.sharingLocally && !document.hidden,surface?.nativeHdr,lighting.reduceFlashes,comparingPicture(),surface?.sample,frameReady&&surface?.hdrInput===false);
      const patches=hdr.sampleLight(nowPerf,hdrActive && lighting.enabled && lighting.strength>0 &&
        lighting.quality==='电影' && !skipLighting);
      lightField.update(litScreen && !skipLighting ? videoTexture : null, screenMesh.scale, nowPerf,
        projection * (1 - lightLevel * .92), lighting, economy, lightLevel, patches);
      surfaceDM.gain.value=hdr.captionGain;
      const exposure=hdr.roomExposure;
      const hdrChanged=hdrActive!==lastHdr || exposure!==renderer.toneMappingExposure;
      renderer.toneMappingExposure=exposure;
      lastHdr=hdrActive;
      if(hdrActive)screenMesh.material=hdr.hole;
      const canEnhance = !hdr.detected && !pictureFailed && !surface?.hdrInput && hasActiveSignal && cur.curtainOpen &&
        (!smart || cur.watchingShare || !!canvas) &&
        pictureAllowed(prefs,cur.publishingScreen || cur.sharingLocally,economy,document.hidden,!!cur.screenIdle);
      const automatic=smart || prefs.mode==='quality';
      const allowAI=automatic && prefs.smartRtx!==false;
      if (!automatic || !canEnhance) reconstruction.reset();
      if (!allowAI || !canEnhance) receiverSR.reset();
      const manualSR=prefs.mode==='rtx'||prefs.mode==='gaming';
      if (!automatic || !canEnhance) reportStrategy((automatic||manualSR)&&hdrActive?(hdr.scaleLabel||'原始分辨率'):'');
      if (rtx && (!canEnhance || (!allowAI && !manualSR))) stopRtx();
      if (nativeAA.map && nativeAA.map!==videoTexture) nativeAA.map=null;
      if (!canEnhance || !videoTexture) {
        screenArea.reset();
        picture?.release();
        nativeAA.map=null;
      } else if (frameReady && !screenArea.update(camera,screenMesh,renderer.domElement.width,
          renderer.domElement.height,width,height,videoTexture.repeat.x,videoTexture.repeat.y,nowPerf)) {
        if (screenArea.expired(nowPerf)) {
          reportStrategy('');
          stopRtx();
          picture?.release();
        }
      } else {
        if (!comparingPicture()) {
          try {
            picture ??= createPicturePass(renderer);
            if(automatic && !picture.prepare()){
              reportStrategy('正在准备 · 保留原画');
            } else if (frameReady) {
              let strategy=automatic ? reconstruction.choose(nowPerf,videoTexture.id,width,height,
                screenArea.width,screenArea.height,surface?.sample) : null;
              if(!smart && strategy!==strategies.protected && strategy!==strategies.distant)strategy=null;
              const engine=manualSR ? (prefs.mode==='gaming'?'gaming':'rtx') :
                allowAI && strategy!==strategies.protected ? receiverSR.choose(nowPerf,smart?'smart':'quality',
                  videoTexture.id,width,height,screenArea.width,screenArea.height,surface?.sample,videoTexture.version) : undefined;
              if(rtx && rtx.engine!==engine)stopRtx();
              const enhanced = engine
                ? (rtx ??= new RtxPass(engine)).draw(videoTexture,width,height,screenArea.width,
                    screenArea.height,automatic || prefs.protect!==false,nowPerf)
                : null;
              if(automatic){
                if(engine && rtx?.failed){
                  receiverSR.policy.fail(engine,rtx.failed,nowPerf);
                  stopRtx();
                }
                const base=strategy?.label??'超清';
                reportStrategy(engine && enhanced && enhanced!=='native' ? engineName(engine) :
                  engine && rtx?.initializing ? base+' · 正在准备 '+engineName(engine) :
                  receiverSR.policy.reason ? base+' · '+receiverSR.policy.reason : base);
              }
              if (enhanced || (strategy && !strategy.filter)) {
                if (enhanced && enhanced !== 'native') screenMesh.material = enhanced;
                else if (strategy===strategies.distant || (!strategy && screenArea.width < width*.9)) {
                  if (nativeAA.map!==videoTexture) bindCinemaTexture(nativeAA,videoTexture);
                  updateNativeAA(videoTexture,width,height);
                  screenMesh.material=nativeAA;
                }
                picture.release();
              } else screenMesh.material = picture.draw(videoTexture,width,height,strategy?.filter ?? pictureOptions(prefs),screenArea);
            } else if (picture.held()) {
              screenMesh.material = picture.held()!;
            }
          } catch {
            // An unsupported filter must never interrupt playback or sharing.
            stopRtx();
            pictureFailed=true;
            picture?.dispose();
            picture=undefined;
          }
        }
      }
      const bypassScene = economy || cur.publishingScreen || cur.sharingLocally || document.hidden || !!cur.screenIdle;
      lightField.updateHall(!bypassScene && sceneMode!=='performance',dt);
      const desired = sceneScale(sceneMode,renderer.domElement.width,renderer.domElement.height,sceneLimit);
      const scale = sceneBudget.update(sceneMode,nowPerf,desired,moving,bypassScene);
      const filter = bypassScene ? 0 : sceneMode==='performance' ? 2 : sceneMode==='ultra' ? 16 : sceneMode==='fine' ? 8 : 0;
      interior.setFiltering(Math.min(filter,maxFilter));
      interior.setMaterials(!bypassScene && sceneMode!=='performance');
      interior.updateLod(camera.position, bypassScene || sceneMode==='performance');
      const showProjector = lighting.projector && lighting.enabled && lighting.quality==='电影' &&
        !lighting.reduceFlashes && !bypassScene && sceneMode!=='performance' && litScreen &&
        interior.curtainStable && !skipLighting;
      projector.update(camera,showProjector,lightLevel,dt,scale*renderer.domElement.height/1080);
      if (!hdrChanged && scale<1 && !rtx && !manualSR &&
          repeats.skip(nowPerf,videoTexture?.id ?? -1,videoTexture?.version ?? -1,moving || look.dragging || zones.changed)) return;
      const experiment=sceneMode==='smaa' && sceneBudget.state==='smaa' &&
        renderer.domElement.width*renderer.domElement.height<=3_800_000;
      // Do not reuse a frame with any animated geometry. Movie and captions
      // are drawn in the final pass and never affect the static occlusion mask.
      // Windows scales SDR surfaces on an HDR desktop. Compensating inside
      // the 8-bit drawing buffer would collapse the darkest seat gradients.
      // Preserve the original direct path when sharing, hidden or low load.
      const compensatedRoom=!bypassScene && exposure<1;
      if (scale===1 && !experiment && !compensatedRoom) {
        if (bypassScene || sceneMode==='balanced') scenePass?.release();
        else scenePass?.idle(nowPerf);
        exposeAtmosphere(exposure);
        renderer.render(scene,camera);
        hdrTrace.room='直绘';
        reportSceneQuality(1,sceneBudget.state==='smaa'?'limited':sceneBudget.state);
        return;
      }
      let stable=!moving && !activeProjectiles.length && !activeBursts.length &&
        !activeBillboards.length && interior.curtainStable &&
        !zones.changed && zones.settled &&
        Math.abs(projection-Number(litScreen))<.0001;
      if(avatarsRoot.children.length)stable=false;
      scenePass ??= createScenePass(renderer);
      exposeAtmosphere(1);
      if(scenePass.render(scene,camera,screenMesh,dmMesh,scale,nowPerf,
          stable ? lightField.revision+interior.materialRevision+fixtures.revision : undefined,lighting,experiment)){
        hdrTrace.room=scenePass.precision==='float16'?'FP16 + 抖动':compensatedRoom?'8 位 + 抖动':'8 位';
        reportSceneQuality(scale,experiment ? scenePass.smaaState : sceneBudget.state);
      }else{
        exposeAtmosphere(exposure);
        renderer.render(scene,camera);
        hdrTrace.room='直绘回退';
        reportSceneQuality(1,'unsupported');
      }
    };

    // Submit the other viewing directions with the same lights while the
    // entry transition is still covering the scene. No status reads here.
    if(parallel){
      renderer.compile(scene,camera);
      renderer.compile(avatarModels.paintProgram(),camera,scene);
    }
    setRenderPausedRef.current = (paused) => {
      cancelAnimationFrame(animId);
      if (paused) {
        steady.clear();
        clearFixture();
        aim?.clear();
        anchors.reset();
        hdr.reset();
        reportStrategy('');
        reconstruction.reset();
        receiverSR.reset();
        scenePass?.release();
        sceneBudget.reset();
        stopRtx();
        screenArea.reset();
        picture?.release();
        pendingReactionsRef.current.length = 0;
        pendingDanmakuRef.current.length = 0;
        liveQueue.current.length = activeDanmaku.length = 0;
      } else {
        lastFrameTime = performance.now();
        animId = requestAnimationFrame(animate);
      }
    };

    return () => {
      clearFixture();
      aim?.dispose();
      shell?.removeEventListener('syncstage-unlock',clearMouse);
      mouseLook.current?.dispose();
      mouseLook.current=undefined;
      fixtures.dispose();
      activateFixture.current=undefined;
      container.removeEventListener('pointerleave',leaveStage);
      window.removeEventListener('pointermove',hover);
      window.removeEventListener('blur',leaveStage);
      anchors.dispose();
      setRenderPausedRef.current = null;
      cancelAnimationFrame(animId);
      projector.dispose();
      lightField.dispose();
      resizeObserver.disconnect();
      window.removeEventListener('syncstage-driver-retry',retryDriver);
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
      stopRtx();
      picture?.dispose();
      nativeAA.dispose();
      reportStrategy('');
      hdr.dispose();
      screenMat.dispose();
      surfaceDM.dispose();
      videoTexture?.dispose();
      renderer.domElement.removeEventListener('webglcontextrestored', restoreScene);
      scenePass?.dispose();
      reportSceneQuality(1,'direct');
      renderer.dispose();
      container.removeChild(renderer.domElement);
    };
  }, []);

  useEffect(() => {
    mouseLook.current?.refresh();
  },[seatLook?.enabled,seatLook?.blocked,seatLook?.ready,suspended]);

  useEffect(() => {
    setRenderPausedRef.current?.(suspended);
  }, [suspended]);

  return (
    <div ref={containerRef} className="relative w-full h-full overflow-hidden cursor-grab active:cursor-grabbing">
      <HdrFirstLook/>
      <button ref={fixtureHint} type="button" className="sc-fixture-hint sc-glass"
        onClick={()=>activateFixture.current?.()} data-kind="exit">
        <LogOut/><span>退出放映厅<small>需确认</small></span><ChevronRight/>
      </button>
      <button type="button" ref={returnButton} className="sc-return sc-glass" hidden onClick={()=>{
        lookOffsetRef.current.yaw=lookOffsetRef.current.pitch=0;
        queueLook();
      }}>回到银幕</button>
      {seatLook?.enabled&&!seatLook.blocked&&lookHint&&<div className="sc-look-hint sc-glass" role="status">{lookHint}</div>}
      <div ref={memberCard} className="sc-member-anchor" hidden={!person}>
        {person&&audienceActions&&<AudienceCard key={person.userId} person={person} actions={audienceActions} close={()=>select('')}/>}
      </div>
    </div>
  );
};
