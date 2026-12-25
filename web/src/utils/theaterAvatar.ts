import {browLift,headScale} from './avatarTones';
import {facePaint,decodeArt,drawLayer,type Stroke} from './facePaint';
import type { ScreenLight } from './screenLight';
import * as THREE from 'three';
import type { FanAvatar, TheaterReactionType } from '../types';
import { findFavoriteTeam, type FavoriteTeam } from './favoriteTeams';
import { chestPrint, hasWrappedFabric, jerseyMap, kitFor, numberPrint } from './jerseyCuts';
import { avatarShapes, hairPoint, hairTops, jaw, skinDepth, portrait, type DetailMeshes } from './avatarShapes';

type ColorMaterial = THREE.MeshStandardMaterial | THREE.MeshBasicMaterial;

// UVs use the same 44-unit portrait as the editor. The shell narrows at
// the crown, wraps the temples and only extends below the jaw at the sides.
export function paintSurface(layer:number,style:number,height:number){
  const eye=layer===1;
  const geo=new THREE.PlaneGeometry(1,1,eye?32:48,eye?14:42);
  const {position,uv}=geo.attributes;
  const top=hairTops[style];
  const smooth=THREE.MathUtils.smoothstep;
  for(let i=0;i<position.count;i++){
    const s=2*uv.getX(i)-1,t=uv.getY(i);
    let x:number,y:number,z:number;
    if(eye){
      // Match the eye mesh and keep a small separation in front of the iris.
      x=s*.151;y=THREE.MathUtils.lerp(.08,.235,t);
      z=-.196+x*x*1.97;
    }else{
      // Follow the actual hair cross-section through the temples. Long tips
      // taper beside the jaw, leaving the neck and mouth unobstructed.
      const a=s*1.49,side=smooth(Math.abs(a),.72,1.16);
      const bottom=.055-.146*side;
      const h=THREE.MathUtils.lerp(bottom,top-.0004,t);
      const r=Math.sqrt(1-Math.max(0,(h-.18)/(top-.18))**2);
      const lift=.006+(layer===4?.0025:0);
      const p=hairPoint(style,a,h,lift*r);
      x=p[0];y=h+lift*smooth(h,.31,top);
      z=p[2];
      // The scalp under a curl has ripples. Give painted side locks a
      // continuous outer envelope and clear the small curls at the ears.
      if(style===3){
        // Smooth the rippled silhouette for monotone painting coordinates.
        x=(.239+lift)*r*Math.sin(a);
        z=-(.211+lift)*r*Math.cos(a);
        for(let j=0;j<3;j++){
          const d=1-((Math.abs(x)-.189-j*.013)/.044)**2-((h-.222+j*.057)/.047)**2;
          if(d>0)z=Math.min(z,-.06+j*.025-.055*Math.sqrt(d)-lift);
        }
      }
      // Keep the center panel in front of the eye ink but behind the
      // glasses. Fall back to the actual scalp above the brow line.
      const center=(1-smooth(Math.abs(x),.07,.17))*(1-smooth(h,.212,.293));
      z=THREE.MathUtils.lerp(z,-.2005+x*x*1.65-(layer===4?.002:0),center);
    }
    position.setXYZ(i,x,eye?y-.159-height*.006:y,z);
    uv.setXY(i,.5-x/.612,.5+(y-.159)/.572);
  }
  // Portrait +X points to camera-left, hence the reversed triangle winding.
  const indices=geo.index!;
  for(let i=0;i<indices.count;i+=3){
    const a=indices.getX(i);
    indices.setX(i,indices.getX(i+1));indices.setX(i+1,a);
  }
  geo.computeVertexNormals();
  return geo;
}

