import type { ScreenLight } from './screenLight';
import * as THREE from 'three';
import type { FanAvatar, TheaterReactionType } from '../types';
import { findFavoriteTeam, type FavoriteTeam } from './favoriteTeams';

type ColorMaterial = THREE.MeshStandardMaterial | THREE.MeshBasicMaterial;

interface Arm {
  side: -1 | 1;
  shoulder: THREE.Group;
  elbow: THREE.Group;
  wrist: THREE.Group;
}

export interface AvatarReaction {
  type: TheaterReactionType;
  startedAt: number;
}

interface AvatarRig {
  group: THREE.Group;
  torso: THREE.Group;
  head: THREE.Group;
  arms: [Arm, Arm];
  mouth: THREE.Mesh;
  halo: THREE.Mesh;
  jacket: THREE.MeshStandardMaterial;
  wand: THREE.MeshBasicMaterial;
  hair: THREE.Mesh;
  cap: THREE.Group;
  headband: THREE.Mesh;
  glasses: THREE.Group;
  appearance?: FanAvatar;
  nameTag?: { nickname: string; sprite: THREE.Sprite };
  setDetail: (distanceSquared: number, economy: boolean) => void;
  setTeamKit: (team?: FavoriteTeam) => void;
  dispose: () => void;
}

export function createAvatarModels(lightField?: ScreenLight) {
  const rounded = new THREE.SphereGeometry(1, 10, 7);
  const tube = new THREE.CylinderGeometry(1, 1, 1, 8);
  const torsoGeometry = new THREE.CylinderGeometry(0.23, 0.19, 0.43, 10);
  // Reuse the same buffers across the room, including after an LOD switch.
  const face = new THREE.SphereGeometry(1, 20, 14);
  const limb = new THREE.SphereGeometry(1, 14, 10);
  const cylinder = new THREE.CylinderGeometry(1, 1, 1, 16);
  const torsoFine = new THREE.CylinderGeometry(0.23, 0.19, 0.43, 16);
  const ring = new THREE.RingGeometry(0.42, 0.5, 24);
  const skin = new THREE.MeshStandardMaterial({ color: '#f3cba5', roughness: 0.84 });
  const dark = new THREE.MeshBasicMaterial({ color: '#171520' });
  const hairMaterial = new THREE.MeshStandardMaterial({ color: '#322327', roughness: 0.88 });
  const pants = new THREE.MeshStandardMaterial({ color: '#293044', roughness: 0.9 });
  const haloMaterial = new THREE.MeshBasicMaterial({ color: '#10b981', side: THREE.DoubleSide, transparent: true, opacity: 0.85 });
  const badgeGeometry = new THREE.PlaneGeometry(1, 1);
  const blankBadge = new THREE.MeshBasicMaterial({ visible: false });
  const capBrim = new THREE.MeshStandardMaterial({ color: '#15151c', roughness: .85 });
  for (const material of [skin, hairMaterial, pants, capBrim]) lightField?.bind(material, 'person');
  const teamBadges = new Map<string, THREE.MeshBasicMaterial>();
  let disposed = false;

  function badgeFor(team: FavoriteTeam) {
    const cached = teamBadges.get(team.id);
    if (cached) return cached;
    const badge = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false, visible: false });
    teamBadges.set(team.id, badge);
    new THREE.TextureLoader().load(team.logoUrl, (logo) => {
      if (disposed) {
        logo.dispose();
        return;
      }
      logo.colorSpace = THREE.SRGBColorSpace;
      // Logos contain real translucency. Keep their alpha blending.
      logo.anisotropy = 4;
      badge.map = logo;
      badge.visible = true;
      badge.needsUpdate = true;
    });
    return badge;
  }

  function create(): AvatarRig {
    const jacket = new THREE.MeshStandardMaterial({ roughness: 0.76 });
    const wand = new THREE.MeshBasicMaterial();
    const capFabric = new THREE.MeshStandardMaterial({ color: '#171520' });
    const cuffFabric = new THREE.MeshStandardMaterial({ roughness: 0.72 });
    for (const material of [jacket, capFabric, cuffFabric]) lightField?.bind(material, 'person');
    const cuffs: THREE.Mesh[] = [];
    const group = new THREE.Group();
    const details: [THREE.Mesh, THREE.BufferGeometry, THREE.BufferGeometry][] = [];
    let fine = false;
    const part = (parent: THREE.Group, geometry: THREE.BufferGeometry, material: ColorMaterial,
      x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(x, y, z);
      mesh.scale.set(sx, sy, sz);
      const span = Math.max(sx, sy, sz);
      if (geometry === torsoGeometry) details.push([mesh, geometry, torsoFine]);
      if (geometry === tube) details.push([mesh, geometry, cylinder]);
      if (geometry === rounded && span >= 0.06)
        details.push([mesh, geometry, sx >= 0.15 && parent !== group ? face : limb]);
      parent.add(mesh);
      return mesh;
    };
    const joint = (parent: THREE.Group, x: number, y: number, z: number) => {
      const pivot = new THREE.Group();
      pivot.position.set(x, y, z);
      pivot.rotation.order = 'YXZ';
      parent.add(pivot);
      return pivot;
    };

    const torso = joint(group, 0, 0.11, 0.035);
    part(torso, torsoGeometry, jacket, 0, 0.19, 0, 1, 1, 0.78);
    const chestLogo = part(torso, badgeGeometry, blankBadge, -0.104, 0.285, -0.164, 0.112, 0.112, 1);
    chestLogo.rotation.y = Math.PI + 0.42;
    for (const x of [-0.13, 0.13]) {
      part(group, rounded, pants, x, 0.07, -0.15, 0.108, 0.105, 0.24);
      part(group, rounded, pants, x, -0.09, -0.35, 0.095, 0.21, 0.095);
      part(group, rounded, dark, x, -0.26, -0.41, 0.102, 0.069, 0.15);
    }

    const head = joint(torso, 0, 0.395, -0.025);
    part(head, tube, skin, 0, 0.025, 0, 0.083, 0.10, 0.085);
    part(head, rounded, skin, 0, 0.17, 0, 0.184, 0.203, 0.17);
    part(head, rounded, skin, 0, 0.15, -0.163, 0.034, 0.033, 0.047);
    const mouth = part(head, rounded, dark, 0, 0.096, -0.157, 0.038, 0.009, 0.009);
    const glasses = joint(head, 0, 0.194, -0.16);
    for (const x of [-1, 1]) {
      part(head, rounded, skin, x * 0.184, 0.165, 0.012, 0.036, 0.054, 0.033);
      part(head, rounded, dark, x * 0.069, 0.194, -0.16, 0.014, 0.021, 0.011);
      part(glasses, rounded, dark, x * 0.069, 0, 0, 0.057, 0.034, 0.018);
    }
    part(glasses, rounded, dark, 0, 0.004, 0.005, 0.023, 0.011, 0.012);
    const hair = part(head, rounded, hairMaterial, 0, 0.253, 0.009, 0.179, 0.128, 0.156);
    const cap = joint(head, 0, 0.29, 0);
    part(cap, rounded, capFabric, 0, 0.019, 0.012, 0.193, 0.091, 0.176);
    part(cap, rounded, capBrim, 0, -0.014, -0.137, 0.158, 0.020, 0.143);
    const capLogo = part(cap, badgeGeometry, blankBadge, 0, 0.043, -0.171, 0.096, 0.096, 1);
    capLogo.rotation.y = Math.PI;
    const headband = part(head, tube, wand, 0, 0.261, 0.005, 0.176, 0.026, 0.164);

    function addArm(side: -1 | 1): Arm {
      const shoulder = joint(torso, side * 0.207, 0.346, 0);
      part(shoulder, rounded, jacket, 0, -0.105, 0, 0.076, 0.17, 0.076);
      const elbow = joint(shoulder, 0, -0.23, 0);
      part(elbow, rounded, jacket, 0, -0.071, 0, 0.060, 0.127, 0.058);
      const cuff = part(elbow, tube, cuffFabric, 0, -0.144, 0, 0.054, 0.035, 0.052);
      cuff.visible = false;
      cuffs.push(cuff);
      const wrist = joint(elbow, 0, -0.18, 0);
      part(wrist, rounded, skin, 0, -0.021, -0.004, 0.062, 0.070, 0.052);
      part(wrist, tube, wand, 0, 0.069, -0.044, 0.020, 0.34, 0.020).rotation.z = -side * 0.24;
      return { side, shoulder, elbow, wrist };
    }

    const halo = part(group, ring, haloMaterial, 0, -0.17, 0.02);
    halo.rotation.x = -Math.PI / 2;
    halo.visible = false;
    const rig: AvatarRig = { group, torso, head, arms: [addArm(-1), addArm(1)], mouth, halo, jacket, wand, hair, cap, headband, glasses,
      setDetail(distanceSquared, economy) {
        const next = !economy && distanceSquared < (fine ? 121 : 100);
        if (fine === next) return;
        fine = next;
        for (const [mesh, base, detailed] of details) mesh.geometry = fine ? detailed : base;
      },
      setTeamKit(team) {
        const material = team ? badgeFor(team) : blankBadge;
        chestLogo.material = material;
        capLogo.material = material;
        capFabric.color.set(team?.jacketColor ?? '#171520');
        cuffFabric.color.set(team?.accentColor ?? '#171520');
        for (const cuff of cuffs) cuff.visible = Boolean(team);
      },
      dispose() {
        removeAvatarName(rig);
        jacket.dispose();
        wand.dispose();
        capFabric.dispose();
        cuffFabric.dispose();
      },
    };
    return rig;
  }

  return {
    create,
    dispose() {
      disposed = true;
      for (const material of teamBadges.values()) {
        material.map?.dispose();
        material.dispose();
      }
      teamBadges.clear();
      for (const resource of [face, limb, cylinder, torsoFine, rounded, tube, torsoGeometry, ring, skin, dark, hairMaterial, pants, haloMaterial, badgeGeometry, blankBadge, capBrim]) {
        resource.dispose();
      }
    },
  };
}

