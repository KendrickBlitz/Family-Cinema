import type { DecodedScreen } from '../utils/webcodecsScreen';
import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import {
  DEFAULT_SCREEN_TRANSFORM,
  getSeatPosition3D,
  type ChatMessageItem,
  type RoomStateSnapshot,
  type TheaterCameraMode,
  type TheaterMember,
  type TheaterReactionEvent,
  type TheaterReactionType,
} from '../types';

interface Theater3DStageProps {
  renderPaused: boolean;
  decodedScreenRef?: React.RefObject<DecodedScreen | null>;
  activeVideoRef: React.RefObject<HTMLVideoElement | null>;
  roomState: RoomStateSnapshot | null;
  members: TheaterMember[];
  myUserId: string;
  activeSpeakers: string[];
  cameraMode: TheaterCameraMode;
  latestReaction: TheaterReactionEvent | null;
  latestMessage: ChatMessageItem | null;
  nativeDanmaku: ChatMessageItem[];
  danmakuEnabled: boolean;
  danmakuOpacity: number;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onChangeCameraMode: (mode: TheaterCameraMode) => void;
  onPickSeat: (seatId: number) => void;
}

interface ScreenDanmakuItem {
  text: string;
  color: string;
  row: number;
  x: number;
  speed: number;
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
};

interface ThrownProjectile {
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
  start: THREE.Vector3;
  end: THREE.Vector3;
  arcHeight: number;
  bornAt: number;
  flightMs: number;
  spinSpeed: number;
  splatColor: string;
}

interface ParticleBurst {
  points: THREE.Points;
  velocities: Float32Array;
  bornAt: number;
  ttlMs: number;
  gravity: number;
}