// Surface shapes depend only on layer, haircut or eye height. The texture
// and material always stay private to the wearer, even for identical hair.
type Shells=Map<number,{geometry:THREE.PlaneGeometry;users:number}>;
function layeredPaint(head:THREE.Group,eyes:THREE.Mesh,shells:Shells){
  function acquire(key:number,layer:number,style:number,height:number){
    let shared=shells.get(key);
    if(!shared){
      shared={geometry:paintSurface(layer,style,height),users:0};
      shells.set(key,shared);
    }
    shared.users++;
    return shared.geometry;
  }
  function release(key:number){
    const shared=shells.get(key)!;
    if(--shared.users===0){
      shells.delete(key);
      shared.geometry.dispose();
    }
  }
  type Surface=THREE.Mesh<THREE.PlaneGeometry,THREE.MeshBasicMaterial>;
  const screens=new Map<number,Surface>();
  let signature='';
  function clear(){
    for(const mesh of screens.values()){
      mesh.removeFromParent();
      release(mesh.userData.shape);
      mesh.material.map?.dispose();
      mesh.material.dispose();
    }
    screens.clear();
  }
  function update(strokes:Stroke[],keys:string[],look:ReturnType<typeof portrait>,hat:boolean){
    const key=[keys[1],keys[2],keys[4],look.style,look.height,hat].join('|');
    if(signature===key)return;
    signature=key;
    if(!strokes.length||typeof document==='undefined'){clear();return}
    for(const layer of [1,2,4]){
      let mesh=screens.get(layer);
      if(!strokes.some(s=>s.layer===layer)||hat&&layer>=2){
        if(mesh){
          mesh.removeFromParent();release(mesh.userData.shape);mesh.material.map?.dispose();mesh.material.dispose();
          screens.delete(layer);
        }
        continue;
      }
      const shape=layer*16+(layer===1?look.height+2:look.style);
      if(!mesh){
        const canvas=document.createElement('canvas');
        canvas.width=canvas.height=layer===2?512:256;
        const map=new THREE.CanvasTexture(canvas);
        map.colorSpace=THREE.SRGBColorSpace;
        const material=new THREE.MeshBasicMaterial({map,transparent:true,alphaTest:.025,
          side:THREE.FrontSide,depthWrite:false,toneMapped:false});
        mesh=new THREE.Mesh(acquire(shape,layer,look.style,look.height),material);
        mesh.name='art-'+layer;
        mesh.renderOrder=1+layer;
        (layer===1?eyes:head).add(mesh);
        screens.set(layer,mesh);
      }else if(mesh.userData.shape!==shape){
        release(mesh.userData.shape);
        mesh.geometry=acquire(shape,layer,look.style,look.height);
      }
      mesh.userData.shape=shape;
      // Shape changes can reuse the original UV artwork.
      if(mesh.userData.art===keys[layer])continue;
      mesh.userData.art=keys[layer];
      const texture=mesh.material.map!,canvas=texture.image as HTMLCanvasElement;
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      if(!ctx)continue;
      ctx.setTransform(canvas.width/256,0,0,canvas.height/256,0,0);
      ctx.clearRect(0,0,256,256);
      drawLayer(ctx,strokes,layer);
      if(layer===2)drawLayer(ctx,strokes,3);
      texture.needsUpdate=true;
    }
  }
  return {update,clear};
}

interface Arm {
  side: -1 | 1;
  shoulder: THREE.Group;
  elbow: THREE.Group;
  wrist: THREE.Group;
  baton: THREE.Group;
  prop: THREE.Group;
}

export interface AvatarReaction {
  type: TheaterReactionType;
  startedAt: number;
}

interface AvatarRig {
  group: THREE.Group;
  torso: THREE.Group;
  head: THREE.Group;
  legs: THREE.Mesh;
  posture: {neck:TurnRate;body:TurnRate;recline:number;crossing:number;spine:number;tilt:number};
  arms: [Arm, Arm];
  eyes: THREE.Mesh;
  lids: THREE.Mesh;
  brows: THREE.Mesh;
  smile: THREE.Mesh;
  mouth: THREE.Mesh;
  halo: THREE.Mesh;
  seed: number;
  skipped: number;
  speech: number;
  blink: number;
  eyeOffset: number;
  mouthOffset: number;
  headAllowance: number;
  mouthWidth: number;
  browOffset: number;
  configure: (avatar: FanAvatar,distanceSquared?:number,economy?:boolean) => void;
  appearance?: FanAvatar;
  seat?: number;
  printName?:string;
  nameTag?: { nickname: string; sprite: THREE.Sprite };
  setDetail: (distanceSquared: number, economy: boolean) => void;
  dispose: () => void;
}

