import type { ScreenLight } from './screenLight';
import * as THREE from 'three';
import type { FanAvatar, TheaterReactionType } from '../types';
import { findFavoriteTeam, type FavoriteTeam } from './favoriteTeams';
import { chestPrint, jerseyMap, kitFor, numberPrint } from './jerseyCuts';
import { avatarShapes, portrait } from './avatarShapes';

type ColorMaterial = THREE.MeshStandardMaterial | THREE.MeshBasicMaterial;

interface Arm {
  side: -1 | 1;
  shoulder: THREE.Group;
  elbow: THREE.Group;
  wrist: THREE.Group;
  baton: THREE.Group;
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
  eyes: THREE.Mesh;
  brows: THREE.Mesh;
  smile: THREE.Mesh;
  mouth: THREE.Mesh;
  halo: THREE.Mesh;
  seed: number;
  speech: number;
  blink: number;
  eyeOffset: number;
  configure: (avatar: FanAvatar) => void;
  appearance?: FanAvatar;
  seat?: number;
  printName?:string;
  nameTag?: { nickname: string; sprite: THREE.Sprite };
  setDetail: (distanceSquared: number, economy: boolean) => void;
  dispose: () => void;
}

export function createAvatarModels(lightField?: ScreenLight, onReady?:()=>void) {
  const coarse = avatarShapes(false);
  let fine: ReturnType<typeof avatarShapes> | undefined;
  const ring = new THREE.RingGeometry(.42, .5, 28);
  const fabric = new THREE.MeshStandardMaterial({vertexColors:true,roughness:.8});
  lightField?.bind(fabric,'person');
  const haloMaterial = new THREE.MeshBasicMaterial({ color: '#10b981', side: THREE.DoubleSide, transparent: true, opacity: 0.85 });
  const maps = new Map<string,THREE.CanvasTexture>();
  function panels(team:FavoriteTeam){
    if (!maps.has(team.id)) maps.set(team.id,jerseyMap(team));
    return maps.get(team.id)!;
  }
  const grip = new THREE.MeshStandardMaterial({vertexColors:true,roughness:.38,metalness:.36});
  lightField?.bind(grip,'person');
  const blankBadge = new THREE.MeshStandardMaterial({ visible: false });
  const teamBadges = new Map<string, THREE.MeshStandardMaterial>();
  const chestBadges=new Map<string,THREE.MeshStandardMaterial>();
  let disposed = false;

  function badgeFor(team: FavoriteTeam) {
    const cached = teamBadges.get(team.id);
    if (cached) return cached;
    const badge = new THREE.MeshStandardMaterial({transparent:true,depthWrite:false,visible:false,
      roughness:.63,metalness:.035});
    lightField?.bind(badge,'person');
    teamBadges.set(team.id, badge);
    const print=new THREE.MeshStandardMaterial({transparent:true,depthWrite:false,visible:false,roughness:.72});
    lightField?.bind(print,'person');
    chestBadges.set(team.id,print);
    new THREE.TextureLoader().load(team.logoUrl, (logo) => {
      if (disposed) {
        logo.dispose();
        return;
      }
      logo.colorSpace = THREE.SRGBColorSpace;
      // Logos contain real translucency. Keep their alpha blending.
      logo.anisotropy = 4;
      if(team.id==='furia')badge.color.set(kitFor(team)[6]);
      print.map=chestPrint(team,logo.image);
      print.visible=true;print.needsUpdate=true;
      badge.map = logo;
      badge.visible = true;
      badge.needsUpdate = true;
      onReady?.();
    });
    return badge;
  }

  function create(identity=''): AvatarRig {
    // All eight explicit styles are valid, including zero. Use the same
    // fallback as the lobby only for peers without a numeric style.
    let hash=0;
    for(const char of identity)hash=(Math.imul(hash,31)+char.codePointAt(0)!)>>>0;
    const seed=(Math.imul(hash,0x9e3779b1)>>>0)/4294967296;
    let look=portrait({},hash), detailed=false;
    const group=new THREE.Group();
    const jacket=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.81});
    const piping=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.72});
    const twill=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.69});
    lightField?.bind(twill,'person');
    // A pearly tube with a bright core and a muted coloured rim. The core
    // follows the viewer as the wrist rolls, with no bloom or extra pass.
    const wand=new THREE.MeshBasicMaterial({vertexColors:true});
    wand.onBeforeCompile=shader=>{
      shader.vertexShader='varying float tubeFacing;\n'+shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\n tubeFacing = abs(normalize(normalMatrix * normal).z);');
      shader.fragmentShader='varying float tubeFacing;\n'+shader.fragmentShader.replace('#include <color_fragment>',
        `#include <color_fragment>
        float k = clamp(tubeFacing,0.,1.);
        diffuseColor.rgb = mix(diffuseColor.rgb * (.38+.55*k),vec3(.95),.42*pow(k,6.));`);
    };
    wand.customProgramCacheKey=()=> 'arena-stick';
    const headband = new THREE.MeshStandardMaterial({vertexColors:true,roughness:.8});
    lightField?.bind(headband,'person');
    lightField?.bind(jacket,'person');
    lightField?.bind(piping,'person');
    const pieces: [THREE.Mesh,string][]=[];
    function refresh(){
      const palette=detailed?(fine??=avatarShapes(true)):coarse;
      for(const [mesh,id] of pieces)mesh.geometry=palette.get(id,look);
    }
    function joint(parent:THREE.Group,x:number,y:number,z:number){
      const g=new THREE.Group();
      g.position.set(x,y,z);
      g.rotation.order='YXZ';
      parent.add(g);
      return g;
    }
    function part(parent:THREE.Group,id:string,material:ColorMaterial=fabric){
      const mesh=new THREE.Mesh(coarse.get(id,look),material);
      mesh.name=id;
      parent.add(mesh);
      pieces.push([mesh,id]);
      return mesh;
    }
    function badge(parent:THREE.Group,kind:string){
      // The patch geometry already conforms to the actual cloth surface.
      return part(parent,kind,blankBadge);
    }
    part(group,'legs');
    const torso=joint(group,0,.11,-.153);
    part(torso,'jersey',jacket);
    part(torso,'trim',piping);
    part(torso,'neck');
    const chestLogo=badge(torso,'chestLogo');
    const pivot=joint(torso,0,.566,-.008);
    const head=joint(pivot,0,-.16,0);
    part(head,'face');
    const hair=part(head,'hair');
    const fringe=part(head,'fringe');
    const bun=part(head,'bun');
    bun.visible=false;
    const eyes=part(head,'eyes');
    eyes.position.y=.159;
    const brows=part(head,'brows');
    const smile=part(head,'smile');
    const mouth=part(head,'mouth');
    smile.position.set(0,.078,-.166);
    smile.rotation.x=-.43;
    mouth.position.set(0,.077,-.166);
    mouth.rotation.x=-.4;
    mouth.visible=false;
    const glasses=part(head,'glasses');
    const cap=joint(head,0,0,0);
    part(cap,'cap',twill);
    part(cap,'bill',twill);
    part(cap,'strap',piping);
    const backLogo=badge(torso,'backLogo');
    let number:THREE.MeshStandardMaterial|undefined;
    let printed='';
    function back(team?:FavoriteTeam){
      if(!team){
        number?.map?.dispose();number?.dispose();number=undefined;
        printed='';return blankBadge;
      }
      const key=team.id+'|'+rig.seat+'|'+rig.printName;
      if(printed!==key){
        if(!number){
          number=new THREE.MeshStandardMaterial({transparent:true,depthWrite:false,roughness:.74});
          lightField?.bind(number,'person');
        }
        number.map?.dispose();
        number.map=numberPrint(team,rig.seat||6,rig.printName||'');
        printed=key;
      }
      return number!;
    }
    const capLogo=badge(cap,'capLogo');
    const band=part(head,'headband',headband);
    const beanie=part(head,'beanie',twill);
    function addArm(side:-1|1):Arm{
      const shoulder=joint(torso,side*.211,.332,0);
      part(shoulder,'sleeve',jacket);
      part(shoulder,'band',piping);
      const elbow=joint(shoulder,0,-.219,0);
      part(elbow,'arm');
      const wrist=joint(elbow,0,-.18,0);
      part(wrist,'hand').scale.x=side;
      const baton=joint(wrist,0,0,-.045);
      part(baton,'stick',wand);
      part(baton,'grip',grip);
      return {side,shoulder,elbow,wrist,baton};
    }
    const halo=new THREE.Mesh(ring,haloMaterial);
    halo.rotation.x=-Math.PI/2;
    halo.position.y=-.17;
    halo.visible=false;
    group.add(halo);
    const rig:AvatarRig={
      group,torso,head:pivot,arms:[addArm(-1),addArm(1)],eyes,brows,mouth,smile,halo,
      seed,speech:0,blink:0,eyeOffset:0,
      setDetail(distanceSquared,economy){
        const next=!economy&&distanceSquared<(detailed?121:100);
        if(next!==detailed){detailed=next;refresh()}
      },
      configure(avatar){
        const team=findFavoriteTeam(avatar.teamId);
        const map=team?panels(team):null;
        if (!!jacket.map!==!!map) jacket.needsUpdate=true;
        jacket.map=map;
        jacket.color.set(team?'#ffffff':avatar.jacketColor);
        twill.color.set(team?kitFor(team)[3]:avatar.jacketColor);
        headband.color.set(avatar.glowstickColor);
        piping.color.set(team?kitFor(team)[2]:'#f4eee2');
        wand.color.set(avatar.glowstickColor);
        capLogo.material=team?badgeFor(team):blankBadge;
        chestLogo.material=team?chestBadges.get(team.id)!:blankBadge;
        backLogo.material=back(team);
        const next=portrait(avatar,hash);
        cap.visible=!!team||next.headwear==='cap';
        band.visible=!cap.visible&&next.headwear==='band';
        beanie.visible=!cap.visible&&next.headwear==='beanie';
        glasses.visible=next.eyewear!=='none';
        bun.visible=next.style===5&&!beanie.visible&&!cap.visible;
        fringe.visible=!cap.visible&&!band.visible&&!beanie.visible;
        hair.scale.y=cap.visible||beanie.visible?.88:1;
        rig.eyeOffset=next.height*.006;
        glasses.position.y=rig.eyeOffset*.7;
        eyes.position.y=.159+rig.eyeOffset;
        look=next;
        refresh();
      },
      dispose(){
        removeAvatarName(rig);
        back();
        for(const m of [jacket,piping,twill,headband,wand])m.dispose();
      }
    };
    return rig;
  }

  return {
    create,
    dispose() {
      disposed = true;
      for (const material of [...teamBadges.values(),...chestBadges.values()]) {
        material.map?.dispose();
        material.dispose();
      }
      teamBadges.clear();chestBadges.clear();
      for (const map of maps.values()) map.dispose();
      maps.clear();
      coarse.dispose();
      fine?.dispose();
      for(const r of [fabric,haloMaterial,ring,grip,blankBadge])r.dispose();
    }
  };
}