export const Theater3DStage: React.FC<Theater3DStageProps> = ({
  activeVideoRef, decodedScreenRef,
  renderPaused,
  roomState,
  members,
  myUserId,
  activeSpeakers,
  cameraMode,
  latestReaction,
  latestMessage,
  nativeDanmaku,
  danmakuEnabled,
  danmakuOpacity,
  isFullscreen,
  onToggleFullscreen,
  onChangeCameraMode,
  onPickSeat,
}) => {
  const setRenderPausedRef = useRef<((paused: boolean) => void) | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // 用 Ref 持有全部动态状态（含活跃 videoRef 与回调），供 60fps 渲染循环热读取，彻底杜绝切源时重建 WebGL 上下文
  const stateRef = useRef({
    activeVideoRef, decodedScreenRef,
    onPickSeat,
    members,
    myUserId,
    activeSpeakers,
    cameraMode,
    renderPaused,
    sharingLocally: Boolean(myUserId && roomState?.screenSharerIdentity === myUserId),
    curtainOpen: roomState?.curtainOpen ?? true,
    screenTransform: roomState?.screenTransform ?? DEFAULT_SCREEN_TRANSFORM,
    danmakuEnabled,
    danmakuOpacity,
  });
  stateRef.current = {
    activeVideoRef, decodedScreenRef,
    onPickSeat,
    members,
    myUserId,
    activeSpeakers,
    cameraMode,
    renderPaused,
    sharingLocally: Boolean(myUserId && roomState?.screenSharerIdentity === myUserId),
    curtainOpen: roomState?.curtainOpen ?? true,
    screenTransform: roomState?.screenTransform ?? DEFAULT_SCREEN_TRANSFORM,
    danmakuEnabled,
    danmakuOpacity,
  };

  const lookOffsetRef = useRef({ yaw: 0, pitch: 0, dragging: false, lastX: 0, lastY: 0 });
  const reactionMapRef = useRef<Map<string, { type: TheaterReactionType; until: number }>>(new Map());
  const pendingReactionsRef = useRef<TheaterReactionEvent[]>([]);
  const pendingDanmakuRef = useRef<ChatMessageItem[]>([]);

  useEffect(() => {
    if (!latestReaction || stateRef.current.renderPaused) return;
    reactionMapRef.current.set(latestReaction.userId, {
      type: latestReaction.type,
      until: Date.now() + 2800,
    });
    pendingReactionsRef.current.push(latestReaction);
  }, [latestReaction]);

  useEffect(() => {
    if (stateRef.current.renderPaused || !latestMessage || !latestMessage.danmaku || !latestMessage.text) return;
    pendingDanmakuRef.current.push(latestMessage);
  }, [latestMessage]);

  useEffect(() => {
    if (stateRef.current.renderPaused || !stateRef.current.danmakuEnabled || !nativeDanmaku.length) return;
    pendingDanmakuRef.current.push(...nativeDanmaku);
  }, [nativeDanmaku]);

  // 切换视角时重置转头偏移
  useEffect(() => {
    lookOffsetRef.current.yaw = 0;
    lookOffsetRef.current.pitch = 0;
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

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    // 上限 1.5x 避免 4K/200% 缩放屏渲染 4 倍像素挤占 GPU 投屏硬件编码带宽
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(renderer.domElement);

    // ==================== 1. 电影院建筑结构与阶梯地台 ====================
    const wallMat = new THREE.MeshStandardMaterial({ color: '#121218', roughness: 0.92 });
    const carpetMat = new THREE.MeshStandardMaterial({ color: '#181116', roughness: 0.96 });
    const acousticRibMat = new THREE.MeshStandardMaterial({ color: '#1c1c26', roughness: 0.85 });

    // 主地板与三层阶梯台
    const mainFloor = new THREE.Mesh(new THREE.BoxGeometry(15, 0.3, 16), carpetMat);
    mainFloor.position.set(0, -0.45, -1.5);
    scene.add(mainFloor);

    for (let r = 0; r < 3; r++) {
      const riserHeight = (r + 1) * 0.58;
      const riser = new THREE.Mesh(new THREE.BoxGeometry(11.6, riserHeight, 2.2), carpetMat);
      riser.position.set(0, riserHeight / 2 - 0.58, -1.8 + r * 2.15);
      scene.add(riser);

      // 两侧阶梯柔光琥珀色地灯条
      const stripGeo = new THREE.BoxGeometry(0.08, 0.04, 1.9);
      const stripMat = new THREE.MeshBasicMaterial({ color: '#f59e0b' });
      const leftStrip = new THREE.Mesh(stripGeo, stripMat);
      leftStrip.position.set(-5.2, r * 0.58 - 0.25, -1.8 + r * 2.15);
      const rightStrip = leftStrip.clone();
      rightStrip.position.x = 5.2;
      scene.add(leftStrip, rightStrip);
    }

    // 左右吸音侧墙 + 装饰竖条 + 天花板 + 后墙
    const leftWall = new THREE.Mesh(new THREE.PlaneGeometry(16, 8), wallMat);
    leftWall.rotation.y = Math.PI / 2;
    leftWall.position.set(-7.4, 3.4, -1.5);
    const rightWall = new THREE.Mesh(new THREE.PlaneGeometry(16, 8), wallMat);
    rightWall.rotation.y = -Math.PI / 2;
    rightWall.position.set(7.4, 3.4, -1.5);
    const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(15, 16), wallMat);
    ceiling.rotation.x = Math.PI / 2;
    ceiling.position.set(0, 7.2, -1.5);
    const frontWall = new THREE.Mesh(new THREE.PlaneGeometry(15, 8), wallMat);
    frontWall.position.set(0, 3.4, -9.2);
    scene.add(leftWall, rightWall, ceiling, frontWall);

    for (let z = -7.5; z <= 4.5; z += 1.6) {
      const ribL = new THREE.Mesh(new THREE.BoxGeometry(0.18, 6.2, 0.45), acousticRibMat);
      ribL.position.set(-7.3, 3.1, z);
      const ribR = ribL.clone();
      ribR.position.x = 7.3;
      scene.add(ribL, ribR);
    }

    // 影院四周 4 只固定环绕音箱可视化箱体（坐标与 CinemaAudioEngine FL/FR/SL/SR 声学定位一致）
    const speakerBoxMat = new THREE.MeshStandardMaterial({ color: '#0d0d12', roughness: 0.45, metalness: 0.35 });
    const speakerLedMat = new THREE.MeshBasicMaterial({ color: '#38bdf8' });
    const speakerPositions: Array<[number, number, number, number]> = [
      [-5.4, 3.2, -8.5, 0.25],
      [5.4, 3.2, -8.5, -0.25],
      [-7.05, 3.0, 0.2, Math.PI / 2 - 0.15],
      [7.05, 3.0, 0.2, -Math.PI / 2 + 0.15],
    ];
    for (const [sx, sy, sz, rotY] of speakerPositions) {
      const spkGroup = new THREE.Group();
      spkGroup.position.set(sx, sy, sz);
      spkGroup.rotation.y = rotY;
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.78, 0.32), speakerBoxMat);
      const led = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.03, 0.02), speakerLedMat);
      led.position.set(0, -0.3, 0.17);
      spkGroup.add(body, led);
      scene.add(spkGroup);
    }

    // ==================== 2. 无损原画 16:9 巨幕 & 电动红丝绒幕布 ====================
    const screenBezel = new THREE.Mesh(
      new THREE.BoxGeometry(10.0, 5.8, 0.16),
      new THREE.MeshStandardMaterial({ color: '#050507', roughness: 0.5 })
    );
    screenBezel.position.set(0, 3.05, -8.9);
    scene.add(screenBezel);

    const screenMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      toneMapped: false, // 关键：禁用色调映射，确保比赛计分牌与电影原画 100% 锐利无偏色
    });
    const screenMesh = new THREE.Mesh(new THREE.PlaneGeometry(9.6, 5.4), screenMat);
    screenMesh.position.set(0, 3.05, -8.8);
    scene.add(screenMesh);

    // 紧贴 3D 电影荧幕表面的透明弹幕投影层（弹幕随 3D 银幕透视移动，绝不飘到墙壁或浏览器空白处）
    const dmCanvas = document.createElement('canvas');
    dmCanvas.width = 1280;
    dmCanvas.height = 720;
    const dmCtx = dmCanvas.getContext('2d');
    const dmTexture = new THREE.CanvasTexture(dmCanvas);
    dmTexture.colorSpace = THREE.SRGBColorSpace;
    dmTexture.minFilter = THREE.LinearFilter;
    dmTexture.magFilter = THREE.LinearFilter;
    const dmMat = new THREE.MeshBasicMaterial({
      map: dmTexture,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    });
    const dmMesh = new THREE.Mesh(new THREE.PlaneGeometry(9.6, 5.4), dmMat);
    dmMesh.position.set(0, 3.05, -8.77);
    scene.add(dmMesh);

    const activeDanmaku: ScreenDanmakuItem[] = [];
    const dmRowNextAt = new Array<number>(8).fill(0);
    let dmCanvasDirty = true;

    // 左右天鹅绒电动幕布
    const velvetMat = new THREE.MeshStandardMaterial({
      color: '#6b0f1a',
      roughness: 0.88,
      metalness: 0.05,
    });
    const leftCurtain = new THREE.Mesh(new THREE.BoxGeometry(4.9, 5.55, 0.12), velvetMat);
    const rightCurtain = new THREE.Mesh(new THREE.BoxGeometry(4.9, 5.55, 0.12), velvetMat);
    leftCurtain.position.set(-5.15, 3.05, -8.72);
    rightCurtain.position.set(5.15, 3.05, -8.72);
    scene.add(leftCurtain, rightCurtain);

    // ==================== 3. Ambilight 银幕实时漫反射动态灯光 ====================
    const ambientLight = new THREE.AmbientLight('#27273a', 0.85);
    const leftBounce = new THREE.PointLight('#38bdf8', 3.2, 16, 1.4);
    leftBounce.position.set(-5.6, 3.2, -5.5);
    const rightBounce = new THREE.PointLight('#818cf8', 3.2, 16, 1.4);
    rightBounce.position.set(5.6, 3.2, -5.5);
    const centerBounce = new THREE.PointLight('#e2e8f0', 2.4, 15, 1.5);
    centerBounce.position.set(0, 4.4, -4.5);
    scene.add(ambientLight, leftBounce, rightBounce, centerBounce);

    // ==================== 4. 21 张阶梯 VIP 电影院软包座椅 (可点击换座) ====================
    const seatMeshes: THREE.Object3D[] = [];
    const seatLeatherMat = new THREE.MeshStandardMaterial({ color: '#3f1622', roughness: 0.72 });
    const armrestMat = new THREE.MeshStandardMaterial({ color: '#18181f', roughness: 0.5 });

    for (let sid = 1; sid <= 21; sid++) {
      const [sx, sy, sz] = getSeatPosition3D(sid);
      const seatGroup = new THREE.Group();
      seatGroup.position.set(sx, sy, sz);
      seatGroup.userData = { seatId: sid };

      const cushion = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.18, 0.76), seatLeatherMat);
      cushion.position.set(0, -0.1, 0);
      cushion.userData = { seatId: sid };

      const backrest = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.86, 0.18), seatLeatherMat);
      backrest.position.set(0, 0.34, 0.31);
      backrest.rotation.x = -0.1;
      backrest.userData = { seatId: sid };

      const armL = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.32, 0.72), armrestMat);
      armL.position.set(-0.46, 0.08, 0.02);
      const armR = armL.clone();
      armR.position.x = 0.46;

      seatGroup.add(cushion, backrest, armL, armR);
      scene.add(seatGroup);
      seatMeshes.push(cushion, backrest);
    }

    // ==================== 5. 动态好友 3D 卡通角色池 ====================
    const avatarsRoot = new THREE.Group();
    scene.add(avatarsRoot);

    interface AvatarRig {
      group: THREE.Group;
      head: THREE.Mesh;
      torsoMat: THREE.MeshStandardMaterial;
      stickMat: THREE.MeshBasicMaterial;
      leftStick: THREE.Mesh;
      rightStick: THREE.Mesh;
      speakHalo: THREE.Mesh;
      capMesh: THREE.Mesh;
      glassesMesh: THREE.Mesh;
    }
    const avatarRigs = new Map<string, AvatarRig>();

    function getOrCreateRig(member: TheaterMember): AvatarRig {
      let rig = avatarRigs.get(member.userId);
      if (!rig) {
        const group = new THREE.Group();

        const torsoMat = new THREE.MeshStandardMaterial({
          color: member.avatar.jacketColor,
          roughness: 0.65,
        });
        const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.27, 0.56, 14), torsoMat);
        torso.position.set(0, 0.22, 0.05);

        const headMat = new THREE.MeshStandardMaterial({ color: '#f3d2b3', roughness: 0.6 });
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.21, 16, 16), headMat);
        head.position.set(0, 0.68, 0.05);

        // 棒球帽与墨镜可选配件
        const capMesh = new THREE.Mesh(
          new THREE.CylinderGeometry(0.22, 0.22, 0.12, 14),
          new THREE.MeshStandardMaterial({ color: '#111827' })
        );
        capMesh.position.set(0, 0.82, 0.04);

        const glassesMesh = new THREE.Mesh(
          new THREE.BoxGeometry(0.32, 0.08, 0.06),
          new THREE.MeshBasicMaterial({ color: '#09090b' })
        );
        glassesMesh.position.set(0, 0.7, -0.15);

        // 双手发光应援棒
        const stickMat = new THREE.MeshBasicMaterial({ color: member.avatar.glowstickColor });
        const stickGeo = new THREE.CylinderGeometry(0.025, 0.025, 0.36, 8);
        const leftStick = new THREE.Mesh(stickGeo, stickMat);
        leftStick.position.set(-0.34, 0.45, -0.12);
        const rightStick = new THREE.Mesh(stickGeo, stickMat);
        rightStick.position.set(0.34, 0.45, -0.12);

        // 说话翡翠绿底座光环
        const haloGeo = new THREE.RingGeometry(0.42, 0.5, 24);
        const haloMat = new THREE.MeshBasicMaterial({
          color: '#10b981',
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.85,
        });
        const speakHalo = new THREE.Mesh(haloGeo, haloMat);
        speakHalo.rotation.x = -Math.PI / 2;
        speakHalo.position.set(0, -0.17, 0.02);
        speakHalo.visible = false;

        group.add(torso, head, capMesh, glassesMesh, leftStick, rightStick, speakHalo);
        avatarsRoot.add(group);

        rig = {
          group,
          head,
          torsoMat,
          stickMat,
          leftStick,
          rightStick,
          speakHalo,
          capMesh,
          glassesMesh,
        };
        avatarRigs.set(member.userId, rig);
      }

      rig.torsoMat.color.set(member.avatar.jacketColor);
      rig.stickMat.color.set(member.avatar.glowstickColor);
      rig.capMesh.visible = member.avatar.accessory === 'cap' || member.avatar.accessory === 'headband';
      rig.glassesMesh.visible = member.avatar.accessory === 'glasses';
      return rig;
    }

    // ==================== 6. 3D 烟花、纯享投掷物抛物线与座位头顶发光气泡 ====================
    const activeBursts: ParticleBurst[] = [];
    const activeBillboards: FloatingReactionBillboard[] = [];
    const activeProjectiles: ThrownProjectile[] = [];
    const emojiTexCache = new Map<string, THREE.CanvasTexture>();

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
      const tex = getEmojiTexture(cfg.emoji);
      const now = Date.now();

      for (let i = 0; i < cfg.count; i++) {
        const material = new THREE.SpriteMaterial({
          map: tex,
          transparent: true,
          depthWrite: false,
        });
        const sprite = new THREE.Sprite(material);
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
        sprite.position.copy(start);
        sprite.scale.set(cfg.scale, cfg.scale, 1);
        scene.add(sprite);

        activeProjectiles.push({
          sprite,
          material,
          start,
          end,
          arcHeight: 1.4 + Math.random() * 1.4,
          bornAt: now + i * 55,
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
      lookOffsetRef.current.dragging = true;
      lookOffsetRef.current.lastX = e.clientX;
      lookOffsetRef.current.lastY = e.clientY;
      pointerDownPos = { x: e.clientX, y: e.clientY };
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!lookOffsetRef.current.dragging || stateRef.current.cameraMode !== 'seat') return;
      const dx = e.clientX - lookOffsetRef.current.lastX;
      const dy = e.clientY - lookOffsetRef.current.lastY;
      lookOffsetRef.current.lastX = e.clientX;
      lookOffsetRef.current.lastY = e.clientY;
      lookOffsetRef.current.yaw = Math.max(-1.3, Math.min(1.3, lookOffsetRef.current.yaw - dx * 0.0045));
      lookOffsetRef.current.pitch = Math.max(-0.55, Math.min(0.6, lookOffsetRef.current.pitch - dy * 0.004));
    };

    const onPointerUp = (e: PointerEvent) => {
      lookOffsetRef.current.dragging = false;
      const moved = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
      if (moved > 6) return;

      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(seatMeshes, false);
      if (hits.length > 0) {
        const sid = hits[0].object.userData?.seatId;
        if (typeof sid === 'number') {
          stateRef.current.onPickSeat(sid);
        }
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);

    const onResize = () => {
      if (!container) return;
      camera.aspect = container.clientWidth / Math.max(1, container.clientHeight);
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
    let lastVideoTime = -1;
    let streamFrameDirty = true;
    let lastStreamUploadAt = 0;
    let rvfcId = 0;
    const cancelBoundRvfc = () => {
      if (boundVideo && rvfcId && typeof (boundVideo as HTMLVideoElement & { cancelVideoFrameCallback?: (id: number) => void }).cancelVideoFrameCallback === 'function') {
        try {
          (boundVideo as HTMLVideoElement & { cancelVideoFrameCallback: (id: number) => void }).cancelVideoFrameCallback(rvfcId);
        } catch {}
      }
      rvfcId = 0;
    };
    const bindRvfc = (el: HTMLVideoElement) => {
      cancelBoundRvfc();
      const v = el as HTMLVideoElement & {
        requestVideoFrameCallback?: (cb: () => void) => number;
      };
      if (typeof v.requestVideoFrameCallback !== 'function') return;
      const onFrame = () => {
        if (boundVideo !== el) return;
        streamFrameDirty = true;
        rvfcId = v.requestVideoFrameCallback!(onFrame);
      };
      rvfcId = v.requestVideoFrameCallback(onFrame);
    };
    const sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = 8;
    sampleCanvas.height = 4;
    const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
    let lastSampleAt = 0;

    const targetCamPos = new THREE.Vector3();
    const targetLookAt = new THREE.Vector3();
    const currentLookAt = new THREE.Vector3(0, 3.0, -8.8);
    let lastFrameTime = performance.now();
    let animId = 0;

    const animate = (nowPerf: number) => {
      animId = requestAnimationFrame(animate);
      const backgroundShare = !window.syncstageDesktop?.onWindowMinimized && stateRef.current.sharingLocally && (document.hidden || !document.hasFocus());
      if (backgroundShare && nowPerf - lastFrameTime < 100) return;
      const dt = Math.min(0.05, (nowPerf - lastFrameTime) / 1000);
      lastFrameTime = nowPerf;
      const nowMs = Date.now();
      const cur = stateRef.current;

      // 动态热切换当前活跃的 <video>（直链流、NAS 影片或 LiveKit 投屏流），零 WebGL 重建
      const surface = cur.decodedScreenRef?.current;
      const canvas = surface?.canvas;
      const activeVideoEl = canvas ? null : cur.activeVideoRef.current;
      if (canvas && (boundCanvas !== canvas || canvas.width !== canvasWidth || canvas.height !== canvasHeight)) {
        cancelBoundRvfc();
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
        cancelBoundRvfc();
        videoTexture?.dispose();
        videoTexture = new THREE.VideoTexture(activeVideoEl);
        videoTexture.colorSpace = THREE.SRGBColorSpace;
        videoTexture.minFilter = THREE.LinearFilter;
        videoTexture.magFilter = THREE.LinearFilter;
        videoTexture.generateMipmaps = false;
        videoTexture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
        screenMat.map = videoTexture;
        screenMat.needsUpdate = true;
        boundCanvas = null;
        boundVideo = activeVideoEl;
        lastVideoTime = -1;
        streamFrameDirty = true;
        bindRvfc(activeVideoEl);
      }

      const hasActiveSignal = Boolean(canvas) || Boolean(
        activeVideoEl &&
          (activeVideoEl.srcObject || activeVideoEl.currentSrc || activeVideoEl.getAttribute('src')) &&
          activeVideoEl.readyState >= 2 &&
          activeVideoEl.videoWidth > 0
      );

      // 高帧率低开销纹理上传：借助 requestVideoFrameCallback 仅在真实新视频帧到达时上传 GPU，
      // 同时保留 120ms 兜底防停帧，避免高刷显示器无意义重复上传 1080p/2K 纹理抢占编码 GPU
      if (videoTexture && activeVideoEl && hasActiveSignal) {
        if (screenMat.color.getHex() !== 0xffffff) {
          screenMat.color.setHex(0xffffff);
        }
        if (activeVideoEl.srcObject) {
          if (activeVideoEl.paused) {
            activeVideoEl.play().catch(() => {});
          }
          if (streamFrameDirty || nowPerf - lastStreamUploadAt > 120) {
            streamFrameDirty = false;
            lastStreamUploadAt = nowPerf;
            videoTexture.needsUpdate = true;
          }
        } else if (activeVideoEl.currentTime !== lastVideoTime || streamFrameDirty) {
          lastVideoTime = activeVideoEl.currentTime;
          streamFrameDirty = false;
          videoTexture.needsUpdate = true;
        }
      } else if (canvas) {
        screenMat.color.setHex(0xffffff);
      } else if (screenMat.color.getHex() !== 0x07070c) {
        screenMat.color.setHex(0x07070c);
      }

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

      // 每 120ms 低开销采样巨幕左右边缘色彩，平滑驱动影院墙壁漫反射光
      if (!backgroundShare && media && hasActiveSignal && nowMs - lastSampleAt > 120 && sampleCtx) {
        lastSampleAt = nowMs;
        try {
          sampleCtx.drawImage(media, 0, 0, 8, 4);
          const px = sampleCtx.getImageData(0, 0, 8, 4).data;
          leftBounce.color.lerp(new THREE.Color(px[0] / 255, px[1] / 255, px[2] / 255), 0.25);
          const rIdx = 7 * 4;
          rightBounce.color.lerp(
            new THREE.Color(px[rIdx] / 255, px[rIdx + 1] / 255, px[rIdx + 2] / 255),
            0.25
          );
          const cIdx = 3 * 4;
          centerBounce.color.lerp(
            new THREE.Color(px[cIdx] / 255, px[cIdx + 1] / 255, px[cIdx + 2] / 255),
            0.2
          );
        } catch {
          // 若纯浏览器直连无 CORS 头导致画布受限，保持柔和影院氛围光，绝不抛错
        }
      }

      // 消费新弹幕并绘制到 3D 电影荧幕表面
      dmMesh.visible = cur.danmakuEnabled;
      if (dmCtx) {
        while (pendingDanmakuRef.current.length > 0) {
          const msg = pendingDanmakuRef.current.shift()!;
          if (!cur.danmakuEnabled) continue;
          const display = msg.text;
          dmCtx.font = 'bold 34px "Microsoft YaHei", "PingFang SC", sans-serif';
          const tw = Math.ceil(dmCtx.measureText(display).width);
          let bestRow = 0;
          let earliest = dmRowNextAt[0];
          for (let r = 0; r < dmRowNextAt.length; r++) {
            if (dmRowNextAt[r] <= nowMs) {
              bestRow = r;
              break;
            }
            if (dmRowNextAt[r] < earliest) {
              earliest = dmRowNextAt[r];
              bestRow = r;
            }
          }
          const speed = 155 + Math.min(95, display.length * 2.5);
          dmRowNextAt[bestRow] = nowMs + Math.max(1400, ((tw + 140) / speed) * 1000);
          activeDanmaku.push({
            text: display,
            color: msg.color || '#ffffff',
            row: bestRow,
            x: dmCanvas.width + 24,
            speed,
            width: tw,
          });
        }

        if (activeDanmaku.length > 0 || dmCanvasDirty) {
          dmCtx.clearRect(0, 0, dmCanvas.width, dmCanvas.height);
          if (cur.danmakuEnabled && activeDanmaku.length > 0) {
            dmCtx.save();
            dmCtx.globalAlpha = Math.max(0.2, Math.min(1, cur.danmakuOpacity));
            dmCtx.font = 'bold 34px "Microsoft YaHei", "PingFang SC", sans-serif';
            dmCtx.textBaseline = 'top';
            dmCtx.lineJoin = 'round';
            dmCtx.lineWidth = 6;
            dmCtx.strokeStyle = 'rgba(0, 0, 0, 0.88)';
            for (let i = activeDanmaku.length - 1; i >= 0; i--) {
              const item = activeDanmaku[i];
              item.x -= item.speed * dt;
              if (item.x + item.width < -40) {
                activeDanmaku.splice(i, 1);
                continue;
              }
              const y = 26 + item.row * 54;
              dmCtx.strokeText(item.text, item.x, y);
              dmCtx.fillStyle = item.color;
              dmCtx.fillText(item.text, item.x, y);
            }
            dmCtx.restore();
            dmCanvasDirty = true;
          } else {
            dmCanvasDirty = false;
          }
          dmTexture.needsUpdate = true;
        }
      }

      // 电动红丝绒幕布平滑开合
      const leftTargetX = cur.curtainOpen ? -7.35 : -2.45;
      const rightTargetX = cur.curtainOpen ? 7.35 : 2.45;
      leftCurtain.position.x += (leftTargetX - leftCurtain.position.x) * 0.06;
      rightCurtain.position.x += (rightTargetX - rightCurtain.position.x) * 0.06;

      // 同步所有在座好友的 3D 角色与动作
      const activeIds = new Set(cur.members.map((m) => m.userId));
      for (const [uid, rig] of avatarRigs.entries()) {
        if (!activeIds.has(uid)) {
          avatarsRoot.remove(rig.group);
          avatarRigs.delete(uid);
        }
      }

      for (const m of cur.members) {
        if (!m.seatId) continue;
        const rig = getOrCreateRig(m);
        const [sx, sy, sz] = getSeatPosition3D(m.seatId);
        // 第一人称座位视角时隐藏自己的头部躯干防穿模遮挡视线
        rig.group.visible = !(cur.cameraMode === 'seat' && m.userId === cur.myUserId);

        const react = reactionMapRef.current.get(m.userId);
        const isReacting = Boolean(react && react.until > nowMs);
        const rType = isReacting ? react!.type : null;
        const jumpY =
          rType === 'cheer' || rType === 'fireworks'
            ? Math.abs(Math.sin(nowPerf * 0.016)) * 0.38
            : rType === 'clap'
            ? Math.abs(Math.sin(nowPerf * 0.012)) * 0.16
            : 0;

        rig.group.position.set(sx, sy + jumpY, sz);
        rig.group.rotation.x = rType === 'oooh' ? -0.25 : 0;
        rig.group.rotation.y = rType === 'nooo' ? Math.sin(nowPerf * 0.03) * 0.35 : 0;

        const speaking = cur.activeSpeakers.includes(m.userId);
        rig.speakHalo.visible = speaking;
        rig.head.rotation.x = speaking ? Math.sin(nowPerf * 0.018) * 0.12 : 0;

        if (rType === 'cheer' || rType === 'fireworks') {
          const wave = Math.sin(nowPerf * 0.025) * 0.95;
          rig.leftStick.rotation.z = 0.5 + wave;
          rig.rightStick.rotation.z = -0.5 - wave;
          rig.leftStick.position.set(-0.34, 0.78, -0.12);
          rig.rightStick.position.set(0.34, 0.78, -0.12);
        } else if (rType === 'clap') {
          const clapX = 0.12 + Math.abs(Math.sin(nowPerf * 0.028)) * 0.22;
          rig.leftStick.rotation.z = -0.35;
          rig.rightStick.rotation.z = 0.35;
          rig.leftStick.position.set(-clapX, 0.56, -0.22);
          rig.rightStick.position.set(clapX, 0.56, -0.22);
        } else if (rType === 'oooh') {
          rig.leftStick.rotation.z = 1.1;
          rig.rightStick.rotation.z = -1.1;
          rig.leftStick.position.set(-0.38, 0.72, -0.05);
          rig.rightStick.position.set(0.38, 0.72, -0.05);
        } else if (rType === 'nooo') {
          rig.leftStick.rotation.z = 2.4;
          rig.rightStick.rotation.z = -2.4;
          rig.leftStick.position.set(-0.36, 0.32, -0.15);
          rig.rightStick.position.set(0.36, 0.32, -0.15);
        } else {
          rig.leftStick.rotation.z = 0.15;
          rig.rightStick.rotation.z = -0.15;
          rig.leftStick.position.set(-0.34, 0.42, -0.12);
          rig.rightStick.position.set(0.34, 0.42, -0.12);
        }
      }

      // 消费新触发的 1~5 快捷键与 6 款纯享投掷道具（3D 抛物线飞向银幕 + 撞屏飞溅）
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
          p.sprite.visible = false;
          continue;
        }
        p.sprite.visible = true;
        const t = Math.min(1, age / p.flightMs);
        p.sprite.position.lerpVectors(p.start, p.end, t);
        p.sprite.position.y += 4 * p.arcHeight * t * (1 - t);
        p.material.rotation += p.spinSpeed * dt;
        if (t >= 1) {
          spawnBurst(p.end.clone(), p.splatColor, 18, false);
          scene.remove(p.sprite);
          p.material.dispose();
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

      // 相机三模式丝滑插值过渡
      const me = cur.members.find((m) => m.userId === cur.myUserId);
      const mySeatPos = me?.seatId ? getSeatPosition3D(me.seatId) : [0, 0.58, 0.35];

      if (cur.cameraMode === 'focus') {
        targetCamPos.set(0, 3.05, -3.25);
        targetLookAt.set(0, 3.05, -8.8);
      } else if (cur.cameraMode === 'overview') {
        targetCamPos.set(6.4, 4.9, 5.2);
        targetLookAt.set(0, 2.0, -4.5);
      } else {
        targetCamPos.set(mySeatPos[0], mySeatPos[1] + 0.86, mySeatPos[2] + 0.08);
        const baseDir = new THREE.Vector3(
          0 - mySeatPos[0],
          3.05 - (mySeatPos[1] + 0.86),
          -8.8 - mySeatPos[2]
        ).normalize();
        const euler = new THREE.Euler(lookOffsetRef.current.pitch, lookOffsetRef.current.yaw, 0, 'YXZ');
        baseDir.applyEuler(euler);
        targetLookAt.copy(targetCamPos).add(baseDir.multiplyScalar(8));
      }

      camera.position.lerp(targetCamPos, 0.1);
      currentLookAt.lerp(targetLookAt, 0.12);
      camera.lookAt(currentLookAt);

      renderer.render(scene, camera);
    };

    setRenderPausedRef.current = (paused) => {
      cancelAnimationFrame(animId);
      if (paused) {
        pendingReactionsRef.current.length = 0;
        pendingDanmakuRef.current.length = 0;
      } else {
        lastFrameTime = performance.now();
        animId = requestAnimationFrame(animate);
      }
    };

    return () => {
      setRenderPausedRef.current = null;
      cancelAnimationFrame(animId);
      cancelBoundRvfc();
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('resize', onResize);
      for (const p of activeProjectiles) {
        p.material.dispose();
      }
      for (const tex of emojiTexCache.values()) {
        tex.dispose();
      }
      emojiTexCache.clear();
      for (const bb of activeBillboards) {
        bb.texture.dispose();
        bb.material.dispose();
      }
      dmTexture.dispose();
      dmMat.dispose();
      videoTexture?.dispose();
      renderer.dispose();
      container.removeChild(renderer.domElement);
    };
  }, []);

  useEffect(() => {
    setRenderPausedRef.current?.(renderPaused);
  }, [renderPaused]);

  return (
    <div ref={containerRef} className="relative w-full h-full overflow-hidden cursor-grab active:cursor-grabbing">
      {/* 全屏模式下右上角精简悬浮控制条 */}
      {isFullscreen && (
        <div className="absolute top-3 right-3 z-30 flex items-center gap-1.5 rounded-xl bg-zinc-950/75 border border-zinc-700/80 px-2.5 py-1.5 text-xs text-zinc-200 backdrop-blur opacity-80 hover:opacity-100 transition">
          <button
            type="button"
            onClick={() => onChangeCameraMode(cameraMode === 'focus' ? 'seat' : 'focus')}
            className="rounded-lg bg-zinc-800 hover:bg-zinc-700 px-2.5 py-1 text-[11px]"
          >
            {cameraMode === 'focus' ? '切回座位视角 (F)' : '满屏贴屏观影 (F)'}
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

      {/* 底部快捷 1~5 影院氛围反应提示浮条 */}
      <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 rounded-full bg-zinc-950/80 border border-zinc-800/90 px-4 py-1.5 text-[11px] text-zinc-300 backdrop-blur">
        <span>快捷键 (带音效):</span>
        <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-amber-300">1 欢呼</span>
        <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-cyan-300">2 卧槽</span>
        <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-emerald-300">3 666鼓掌</span>
        <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-rose-300">4 飞番茄啪啪</span>
        <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-purple-300">5 绝杀烟花</span>
        <span className="hidden md:inline text-zinc-500">| F 贴屏 · Shift+F 全屏 · 拖动转头</span>
      </div>
    </div>
  );
};