export function updateAvatarAppearance(rig: AvatarRig, appearance: FanAvatar) {
  if (rig.appearance === appearance) return;
  rig.appearance = appearance;
  rig.jacket.color.set(appearance.jacketColor);
  rig.wand.color.set(appearance.glowstickColor);
  rig.setTeamKit(findFavoriteTeam(appearance.teamId));
  rig.cap.visible = appearance.accessory === 'cap';
  rig.glasses.visible = appearance.accessory === 'glasses';
  rig.headband.visible = appearance.accessory === 'headband';
  rig.hair.visible = !rig.cap.visible;
  const style = Number.isInteger(appearance.hairStyle) ? appearance.hairStyle % 4 : 0;
  rig.hair.scale.y = 0.126 + style * 0.012;
}

function removeAvatarName(rig: AvatarRig) {
  const sprite = rig.nameTag?.sprite;
  if (!sprite) return;
  sprite.removeFromParent();
  sprite.material.map?.dispose();
  sprite.material.dispose();
  rig.nameTag = undefined;
}

export function updateAvatarName(rig: AvatarRig, nickname: string, show: boolean) {
  const tag = rig.nameTag;
  if (!show || !nickname) {
    if (tag) tag.sprite.visible = false;
    return;
  }
  if (tag?.nickname === nickname) {
    tag.sprite.visible = true;
    return;
  }

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const font = '600 34px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.font = font;
  canvas.width = Math.min(416, Math.max(68, Math.ceil(ctx.measureText(nickname).width + 32)));
  canvas.height = 64;
  ctx.beginPath();
  ctx.roundRect(1, 1, canvas.width - 2, 62, 12);
  ctx.fillStyle = 'rgba(9, 9, 15, .88)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, .24)';
  ctx.stroke();
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f5f5f5';
  ctx.fillText(nickname, canvas.width / 2, 32, canvas.width - 28);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthWrite: false, toneMapped: false }));
  sprite.position.set(0, 1.105, -0.03);
  sprite.scale.set(0.18 * canvas.width / canvas.height, 0.18, 1);
  removeAvatarName(rig);
  rig.group.add(sprite);
  rig.nameTag = { nickname, sprite };
}