export function updateAvatarAppearance(rig: AvatarRig, appearance: FanAvatar,seat=6,printName='') {
  if(rig.appearance===appearance&&rig.seat===seat&&rig.printName===printName)return;
  rig.seat=seat;rig.printName=printName;
  rig.appearance=appearance;
  rig.configure(appearance);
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
  // World-space labels are part of the environment cache. Keep the same
  // luminance when the moving camera switches to direct rendering.
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthWrite: false }));
  sprite.position.set(0, 1.105, -0.03);
  sprite.scale.set(0.18 * canvas.width / canvas.height, 0.18, 1);
  removeAvatarName(rig);
  rig.group.add(sprite);
  rig.nameTag = { nickname, sprite };
}

const { lerp, smoothstep } = THREE.MathUtils;

export function animateAvatar(rig: AvatarRig, dt: number, now: number, yaw: number, pitch: number,
  screenPitch: number, speaking: boolean, reaction?: AvatarReaction) {
  const seed=rig.seed, t=now*.001, offset=seed*Math.PI*2;
  const age=reaction ? Math.max(0,(now-reaction.startedAt)*.001) : 0;
  const type = reaction?.type;
  const cheering = type === 'cheer' || type === 'fireworks';
  const throwing = type === 'nooo' || Boolean(type?.startsWith('throw_'));
  const elapsed=throwing?age:age-.085*seed;
  const weight=smoothstep(elapsed,0,throwing?.19:.32)*(1-smoothstep(elapsed,throwing?.42:1.61,throwing?.95:2.55));
  const phase=elapsed*(cheering?8.6:14)*(1+seed*.135)+seed*1.7;
  const breath=Math.sin(t*(1.7+seed*.55)+offset);
  const blend=1-Math.exp(-dt*13), follow=1-Math.exp(-dt*7.6);
  const surprise=type==='oooh'?weight:0;
  const joy=cheering?weight:0;
  const recoil=.13*surprise-.07*joy;
  const pulse=joy*Math.sin(phase);
  const torso=rig.torso,head=rig.head;
  const focus=seed*.032+.005;
  torso.rotation.x=lerp(torso.rotation.x,pitch*.19+breath*.01+recoil-focus,follow);
  torso.rotation.y=lerp(torso.rotation.y,yaw*.21+pulse*.04,follow);
  head.rotation.x=lerp(head.rotation.x,Math.min(.74,screenPitch+pitch*.81-recoil*.5+focus),blend);
  head.rotation.y=lerp(head.rotation.y,yaw*.79,blend);
  head.rotation.z=lerp(head.rotation.z,-yaw*.07+.03*pulse+.008*Math.sin(t*1.13+offset),follow);
  torso.position.y=.11+breath*.005+.016*joy+.012*pulse;
  // Move the neck forward as the head tilts back towards the headrest.
  torso.position.z=-.153-.52*Math.max(0,Math.sin(torso.rotation.x));
  head.position.z=-.008-.049*Math.max(0,Math.sin(head.rotation.x))-.024*Math.abs(head.rotation.y);
  rig.halo.visible=speaking;
  const beat=Math.abs(Math.sin(now*.016+offset)*.72+Math.sin(now*.027)*.28);
  rig.speech=lerp(rig.speech,speaking?.25+beat*.75:0,1-Math.exp(-dt*24));
  const open=Math.max(surprise,joy*.77,rig.speech);
  rig.mouth.visible=open>.025;
  const width=1+joy*.29-surprise*.35;
  rig.smile.scale.set(width*(1-.84*smoothstep(open,.03,.33)),1-open*.74,1);
  rig.smile.position.y=.078+.004*open;
  rig.smile.position.z=-.166+.012*open;
  rig.mouth.scale.set(width,open+.06,1);
  rig.brows.position.y=rig.eyeOffset*.75+surprise*.012+joy*.005+rig.speech*.004;
  const cycle=(t+seed*4)%(3.2+seed*2.1);
  rig.blink=smoothstep(cycle,0,.067)*(1-smoothstep(cycle,.067,.18));
  rig.eyes.scale.y=(1-.94*rig.blink)*(1+surprise*.15-joy*.23);
  const gaze=THREE.MathUtils.clamp(yaw-head.rotation.y-torso.rotation.y,-.4,.4);
  rig.eyes.position.x=lerp(rig.eyes.position.x,-.026*gaze,1-Math.exp(-dt*35));
  rig.eyes.position.y=lerp(rig.eyes.position.y,.159+rig.eyeOffset+.016*THREE.MathUtils.clamp(pitch+screenPitch-head.rotation.x-torso.rotation.x,-.4,.4),blend);

  for (const { side, shoulder, elbow, wrist,baton } of rig.arms) {
    let lift = 0.55 + breath * 0.021;
    let spread = .15 + .025*side*breath;
    let inward = .29;
    let bend = .96+side*.05*Math.sin(t*1.9+offset);
    if (cheering) {
      inward=lerp(inward,0,weight);
      const wave = Math.sin(phase + side * (.41+seed*.23));
      lift = lerp(lift, 2.65 + 0.15 * wave, weight);
      spread = lerp(spread, 0.29 + 0.115 * wave, weight);
      bend = lerp(bend, 0.24 + 0.11 * wave, weight);
    } else if (type === 'clap') {
      const clap = (1 + Math.cos(phase)) * 0.5;
      lift = lerp(lift, 1.18, weight);
      inward = lerp(inward,.54,weight);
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
    // Point down towards the knees at rest. Keep hands free during a clap.
    const raised=cheering?weight:0;
    const stow=type==='clap'||(throwing&&side===1);
    const length=stow?1-smoothstep(weight,0,.4):1;
    baton.scale.setScalar(length);
    baton.visible=length>.001;
    wrist.rotation.x = lerp(wrist.rotation.x, -lift-bend-1.34*(1-raised),1-Math.exp(-dt*10));
    wrist.rotation.z = lerp(wrist.rotation.z, -side * (.065 + (cheering ? weight * .15 : 0)), blend);
  }
}