export function createAvatarModels(lightField?: ScreenLight, onReady?:()=>void) {
  const shells:Shells=new Map();
  const coarse = avatarShapes(false);
  let fine: ReturnType<typeof avatarShapes> | undefined;
  const ring = new THREE.RingGeometry(.42, .5, 28);
  const fabric = new THREE.MeshStandardMaterial({vertexColors:true,roughness:.8});
  // Keep the two-tone key in the same pass. Room materials retain their
  // ambient light and receive the screen field after the shadow boundary.
  function ink(material:THREE.MeshStandardMaterial,finish:'plain'|'shirt'|'eye'='plain'){
    lightField?.bind(material,'person');
    const previous=material.onBeforeCompile,key=material.customProgramCacheKey();
    material.customProgramCacheKey=()=>key+'-cel-'+finish;
    material.onBeforeCompile=(shader,renderer)=>{
      // Apply the same contact shadow to the shirt and the curved print.
      // Sleeves use their own local frame, so they keep the regular finish.
      const shirt=finish==='shirt';
      if(finish==='eye'){
        // Clip the projected ink before the far eyelid leaves the cheek
        // silhouette. Eyelids scale vertically during a blink, so use XZ.
        shader.vertexShader='varying float vCheek;\n'+shader.vertexShader.replace('#include <project_vertex>',`
          #include <project_vertex>
          vec3 cheek=normalize(normalMatrix*vec3(position.x*5.4,0.,-1.));
          vCheek=dot(cheek,isOrthographic?vec3(0.,0.,1.):normalize(-mvPosition.xyz));
        `);
        shader.fragmentShader='varying float vCheek;\n'+shader.fragmentShader.replace('#include <clipping_planes_fragment>',
          '#include <clipping_planes_fragment>\n if(vCheek<.33)discard;');
      }
      if(shirt){
        shader.vertexShader='varying vec3 vCloth;\n'+shader.vertexShader.replace('#include <begin_vertex>',
          '#include <begin_vertex>\n vCloth = position;');
        shader.fragmentShader='varying vec3 vCloth;\n'+shader.fragmentShader;
      }
      shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
        float lit = smoothstep(-.18,-.035,dot(normal,normalize(vec3(-.32,.8,.67))));
        outgoingLight = ${lightField?'outgoingLight':'diffuseColor.rgb'} *
          mix(vec3(.68,.62,.64),vec3(1.),lit);
        ${shirt?`
          float collar = length(vec2((vCloth.x-.013)*.82,vCloth.y-.442));
          float underChin = (1.-smoothstep(.105,.172,collar))*smoothstep(.01,.12,-vCloth.z);
          float lap = (1.-smoothstep(.0,.098,vCloth.y))*smoothstep(.02,.12,-vCloth.z);
          outgoingLight *= 1.-.28*underChin-.26*lap;
        `:''}
        #include <opaque_fragment>
      `);
      previous.call(material,shader,renderer);
    };
  }
  ink(fabric);
  function skinInk(texture:THREE.Texture|null){
    // Project in face space on the skin itself. No decal surface, seams,
    // extra draw call or per-frame uploads when the head turns or LOD changes.
    const mat=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.8});
    ink(mat);
    const before=mat.onBeforeCompile,key=mat.customProgramCacheKey();
    mat.customProgramCacheKey=()=>key+'-face-paint';
    mat.onBeforeCompile=(shader,renderer)=>{
      shader.uniforms.uFacePaint={value:texture};
      shader.vertexShader='varying vec3 vFace;\n'+shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\n vFace=position;');
      shader.fragmentShader='varying vec3 vFace; uniform sampler2D uFacePaint;\n'+shader.fragmentShader
        .replace('#include <color_fragment>',`
          #include <color_fragment>
          vec2 paintUV=vec2(.5-vFace.x/.334,.5+(vFace.y-.159)/.312);
          vec4 pigment=texture2D(uFacePaint,paintUV);
          if(vFace.z<-.04 && distance(paintUV,vec2(.5))<.5)
            diffuseColor.rgb=mix(diffuseColor.rgb,pigment.rgb,pigment.a);
        `);
      before.call(mat,shader,renderer);
    };
    return mat;
  }
  let primer:THREE.MeshStandardMaterial|undefined;
  const eyeInk=new THREE.MeshStandardMaterial({vertexColors:true,roughness:1});
  ink(eyeInk,'eye');
  const haloMaterial = new THREE.MeshBasicMaterial({ color: '#10b981', side: THREE.DoubleSide, transparent: true, opacity: 0.85 });
  const maps = new Map<string,THREE.CanvasTexture>();
  function panels(team:FavoriteTeam){
    const key=team.id;
    if (!maps.has(key)) maps.set(key,jerseyMap(team));
    return maps.get(key)!;
  }
  const grip = new THREE.MeshStandardMaterial({vertexColors:true,roughness:.38,metalness:.36});
  lightField?.bind(grip,'person');
  const blankBadge = new THREE.MeshStandardMaterial({ visible: false });
  const teamBadges = new Map<string, THREE.MeshStandardMaterial>();
  const chestBadges=new Map<string,THREE.MeshStandardMaterial>();
  let disposed = false;
  // Share a single decoded Steam image per model cache. Never fetch in a frame.
  let csIcon:Promise<HTMLImageElement|undefined>|undefined;

  function badgeFor(team: FavoriteTeam) {
    const cached = teamBadges.get(team.id);
    if (cached) return cached;
    const badge = new THREE.MeshStandardMaterial({transparent:true,depthWrite:false,visible:false,
      roughness:.63,metalness:.035});
    ink(badge);
    teamBadges.set(team.id, badge);
    const print=new THREE.MeshStandardMaterial({transparent:true,depthWrite:false,visible:false,roughness:.72});
    ink(print,'shirt');
    chestBadges.set(team.id,print);
    const icon=team.game==='cs2'
      ?(csIcon??=new THREE.ImageLoader().loadAsync('./team-logos/cs2-steam.png').catch(()=>undefined))
      :undefined;
    new THREE.TextureLoader().load(team.logoUrl, async logo => {
      const mark=await icon;
      if (disposed) {
        logo.dispose();
        return;
      }
      logo.colorSpace = THREE.SRGBColorSpace;
      // Logos contain real translucency. Keep their alpha blending.
      logo.anisotropy = 4;
      if(team.id==='furia')badge.color.set(kitFor(team)[6]);
      print.map=chestPrint(team,logo.image,mark);
      print.visible=true;print.needsUpdate=true;
      badge.map = logo;
      badge.visible = true;
      badge.needsUpdate = true;
      onReady?.();
    });
    return badge;
  }

  function create(identity=''): AvatarRig {
    // All nine explicit styles are valid, including zero. Use the same
    // fallback as the lobby only for peers without a numeric style.
    let hash=0;
    for(const char of identity)hash=(Math.imul(hash,31)+char.codePointAt(0)!)>>>0;
    const seed=(Math.imul(hash,0x9e3779b1)>>>0)/4294967296;
    let look=portrait({},hash), detailed=false;
    const group=new THREE.Group();
    const jacket=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.81});
    const piping=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.72});
    const twill=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.69});
    ink(twill);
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
    ink(headband);
    const sleeves=jacket.clone();
    ink(sleeves);
    ink(jacket,'shirt');
    ink(piping);
    const local:DetailMeshes=new Map();
    const pieces: [THREE.Mesh,string][]=[];
    let directionalSleeves=false,wrapJersey=false,letteredSleeve=false;
    function refresh(){
      const palette=detailed?(fine??=avatarShapes(true)):coarse;
      for(const [mesh,id] of pieces){
        let shape=id;
        if(wrapJersey&&id==='jersey')shape='wrapJersey';
        if(wrapJersey&&id==='sleeve')shape=letteredSleeve&&mesh.parent!.position.x>0?'plainSleeve':'wrapSleeve';
        else if(directionalSleeves&&id==='sleeve')shape=mesh.parent!.position.x<0?'sleeveLeft':'sleeveRight';
        mesh.geometry=palette.get(shape,look,local);
      }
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
    const legs=part(group,'legs');
    const torso=joint(group,0,.11,-.153);
    part(torso,'jersey',jacket);
    part(torso,'trim',piping);
    part(torso,'neck');
    const chestLogo=badge(torso,'chestLogo');
    const pivot=joint(torso,0,.581,-.027);
    const head=joint(pivot,0,-.16,0);
    pivot.scale.set(1.09,1.09,1.02);
    const skin=part(head,'face');
    let drawing:string|undefined;
    let painted:THREE.MeshStandardMaterial|undefined;
    let texture:THREE.CanvasTexture|undefined;
    let source:string|undefined;
    let strokes:Stroke[]=[];
    let keys=['','','','',''];
    function readPaint(art?:string){
      if(source===art)return;
      source=art;
      strokes=decodeArt(art);
      keys=['','','','',''];
      // Layers 2 and 3 share one canvas. Keep exact stroke data as keys so
      // changing an accessory never invalidates makeup or front hair.
      if(art&&strokes.length)for(const command of art.slice(2).split('.')){
        const layer=Number(command[0]);
        keys[layer===3?2:layer]+=command+'.';
      }
    }
    function setPaint(value?:string,art?:string,paint:Stroke[]=[]){
      const signature=(value||'')+'|'+(art||'');
      if(signature===drawing)return;
      drawing=signature;
      const strokes=facePaint(value),makeup=paint.filter(s=>s.layer===0);
      if((!strokes.length&&!makeup.length)||typeof document==='undefined'){
        skin.material=fabric;
        painted?.dispose();texture?.dispose();
        painted=undefined;
        texture=undefined;
        return;
      }
      if(!texture){
        const canvas=document.createElement('canvas');
        canvas.width=canvas.height=256;
        texture=new THREE.CanvasTexture(canvas);
        texture.colorSpace=THREE.SRGBColorSpace;
        skin.material=painted=skinInk(texture);
      }
      const ctx=texture.image.getContext('2d',{willReadFrequently:true});
      if(!ctx)return;
      ctx.clearRect(0,0,256,256);
      if(makeup.length){
        // Map the full head to the original 24-unit skin decal, leaving the
        // AV8 coordinate system, clipping boundary and shader unchanged.
        ctx.save();
        ctx.translate(128,128);ctx.scale(44/24,44/24);ctx.translate(-128,-128);
        drawLayer(ctx,makeup,0);
        ctx.restore();
      }
      ctx.lineCap=ctx.lineJoin='round';
      for(const stroke of strokes){
        ctx.strokeStyle=stroke.color;
        ctx.lineWidth=stroke.width;
        ctx.stroke(new Path2D(stroke.d));
      }
      texture.needsUpdate=true;
    }
    const beard=part(head,'beard');
    beard.visible=false;
    const hair=part(head,'hair');
    const fringe=part(head,'fringe');
    const bun=part(head,'bun');
    bun.visible=false;
    const eyes=part(head,'eyes',eyeInk);
    const art=layeredPaint(head,eyes,shells);
    eyes.position.y=.159;
    const lids=part(head,'lids',eyeInk);
    lids.visible=false;
    const brows=part(head,'brows',eyeInk);
    const smile=part(head,'smile');
    const mouth=part(head,'mouth');
    smile.rotation.x=-.43;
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
          ink(number,'shirt');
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
      const shoulder=joint(torso,side*.195,.322,0);
      part(shoulder,'sleeve',sleeves);
      part(shoulder,'upperArm');
      part(shoulder,'band',piping);
      const elbow=joint(shoulder,0,-.219,0);
      part(elbow,'arm');
      const wrist=joint(elbow,0,-.18,0);
      part(wrist,'hand').scale.x=side;
      // Rest the handle behind the outer curl of the palm. The local Y
      // axis stays outside its centre even while the wrist is rolled.
      const baton=joint(wrist,side*.045,-.009,.046);
      const prop=joint(wrist,side*.094,-.008,0);
      baton.visible=false;
      part(baton,'stick',wand);
      part(baton,'grip',grip);
      return {side,shoulder,elbow,wrist,baton,prop};
    }
    const halo=new THREE.Mesh(ring,haloMaterial);
    halo.rotation.x=-Math.PI/2;
    halo.position.y=-.17;
    halo.visible=false;
    group.add(halo);
    const rig:AvatarRig={
      posture:{neck:{velocity:0},body:{velocity:0},recline:0,crossing:0,spine:0,tilt:0},
      group,legs,torso,head:pivot,arms:[addArm(-1),addArm(1)],eyes,lids,brows,mouth,smile,halo,
      seed,skipped:0,speech:0,blink:0,headAllowance:0,eyeOffset:0,mouthOffset:0,mouthWidth:1,browOffset:0,
      setDetail(distanceSquared,economy){
        const next=!economy&&distanceSquared<(detailed?121:100);
        if(next!==detailed){detailed=next;refresh()}
      },
      configure(avatar,distanceSquared,economy){
        if(distanceSquared!==undefined)detailed=!economy&&distanceSquared<(detailed?121:100);
        readPaint(avatar.art);
        setPaint(avatar.doodle,keys[0],strokes);
        const team=findFavoriteTeam(avatar.teamId);
        const kit=team&&kitFor(team);
        wrapJersey=!!team&&hasWrappedFabric(team);
        letteredSleeve=team?.id==='lynn-vision';
        directionalSleeves=!!kit&&!wrapJersey&&team?.id!=='lol-g2';
        const map=team?panels(team):null;
        for(const cloth of [jacket,sleeves]){
          if(!!cloth.map!==!!map)cloth.needsUpdate=true;
          cloth.map=map;
          cloth.color.set(team?'#ffffff':avatar.jacketColor);
        }
        twill.color.set(kit?kit[3]:avatar.jacketColor);
        headband.color.set(avatar.glowstickColor);
        piping.color.set(kit?kit[2]:'#f4eee2');
        wand.color.set(avatar.glowstickColor);
        capLogo.material=team?badgeFor(team):blankBadge;
        chestLogo.material=team?chestBadges.get(team.id)!:blankBadge;
        backLogo.material=back(team);
        const next=portrait(avatar,hash);
        cap.visible=next.headwear==='cap';
        band.visible=!cap.visible&&next.headwear==='band';
        beanie.visible=!cap.visible&&next.headwear==='beanie';
        glasses.visible=next.eyewear!=='none';
        bun.visible=next.style===5&&!beanie.visible&&!cap.visible;
        const hat=cap.visible||band.visible||beanie.visible;
        if(hat)next.customFringe=false;
        fringe.visible=!hat&&!next.customFringe;
        const [wide,tall,deep]=headScale(next.headForm);
        // The outer edge of a wide ponytail can move 24 mm farther toward
        // the backrest as the character turns. Use the current head shape.
        rig.headAllowance=Math.max(0,(wide-1)*.31,(tall-1)*.24);
        head.scale.set(wide,tall,deep);
        head.position.y=-.16*tall;
        art.update(strokes,keys,next,hat);
        hair.scale.y=cap.visible||beanie.visible?.88:1;
        rig.eyeOffset=next.height*.006;
        beard.visible=next.beard!==0;
        rig.mouthOffset=next.mouthHeight*.005-next.faceLength*.0039;
        rig.mouthWidth=1+next.mouthWidth*.13;
        rig.browOffset=browLift(next);
        smile.scale.x=mouth.scale.x=rig.mouthWidth;
        brows.position.y=rig.eyeOffset*.75+rig.browOffset;
        brows.position.z=.27*Math.max(0,brows.position.y-.004);
        const mouthY=.061+rig.mouthOffset;
        const contour=jaw(next);
        const lipDepth=skinDepth(contour,next.shape,0,mouthY);
        // Tilt around the lip center, matching the local slope on long and short faces.
        const slope=(skinDepth(contour,next.shape,0,mouthY+.009)-skinDepth(contour,next.shape,0,mouthY-.009))/.018;
        smile.rotation.x=mouth.rotation.x=Math.atan(slope);
        smile.position.set(0,mouthY,lipDepth-.0046);
        mouth.position.copy(smile.position);
        glasses.scale.set(1+.055*next.glassesSize,1+.06*next.glassesSize,1);
        glasses.position.set(0,rig.eyeOffset*.7+.156*(1-glasses.scale.y),-.021);
        eyes.position.y=.159+rig.eyeOffset;
        lids.position.copy(eyes.position);
        look=next;
        refresh();
      },
      dispose(){
        for(const item of local.values())item.geometry.dispose();
        local.clear();
        art.clear();
        readPaint();
        setPaint();
        removeAvatarName(rig);
        back();
        for(const m of [jacket,sleeves,piping,twill,headband,wand])m.dispose();
      }
    };
    // Spawn with hands already above the lap. A first-frame blend from
    // straight-down arms otherwise passes through the thighs at high FPS.
    for(const arm of rig.arms){
      arm.elbow.rotation.x=restArm(torso,arm,0);
      arm.shoulder.quaternion.copy(rest);
    }
    return rig;
  }

  return {
    create,
    // Use the same skin shader without a wearer, image, canvas or draw.
    // Retain a reference until teardown so clearing all art doesn't evict it.
    paintProgram(){
      primer??=skinInk(null);
      return new THREE.Mesh(coarse.get('face',portrait({})),primer);
    },
    dispose() {
      primer?.dispose();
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
      for(const r of [fabric,eyeInk,haloMaterial,ring,grip,blankBadge])r.dispose();
    }
  };
}

export function updateAvatarAppearance(rig: AvatarRig, appearance: FanAvatar,seat=6,printName='',distanceSquared?:number,economy=false) {
  if(rig.appearance===appearance&&rig.seat===seat&&rig.printName===printName)return;
  rig.seat=seat;rig.printName=printName;
  rig.appearance=appearance;
  rig.configure(appearance,distanceSquared,economy);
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

const { lerp, smoothstep, clamp } = THREE.MathUtils;
const reach=new THREE.Vector3(),pose=new THREE.Euler(),rest=new THREE.Quaternion(),gesture=new THREE.Quaternion();
const upper=.219,lower=.18;

// Two-link reach in seat space. Let the elbow open when the far shoulder
// retreats and let the hand slide only when the target is out of reach.
function restArm(torso:THREE.Group,arm:Arm,relaxed:number){
  const {shoulder,side}=arm;
  reach.set(side*(.29-.112*relaxed),.235-.034*relaxed,-.345-.021*relaxed);
  reach.sub(torso.position).applyQuaternion(rest.copy(torso.quaternion).invert());
  // As one shoulder comes forward, let that hand slide onto the knee.
  // Solve in chest space so the forearm never has to fold behind its elbow.
  const slide=smoothstep(Math.abs(torso.rotation.y),.06,.66);
  const forward=side*torso.rotation.y>0;
  reach.x=lerp(reach.x,side*(forward?.305:.125),slide);
  reach.y=lerp(reach.y,.109,slide);
  reach.z=Math.min(-.106,lerp(reach.z,forward?-.106:-.245,slide));
  reach.sub(shoulder.position);
  const bend=Math.acos(clamp((reach.lengthSq()-upper*upper-lower*lower)/(2*upper*lower),-.999,.999));
  const lift=Math.atan2(Math.hypot(reach.x,reach.z),-reach.y)-Math.atan2(lower*Math.sin(bend),upper+lower*Math.cos(bend));
  rest.setFromEuler(pose.set(lift,Math.atan2(-reach.x,-reach.z),0,'YXZ'));
  // Roll around the reach axis to clear the shirt without moving the palm.
  rest.premultiply(gesture.setFromAxisAngle(reach.normalize(),-side*(.62+.16*slide)));
  return bend;
}

// Every projectile in a burst uses the same point at release, even when
// later particles are delayed. Sample only the leading projectile's hand.
export const propReleaseMs=370;
export function placeProp(object:THREE.Object3D,origin:THREE.Vector3,end:THREE.Vector3,
  elapsed:number,duration:number,height:number,scale:number,lead:boolean){
  if(elapsed<0){
    object.visible=lead&&elapsed>110-propReleaseMs;
    object.position.copy(origin);
    object.scale.setScalar(.105*smoothstep(elapsed,110-propReleaseMs,190-propReleaseMs));
    return 0;
  }
  const t=Math.min(1,elapsed/duration);
  object.visible=true;
  object.position.lerpVectors(origin,end,t);
  object.position.y+=4*height*t*(1-t);
  object.scale.setScalar(lerp(lead?.105:0,scale,smoothstep(t,0,.24)));
  return t;
}

interface TurnRate {velocity:number}

// Critically damped response between sparse room packets. Retain velocity
// across a reversal and bound each joint independently, even after a hitch.
function followTurn(value:number,goal:number,rate:TurnRate,dt:number,hz:number,max:number){
  // Limit the spring's target distance as well as its speed. Otherwise a
  // rear switch starts at maximum speed on the very first frame.
  const target=dt>=1?goal:value+clamp(goal-value,-2*max/hz,2*max/hz);
  const error=value-target,decay=Math.exp(-hz*dt);
  const slope=rate.velocity+hz*error;
  const step=target+(error+slope*dt)*decay-value;
  rate.velocity=clamp((rate.velocity-hz*slope*dt)*decay,-max,max);
  const next=value+clamp(step,-max*dt,max*dt);
  return next;
}

export function animateAvatar(rig: AvatarRig, dt: number, now: number, yaw: number, pitch: number,
  screenPitch: number, speaking: boolean, reaction?: AvatarReaction, motion=true) {
  const seed=rig.seed, t=now*.001, offset=seed*Math.PI*2;
  const age=reaction ? Math.max(0,(now-reaction.startedAt)*.001) : 0;
  const type = reaction?.type;
  const cheering = type === 'cheer' || type === 'fireworks';
  const throwing = type === 'nooo' || Boolean(type?.startsWith('throw_'));
  const elapsed=throwing?age:age-.085*seed;
  const weight=smoothstep(elapsed,0,throwing?.16:.36)*(1-smoothstep(elapsed,throwing?.46:1.61,throwing?.93:2.55));
  const phase=elapsed*(cheering?8.6:14)*(1+seed*.135)+seed*1.7;
  const breath=motion?.78*Math.sin(t*(1.7+seed*.55)+offset)+.22*Math.sin(t*1.04+offset):0;
  const blend=1-Math.exp(-dt*12), follow=1-Math.exp(-dt*6.2);
  const surprise=type==='oooh'?weight:0;
  const joy=cheering?weight:0;
  const recoil=.13*surprise-.07*joy;
  const pulse=joy*Math.sin(phase-.32);
  const torso=rig.torso,head=rig.head;
  const focus=seed*.032+.005;
  const turn=clamp(yaw,-2.12,2.12);
  // Let the neck lead small looks, then recruit the shoulders progressively.
  // A large sign change passes through the front, never around the back.
  const shoulder=turn*(.18+.264*smoothstep(Math.abs(turn),.57,2.12));
  const nod=screenPitch*(1-smoothstep(-pitch,.09,.55))+pitch;
  const change=smoothstep(Math.abs(turn-torso.rotation.y-head.rotation.y),1.1,3.45);
  const state=rig.posture;
  state.crossing=lerp(state.crossing,change,1-Math.exp(-dt*(change>state.crossing?14:5)));
  head.rotation.y=followTurn(head.rotation.y,turn-shoulder,state.neck,dt,19,4.65);
  torso.rotation.y=followTurn(torso.rotation.y,shoulder+pulse*.032,state.body,dt,11,2.55);
  const lean=smoothstep(Math.abs(torso.rotation.y),.16,.93);
  const attention=Math.max(smoothstep(Math.abs(turn),.28,1.83),weight,smoothstep(-pitch,.03,.5));
  state.recline=lerp(state.recline,1-attention,1-Math.exp(-dt*(attention>1-state.recline?9:3.4)));
  const relaxed=state.recline*(1-smoothstep(Math.abs(head.rotation.y),.42,1.12));
  const dip=state.crossing;
  const recline=(.235+seed*.025-.047*smoothstep(state.tilt,.39,.74))*relaxed;
  state.spine=lerp(state.spine,pitch*.16+breath*.009+recoil-focus-lean*.085-.086*dip,follow);
  torso.rotation.z=torso.rotation.y*.053;
  state.tilt=lerp(state.tilt,Math.min(.74,nod-pitch*.16-recoil*.5+focus-.07*dip),blend);
  head.rotation.z=lerp(head.rotation.z,-head.rotation.y*.078+.03*pulse+(motion?.008*Math.sin(t*1.13+offset):0),follow);
  torso.position.x=-torso.rotation.y*.045;
  torso.position.y=.11+breath*.004+.016*joy+.012*pulse-.023*relaxed-.012*dip;
  // Anchor the hips while leaning back. Preserve space for hair and the bill
  // as the shoulders swing towards the curved sides of the seat.
  const overShoulder=smoothstep(Math.abs(torso.rotation.y)+Math.abs(head.rotation.y),1.8,2.1);
  const tuck=overShoulder*smoothstep(-state.tilt,.08,.44);
  const lift=state.spine+.035*relaxed;
  torso.position.z=-.164-.54*Math.max(0,Math.sin(lift))-(.102+.036*smoothstep(state.tilt,.32,.68))*lean-.026*dip-.042*relaxed-.062*tuck-.014*overShoulder;
  torso.position.z-=rig.headAllowance*(.4+.6*smoothstep(Math.abs(torso.rotation.y+head.rotation.y),.16,.94));
  torso.rotation.x=state.spine+recline;
  head.rotation.x=state.tilt-recline*.88;
  head.position.z=-.027-.021*relaxed-.056*Math.max(0,Math.sin(head.rotation.x))-.034*Math.max(0,-head.rotation.x)-.047*Math.abs(head.rotation.y);
  rig.legs.rotation.y=torso.rotation.y*.075;
  rig.legs.position.x=torso.rotation.y*.014;
  rig.halo.visible=speaking;
  const beat=Math.abs(Math.sin(now*.016+offset)*.72+Math.sin(now*.027)*.28);
  rig.speech=lerp(rig.speech,speaking?.25+beat*.75:0,1-Math.exp(-dt*24));
  const open=Math.max(surprise,joy*.77,rig.speech);
  rig.mouth.visible=open>.025;
  const width=rig.mouthWidth*(1+joy*.29-surprise*.35);
  rig.smile.scale.set(width*(1-.84*smoothstep(open,.03,.33)),1-open*.74,1);
  rig.smile.position.y=rig.mouth.position.y+.004*open;
  rig.smile.position.z=rig.mouth.position.z+.005*open;
  rig.mouth.scale.set(width,open+.06,1);
  rig.brows.position.y=rig.browOffset+rig.eyeOffset*.75+surprise*.012+joy*.005+rig.speech*.004;
  // Follow the forehead into the fringe as the expression rises.
  rig.brows.position.z=.27*Math.max(0,rig.brows.position.y-.004);
  const cycle=(t+seed*4)%(3.2+seed*2.1);
  rig.blink=smoothstep(cycle,0,.067)*(1-smoothstep(cycle,.067,.18));
  rig.lids.visible=rig.blink>.85;
  rig.eyes.visible=!rig.lids.visible;
  rig.eyes.scale.y=(1-.94*rig.blink)*(1+surprise*.15-joy*.23);
  const gaze=THREE.MathUtils.clamp(turn-head.rotation.y-torso.rotation.y,-.4,.4);
  rig.eyes.position.x=lerp(rig.eyes.position.x,-.026*gaze,1-Math.exp(-dt*35));
  rig.eyes.position.y=lerp(rig.eyes.position.y,.159+rig.eyeOffset+.016*THREE.MathUtils.clamp(nod-head.rotation.x-torso.rotation.x,-.4,.4),1-Math.exp(-dt*35));

  if(rig.lids.visible)rig.lids.position.copy(rig.eyes.position);
  for (const arm of rig.arms) {
    const {side,shoulder,elbow,wrist,baton}=arm;
    const restingBend=restArm(torso,arm,relaxed);
    const active=cheering||type==='clap'||type==='oooh'||(throwing&&side===1)?weight:0;
    let lift = 0.55 + breath * 0.021;
    let spread = .15 + .025*side*breath;
    let inward = .29,clap=0;
    let bend = .96+side*.05*Math.sin(t*1.9+offset);
    // Blend poses only once. Handed phase offsets keep the two waves from
    // mirroring one another, while the elbows trail the shoulders.
    if (cheering) {
      const wave=phase+side*(.42+seed*.22);
      inward=-.27;
      lift=2.41+.12*Math.sin(wave);
      spread=.45+.052*Math.cos(wave);
      bend=.28+.115*Math.sin(wave-.7);
    } else if (type==='clap') {
      clap=smoothstep(Math.cos(phase),-.94,.81);
      lift=1.03+.045*clap;
      inward=.13;
      spread=.17-.112*clap;
      bend=.63-.06*clap;
    } else if (type==='oooh') {
      lift=1.21;spread=.46;bend=.83;inward=.015;
    } else if (throwing && side===1) {
      const release=smoothstep(age,.145,.37);
      lift=lerp(.22,1.8,release);
      spread=lerp(.48,.32,release);
      inward=lerp(-.24,-.015,release);
      bend=lerp(1.66,.25,smoothstep(age,.22,.415));
    }
    // Retain the continuous YXZ lift through vertical for overhead gestures.
    pose.setFromQuaternion(rest,'YXZ');
    // Clear the hair on the way up and on the return. Settle the arm's
    // heading before lifting past the cheek, especially during deep turns.
    const aim=1-(1-active)**3;
    shoulder.rotation.x=lerp(shoulder.rotation.x,lerp(pose.x,lift,active),blend);
    shoulder.rotation.y=lerp(shoulder.rotation.y,lerp(pose.y,side*inward,aim),blend);
    shoulder.rotation.z=lerp(shoulder.rotation.z,lerp(pose.z,side*spread,active),blend);
    elbow.rotation.x=lerp(elbow.rotation.x,lerp(restingBend,bend,active),blend);
    if(clap>0&&active>.6){
      // Solve the last part of a clap against the torso midplane after
      // damping, so the palms meet at any frame rate and cannot cross.
      const {x,z}=shoulder.rotation,b=elbow.rotation.x;
      const reach=upper+lower*Math.cos(b);
      const lateral=side*Math.sin(z)*reach;
      const forward=Math.cos(z)*Math.sin(x)*reach+Math.cos(x)*lower*Math.sin(b);
      const target=Math.atan2(lateral,forward)+Math.asin(clamp(
        (Math.abs(shoulder.position.x)-.048)/Math.hypot(lateral,forward),0,1));
      const current=side*shoulder.rotation.y;
      shoulder.rotation.y=side*lerp(Math.min(current,target),target,clap*smoothstep(active,.6,1));
    }
    // Reveal only during actual cheering. Cut the wands completely when
    // another gesture interrupts so a thrown prop can own the hand.
    const length=cheering?smoothstep(weight,.13,.74):0;
    baton.scale.setScalar(length);
    baton.visible=length>.001;
    rest.copy(torso.quaternion).multiply(shoulder.quaternion).multiply(elbow.quaternion).invert();
    const idle=motion?.034*Math.sin(t*1.68+offset+side*.44):0;
    // Compose the two targets in seat space, before cancelling the shoulder
    // and elbow transforms. This avoids a flip as the elbow passes vertical.
    const wristPitch=cheering?-.21+.14*Math.sin(phase+side*.52-.64):
      type==='oooh'?-.64:throwing?-.55:-1.25;
    const roll=cheering?.21+.085*Math.sin(phase+side*.5):.09;
    rest.multiply(gesture.setFromEuler(pose.set(lerp(-1.89+idle+.25*relaxed,wristPitch,active),
      lerp(side*.025,0,active),-side*lerp(.12+idle,roll,active),'YXZ')));
    wrist.quaternion.slerp(rest,1-Math.exp(-dt*14));
  }
}