const { lerp, smoothstep } = THREE.MathUtils;

export function animateAvatar(rig: AvatarRig, dt: number, now: number, yaw: number, pitch: number,
  screenPitch: number, speaking: boolean, reaction?: AvatarReaction) {
  const age = reaction ? Math.max(0, (now - reaction.startedAt) / 1000) : 0;
  const type = reaction?.type;
  const cheering = type === 'cheer' || type === 'fireworks';
  const throwing = type === 'nooo' || Boolean(type?.startsWith('throw_'));
  const weight = smoothstep(age, 0, 0.24) * (1 - smoothstep(age, throwing ? 0.42 : 1.65, throwing ? 0.95 : 2.55));
  const phase = age * (cheering ? 10.5 : 14);
  const breath = Math.sin(now * 0.0022);
  const blend = 1 - Math.exp(-dt * 13);
  const recoil = (type === 'oooh' ? 0.17 : cheering ? -0.06 : 0) * weight;

  rig.torso.rotation.x = lerp(rig.torso.rotation.x, pitch * 0.19 + breath * 0.012 + recoil, blend);
  rig.torso.rotation.y = lerp(rig.torso.rotation.y, yaw * 0.21 + (cheering ? Math.sin(phase) * 0.05 * weight : 0), blend);
  rig.head.rotation.x = lerp(rig.head.rotation.x, screenPitch + pitch * 0.81 - recoil * 0.4, blend);
  rig.head.rotation.y = lerp(rig.head.rotation.y, yaw * 0.79, blend);
  rig.head.rotation.z = lerp(rig.head.rotation.z, -yaw * 0.075, blend);
  rig.torso.position.y = 0.11 + (breath * 0.008) + (cheering ? (1 + Math.sin(phase)) * 0.025 * weight : 0);
  rig.halo.visible = speaking;
  rig.mouth.scale.y = lerp(rig.mouth.scale.y,
    speaking ? 0.012 + Math.abs(Math.sin(now * 0.019)) * 0.021 : 0.009 + (type === 'oooh' ? weight * 0.023 : 0), blend);

  for (const { side, shoulder, elbow, wrist } of rig.arms) {
    let lift = 0.57 + breath * 0.025;
    let spread = 0.16;
    let inward = 0;
    let bend = 0.95;
    if (cheering) {
      const wave = Math.sin(phase + side * 0.5);
      lift = lerp(lift, 2.57 + 0.13 * wave, weight);
      spread = lerp(spread, 0.32 + 0.15 * wave, weight);
      bend = lerp(bend, 0.24 + 0.11 * wave, weight);
    } else if (type === 'clap') {
      const clap = (1 + Math.cos(phase)) * 0.5;
      lift = lerp(lift, 1.18, weight);
      inward = 0.26 * weight;
      bend = lerp(bend, 0.68, weight);
      spread = lerp(spread, 0.10 - 0.42 * clap, weight);
    } else if (type === 'oooh') {
      lift = lerp(lift, 1.56, weight);
      spread = lerp(spread, 0.38, weight);
      bend = lerp(bend, 1.03, weight);
    } else if (throwing && side === 1) {
      const release = smoothstep(age, 0.10, 0.31);
      lift = lerp(lift, lerp(-0.42, 1.94, release), weight);
      spread = lerp(spread, lerp(0.64, 0.11, release), weight);
      bend = lerp(bend, lerp(1.34, 0.14, release), weight);
    }
    shoulder.rotation.x = lerp(shoulder.rotation.x, lift, blend);
    shoulder.rotation.y = lerp(shoulder.rotation.y, side * inward, blend);
    shoulder.rotation.z = lerp(shoulder.rotation.z, side * spread, blend);
    elbow.rotation.x = lerp(elbow.rotation.x, bend, blend);
    wrist.rotation.x = lerp(wrist.rotation.x, -0.79 * (lift + bend), blend);
    wrist.rotation.z = lerp(wrist.rotation.z, -side * (0.16 + (cheering ? weight * 0.24 : 0)), blend);
  }
}
