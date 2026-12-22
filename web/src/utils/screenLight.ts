import * as THREE from 'three';
import { seatBend, tierHalf, tierOffset } from '../types';
import type { HdrPatches } from './hdrLight';
import type { LightSettings } from '../hooks/useScreenLight';
import { decodeScreenSRGB } from './cinemaVideoTexture';
import { bakeScreenTransfer, cols, rows, width, height, roomRows, fieldRows, vault, screenFrame,
  seatSamples, seatTransfer, seatColumns, reflectionRow, atlasRows } from './screenTransport';

const vertexShader = `
  void main() { gl_Position = vec4(position.xy, 0., 1.); }
`;

// Integrate only the visible crop. Black bars occupy real unlit screen area.
// Match the main screen's linear-light sampling for both video and decoded canvases.
const downsample = `
  uniform sampler2D picture;
  uniform vec4 crop;
  uniform vec2 size;
  uniform bool decodeSRGB;
  void main() {
    vec3 sum = vec3(0.);
    for (int j=0; j<8; ++j) for (int i=0; i<8; ++i) {
      vec2 uv = (floor(gl_FragCoord.xy) + (vec2(i,j)+.5)/8.) / vec2(${cols}.,${rows}.);
      uv = (uv-.5) / size + .5;
      if (any(greaterThan(abs(uv-.5),vec2(.5)))) continue;
      vec4 c = texture2D(picture,crop.xy + uv*crop.zw);
      sum += decodeSRGB ? sRGBTransferEOTF(c).rgb : c.rgb;
    }
    gl_FragColor = vec4(sqrt(sum/64.),1.);
  }
`;

// Each output texel is one receiver. Accumulate in linear light, not display RGB.
// Alpha tracks the slower local brightness so a short broad flash can attack
// immediately without amplifying persistent bright scenery or isolated pixels.
const transport = `
  uniform sampler2D patches, weights, history;
  uniform float elapsed, flash;
  uniform bool reset, gentle, indirect, softReflection;
  // Read only the DIRECT part of the previous field. No recursive energy
  // or feedback between bounces. Clamp within each room layer before filtering.
  vec3 previousLight(float face,vec2 uv){
    vec2 p=vec2(.5,.5+face*${height}.)+clamp(uv,0.,1.)*vec2(${width-1}.,${height-1}.);
    vec3 c=textureLod(history,p/vec2(${width}.,${atlasRows}.),0.).rgb;
    return c*c;
  }
  vec3 returnLight(ivec2 cell,out float tau){
    tau=.08;
    int face=cell.y/${height};
    vec2 uv=vec2(cell.x,cell.y%${height})/vec2(${width-1}.,${height-1}.);
    // Across, depth, height in the hall. Side walls use depth as U,
    // while the ceiling, floor and seats use it as V.
    float x=uv.x,z=uv.y,h=.5;
    if(face<2){
      x=float(face);z=uv.x;h=uv.y;
    }else if(face==2){
      z=.93;h=uv.y;
    }else if(face==3 || face==4){
      h=float(face-3);
    }else if(face==5 || face==7){
      z=(uv.y*7.+6.2)/18.35;
      h=face==7?.06:.36;
    }else if(face==6){
      tau=.08;return vec3(0.);
    }else{
      int zone=cell.x%${seatSamples.length};
      float row=float(cell.x/${seatSamples.length});
      vec2 offset=vec2(0.);
      float elevation=0.;
      ${seatSamples.map(([x,y,z],i)=>`if(zone==${i}){offset=vec2(${x},${z});elevation=float(${y});}`).join('\n      ')}
      float cx=(float(cell.y-${roomRows})-${(seatColumns-1)/2}.)*1.35;
      x=.5+(cx+offset.x)/16.4;
      z=(7.4+row*2.15-${seatBend}*cx*cx+offset.y)/18.35;
      h=clamp((row*.58+elevation+.3)/3.7,0.,1.);
    }
    // Wide reflected pools. Sample slightly toward the stage to include
    // light from the visible part of each face. Exclude self-illumination.
    tau=mix(.056,.105,smoothstep(.35,.96,z));
    float d=clamp(z*.87+.025,.05,.95);
    vec3 sides=mix(previousLight(0.,vec2(d,.37+.4*h)),
                   previousLight(1.,vec2(d,.37+.4*h)),smoothstep(.03,.97,x));
    vec3 vault=previousLight(4.,vec2(.08+.84*x,d));
    vec3 carpet=previousLight(3.,vec2(.05+.9*x,d));
    vec3 cloth=previousLight(5.,vec2(x,clamp((z*18.35-6.2)/7.,.05,.95)));
    vec3 wallBounce=sides*vec3(.074,.083,.097);
    vec3 topBounce=vault*vec3(.079,.085,.094);
    vec3 lowBounce=carpet*vec3(.037,.043,.051);
    vec3 seatBounce=cloth*vec3(.012,.024,.022)*smoothstep(.15,.43,z);
    // Match the light pool at the spring line shared by wall and vault.
    vec3 shoulder=.53*wallBounce+.48*topBounce+.22*seatBounce;
    if(face<2)return mix(lowBounce+seatBounce,shoulder,h);
    if(face==4)return mix(.36*wallBounce+.56*lowBounce+.52*seatBounce,shoulder,abs(x-.5)*2.);
    if(face==3 || face==7)return .59*wallBounce+.55*topBounce+seatBounce;
    if(face==2)return .78*wallBounce+mix(seatBounce,topBounce,h);
    return wallBounce+mix(lowBounce,topBounce,h)+seatBounce*(1.-.62*h);
  }
  // All three histories store sqrt(linear energy) in RGBA8. Snap the
  // final quantization step so a black frame settles all the way to zero.
  vec3 follow(vec3 last,vec3 target,float blend){
    vec3 result=sqrt(mix(last*last,target,blend));
    vec3 end=sqrt(target);
    // Under a slow fade the sqrt encoding can round back to the previous
    // value forever. Advance one code at most when rounding stalls.
    vec3 stepToEnd=last+clamp(end-last,-1./255.,1./255.);
    return mix(result,stepToEnd,lessThan(abs(result-last),vec3(.5/255.)));
  }
  void main() {
    ivec2 cell = ivec2(gl_FragCoord.xy);
    vec4 last = texelFetch(history,cell,0);
    if(cell.y>=${reflectionRow}){
      vec3 c=vec3(0.);
      if(softReflection && cell.x<${cols}){
        c=texelFetch(patches,cell-ivec2(0,${reflectionRow}),0).rgb;
        if(!reset)c=follow(last.rgb,c*c,1.-exp(-elapsed/.030));
      }
      gl_FragColor=vec4(c,1.);
      return;
    }
    if(cell.y>=${fieldRows}){
      vec3 fill=vec3(0.);
      if(indirect && !reset){
        float tau;
        vec3 target=returnLight(cell-ivec2(0,${fieldRows}),tau);
        fill=follow(last.rgb,target,1.-exp(-elapsed/(gentle?.22:tau)));
      }
      gl_FragColor=vec4(fill,1.);
      return;
    }
    int probe = cell.y * ${width} + cell.x;
    vec3 light = vec3(0.);
    float area = 0.;
    for (int y=0; y<${rows}; y++) for (int x=0; x<${cols}; x++) {
      float w = texelFetch(weights,ivec2((probe%2)*${rows*cols}+y*${cols}+x,probe/2),0).r;
      vec3 c = texelFetch(patches,ivec2(x,y),0).rgb;
      light += c*c * (w*w/16.);
      area += w*w/16.;
    }
    float level = dot(light, vec3(.2126,.7152,.0722)) / max(.01, area);
    float base = reset ? level : mix(last.a,level,1.-exp(-elapsed*5.));
    float peak = smoothstep(.09,.48,level-base)*smoothstep(.12,.42,level)*flash;
    vec3 target = light * (1.+peak*.65);
    float speed = gentle ? 3. : (level < base ? 15. : 10.);
    if(indirect && !gentle)speed=level<base ? 24. : 29.;
    float blend = mix(1.-exp(-elapsed*speed),1.,peak);
    vec3 result = follow(last.rgb,target,blend);
    gl_FragColor = vec4(reset ? sqrt(light) : result, base);
  }
`;

type Receiver = 'wall' | 'ceiling' | 'floor' | 'tier' | 'seat' | 'person' | 'curtain' | 'plate' | 'border' | 'stage' | 'step';
const response: Record<Receiver,string> = {
  // Original maps contain painted lamp glows. Limit their contribution so a
  // flash reveals the acoustic panels, without turning on the fixtures.
  wall: 'screenFacing * min(vec3(.24),.018 + .88 * sqrt(texel))',
  ceiling: 'screenFacing * (1. + .10 * apronLight) * min(vec3(.19),.012 + .52 * sqrt(texel))',
  floor: '(1. + apronLight * 2.4 * screenSheen) * min(vec3(.16),.014 + .59 * sqrt(texel))',
  tier: 'min(vec3(.09),.42 * sqrt(texel))',
  stage: 'vec3(.012 + .027 * screenSheen)',
  step: 'screenFacing * vec3(.065 + .032 * screenSheen)',
  seat: '(diffuseColor.rgb * screenFacing + vec3(screenSheen * .12 * glints)) * (1. + apronLight * .51 * screenSheen)',
  person: '(diffuseColor.rgb * screenFacing + vec3(screenSheen * .045 * glints)) * people',
  plate: 'texel * (.035 + .10 * glints * screenSheen)',
  curtain: 'diffuseColor.rgb * (1.6 + screenSheen)',
  border: 'vec3(.029)',
};

// Shape the low-frequency component only. Keep seams in shadow and allow
// surfaces facing away from the movie to catch the side walls and vault.
const returnResponse:Partial<Record<Receiver,string>>={
  wall:'returnFacing*(.18+1.02*screenFacing)*(.28+1.7*sqrt(texel))',
  ceiling:'returnFacing*(.12+.95*screenFacing)*(.27+1.4*sqrt(texel))',
  floor:'vec3(.095)+.32*sqrt(texel)',
  tier:'.06+.56*sqrt(texel)',
  step:'vec3(.035+.42*screenFacing)',
  person:'returnFacing*people*(.03+.36*sqrt(diffuseColor.rgb))',
  seat:`returnFacing*(.23+1.42*sqrt(diffuseColor.rgb))*(seatFinish<-.5?.12:1.)`,
};

// Inverse of the variable-height wall used by vaultSection. Sample
// the same shoulder on both sides of the wall/ceiling texture boundary.
const sectionCoords=`
  float along = p.z - (${vault.start});
  float uHall = clamp(along/${vault.flareLength},0.,1.);
  float flare = uHall*uHall*uHall*(10.+uHall*(6.*uHall-15.));
  float leg = (${vault.spring-vault.base}+${vault.frontLift}*(1.-flare))
    * (${vault.frontHeight} + along*${(vault.rearHeight-vault.frontHeight)/(vault.back-vault.start)})/${vault.spring+vault.radius-vault.base};
`;
function receiverVertex(kind: Receiver) {
  switch (kind) {
    case 'wall': return `
      bool rear = p.z > 6.15;
      float layer = rear ? 2. : (p.x<0. ? 0. : 1.);
      vec3 film=normalize(vec3(0.,${screenFrame.y},${screenFrame.z})-p);
      float front=max(0.,dot(normal,film));
      screenFacing=.49+.93*front;
      #ifdef USE_COLOR
        // Contact at the welt and plinth uses the panel's existing relief.
        screenFacing*=.28+.72*smoothstep(.025,.68,color.g);
      #else
        // The door return and window are set back into the curved rear wall.
        float inset=p.z-(${vault.back}-.037*p.x*p.x);
        screenFacing*=1.-.76*smoothstep(.03,.58,inset);
      #endif
      ${sectionCoords}
      float high = rear ? ${vault.rearHeight} : leg;
      returnFacing=(rear?1.54:.86)*(.48+.72*smoothstep(.12,.9,(p.y+.3)/high));
      vec2 coords = vec2(rear ? p.x/16.4+.5 : (p.z+9.2)/18.35, (p.y+.3)/high);`;
    case 'ceiling': return `
      float layer = 4.;
      #ifdef USE_COLOR
        // Preserve the recesses between beams when the room lights are off.
        float face=dot(normal,normalize(vec3(0.,${screenFrame.y},${screenFrame.z})-p));
        screenFacing = (.29+.71*smoothstep(.0005,.014,color.g))*(.48+1.17*max(0.,face));
      #endif
      ${sectionCoords}
      float springX=mix(${vault.frontHalf},${vault.half},flare)-mix(${vault.frontLean},${vault.lean},flare)*leg;
      // Pick out the curved shoulders and the rear canopy. The centre
      // remains quieter and the recessed faces keep their contact shadow.
      returnFacing=(.74+.58*smoothstep(.30,.97,abs(p.x)/springX)
                    +1.34*smoothstep(4.,8.6,p.z))*(.6+.53*abs(normal.y));
      vec2 coords = vec2(p.x/(2.*springX)+.5,(p.z+9.2)/18.35);`;
    case 'floor': return `
      float layer = 3.;
      // Interpolate a soft pool on the apron using the existing light field.
      screenSheen = (1. - smoothstep(1.45,5.9,abs(p.x)))
        * (1. - smoothstep(-7.84,-5.62,p.z)) * smoothstep(-8.55,-7.89,p.z);
      vec2 coords = vec2(p.x/16.4+.5,(p.z+9.2)/18.35);`;
    case 'tier': return `
      float layer = 7.;
      float tierZ = p.z + ${seatBend} * min(p.x*p.x,${tierHalf*tierHalf});
      vec2 coords = vec2(p.x/16.4+.5,(tierZ+2.875)/6.45);`;
    case 'border':
    case 'stage':
    case 'curtain': return `
      float layer = 6.;
      vec2 coords = vec2(p.x/16.4+.5,(p.y+.3)/${vault.frontHeight});
      screenSheen = max(0.,${kind === 'stage' ? 'normal.y' : 'normal.z'});`;
    case 'step':
    case 'plate': return `
      float layer = 5.;
      vec2 coords = vec2(p.x/16.4+.5,(p.z+3.)/7.);
      screenSheen = ${kind === 'step' ? 'max(0.,normal.y)' : 'pow(abs(normalize(cameraPosition-p).z),8.)'};
      ${kind==='step'?`
        float exposed=dot(normal,normalize(vec3(0.,${screenFrame.y},${screenFrame.z})-p));
        screenFacing=(.25+.95*max(0.,exposed))*(.12+.88*smoothstep(.0008,.019,color.g));`:''}`;
    default: return `
      float layer = 5.;
      vec2 coords = vec2(p.x/16.4+.5,(p.z+3.)/7.);
      vec3 n = normalize(vec3(dot(viewMatrix[0].xyz,transformedNormal),
                              dot(viewMatrix[1].xyz,transformedNormal),
                              dot(viewMatrix[2].xyz,transformedNormal)));
      vec3 l = normalize(vec3(0.,${screenFrame.y},${screenFrame.z})-p);
      float facing = dot(n,l);
      screenFacing = .048 + .90 * max(0.,facing+.14);
      float edge = 1.-abs(dot(n,normalize(cameraPosition-p)));
      screenSheen = smoothstep(-.32,.34,facing)*edge*edge;
      returnFacing=.29+.86*max(0.,n.y)+.54*abs(n.x)+.28*max(n.z,0.);
      ${kind === 'seat' ? `
        // Broad source wraps around the upper edge. Keep a contact shadow
        // inside both bolster seams, at the lumbar fold and under the arm.
        float shoulder=smoothstep(.47,.80,position.y);
        float seatBase=smoothstep(-.3,.18,position.y);
        float joint=1.-.38*(1.-smoothstep(.025,.15,abs(position.y-.065)))
                         *smoothstep(.015,.22,position.z);
        screenFacing = (.11+1.38*max(0.,facing+.19)+.41*shoulder*max(0.,n.y))
                     *(.31+.69*seatBase)*joint;
        screenSheen*=joint*(.22+.78*seatBase);
        returnFacing*=joint*(.18+.82*seatBase)*(.67+.63*shoulder);
        // Approximate the two linear coves at each chair vertex. The side
        // facing the nearest cove catches more light than the inner bolster.
        #ifdef USE_COLOR
          vec2 dx = vec2(-6.,6.) - p.x;
          float dy = 5.1 - p.y;
          vec2 incidence = (dx*n.x + dy*n.y) * inversesqrt(dx*dx + dy*dy);
          // Wrap the incident light over rounded hide. Let the cool
          // ceiling and the warm strip mix before adding movie spill.
          vec2 wrapped = max(vec2(0.),(incidence+.20)/1.20);
          float cove = dot(wrapped, 22. / (dx*dx + dy*dy + 4.));
          float overhead = smoothstep(-.55,.92,n.y);
          vec3 bounce = mix(vec3(.57,.61,.69),vec3(.76,.81,.85),overhead);
          vColor.rgb *= mix(vec3(1.), bounce + vec3(1.13,.97,.77)*cove, houseMix);
        #endif
      ` : ''}`;
  }
}

// Packed Cycles irradiance, local visibility and aisle lights. Only fixed
// receivers use the atlas. Preserve the painted lighting as a load fallback.
export function createHallLight(atlasUrl:string,loader = new THREE.TextureLoader()){
  const uniforms = {hallAtlas:{value:null as THREE.Texture|null},hallBlend:{value:0}};
  let requested=false, disposed=false;
  return {
    uniforms,
    update(enabled:boolean,dt:number){
      if(disposed)return false;
      if(enabled && !requested){
        requested=true;
        loader.load(atlasUrl,map=>{
          if(disposed || map.image?.width!==2048 || map.image?.height!==2048){
            map.dispose();
            return;
          }
          map.colorSpace=THREE.NoColorSpace;
          uniforms.hallAtlas.value=map;
        },undefined,()=>console.warn('Hall light atlas unavailable, using procedural lighting.'));
      }
      const before=uniforms.hallBlend.value;
      uniforms.hallBlend.value=enabled && uniforms.hallAtlas.value ? Math.min(1,before+dt*3) : 0;
      return before!==uniforms.hallBlend.value;
    },
    dispose(){
      disposed=true;
      uniforms.hallAtlas.value?.dispose();
      uniforms.hallAtlas.value=null;
    },
  };
}

function staticLighting(kind:Receiver){
  // Preserve the authored albedo and lamp falloff. A bounded response keeps
  // the rib highlights and the white guide markers below clipping. The
  // screen contribution is added separately, after static illumination.
  return `
    if (hallBlend > 0. && vHallUV.x > 0.) {
      vec3 data = texture2D(hallAtlas,vHallUV).rgb;
      float irradiance = data.r*data.r*4.;
      float pool = data.b*data.b;
      float ao = data.g;
      // Nordic Arc already has a painted wash. Modulate its intensity
      // around unity rather than adding a second set of area lights.
      float bounce = irradiance / (.25 + irradiance);
      vec3 house = vec3(.66,.69,.73) + vec3(1.10,.98,.80)*bounce;
      float shadow = .63+.37*ao;
      vec3 relit = outgoingLight * shadow * mix(vec3(1.),house,houseMix);
      ${kind==='tier'||kind==='wall'?`
        relit += vec3(1.,.63,.35) * pool * (.044*houseMix) * ao;`:''}
      outgoingLight = mix(outgoingLight,relit,hallBlend);
      // Only local visibility, never house irradiance, affects the
      // diffuse movie light in recesses. No ambient floor on black frames.
      filmVisibility = mix(1.,.81+.19*ao,hallBlend);
    }
  `;
}

export function createScreenLight(renderer: THREE.WebGLRenderer, atlasUrl?:string) {
  // The caller pairs the atlas with the exact shell it was baked for.
  const hall=atlasUrl ? createHallLight(atlasUrl) : undefined;
  // Pack two receivers per row to stay below the WebGL2 minimum texture
  // limit. Keep the original 8 room layers and append the chair receivers.
  const weights=new Uint8Array(width*fieldRows*cols*rows);
  weights.set(bakeScreenTransfer(tierOffset));
  const coefficients = new THREE.DataTexture(weights, cols*rows*2, width*fieldRows/2, THREE.RedFormat);
  coefficients.needsUpdate = true;
  const patches = new THREE.WebGLRenderTarget(cols,rows,{depthBuffer:false});
  let front = new THREE.WebGLRenderTarget(width,atlasRows,{depthBuffer:false});
  let back = front.clone();
  const panel = new THREE.PlaneGeometry(2,2);
  const ortho = new THREE.OrthographicCamera(-1,1,1,-1,0,1);
  const input = {
    picture: {value:null as THREE.Texture|null}, crop: {value:new THREE.Vector4()},
    size: {value:new THREE.Vector2()}, decodeSRGB: {value:false},
  };
  let hdrTexture:THREE.DataTexture|undefined;
  let lastHdr:HdrPatches|undefined;
  const filter = {
    patches:{value:patches.texture as THREE.Texture}, weights:{value:coefficients}, history:{value:back.texture},
    elapsed:{value:0}, flash:{value:0}, reset:{value:true}, gentle:{value:false},
    indirect:{value:false},softReflection:{value:false},
  };
  const surface = {
    occupiedSeat:{value:new THREE.Vector3(0,-100,0)},
    backPivot:{value:new THREE.Vector3(0,.08,.13)},
    backTilt:{value:new THREE.Matrix3()},
    seatField:{value:false}, screenPatches:filter.patches, patchExtent:input.size,
    reflectFilm:filter.softReflection,indirect:filter.indirect,
    screenField:{value:null as THREE.Texture|null}, screenGain:{value:0}, people:{value:1}, glints:{value:1},
    roomFloor:{value:0}, apronLight:{value:0}, houseMix:{value:0},
  };
  const pass = (fragmentShader:string, uniforms:Record<string,THREE.IUniform>) => {
    const mesh = new THREE.Mesh(panel,new THREE.ShaderMaterial({
      vertexShader,fragmentShader,uniforms,depthWrite:false,depthTest:false,
    }));
    mesh.frustumCulled = false;
    return mesh;
  };
  const capture = pass(downsample,input), integrate = pass(transport,filter);

  function bind(material: THREE.Material, kind: Receiver, baked=false) {
    baked=baked && !!hall;
    const fill=returnResponse[kind];
    material.customProgramCacheKey = () => 'cinema-light-' + kind + (baked?'-baked':'');
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms,surface);
      if(baked && hall)Object.assign(shader.uniforms,hall.uniforms);
      const varying = 'varying vec2 screenUV; varying float screenFacing, screenSheen, returnFacing;\n';
      const fabric = kind === 'seat' ? 'varying float seatFinish;\n' : '';
      // Tilt the whole back on its hinge, including the seams and piping.
      // Run after LOD interpolation, before normal and position projection.
      if(fabric) shader.vertexShader=shader.vertexShader
        .replace('#include <defaultnormal_vertex>', `
          #ifdef USE_INSTANCING
            bool ownBack=armSide.y>.5 && all(lessThan(abs(instanceMatrix[3].xyz-occupiedSeat),vec3(.001)));
            if(ownBack)objectNormal=backTilt*objectNormal;
          #endif
          #include <defaultnormal_vertex>`)
        .replace('#include <project_vertex>', `
          #ifdef USE_INSTANCING
            if(ownBack)transformed=backPivot+backTilt*(transformed-backPivot);
          #endif
          #include <project_vertex>`);
      shader.vertexShader = (baked?'attribute vec2 hallUV; varying vec2 vHallUV;\n':'') +
        (fabric ? 'attribute float finish; attribute vec2 armSide; uniform vec3 occupiedSeat,backPivot; uniform mat3 backTilt;\nuniform float houseMix; uniform bool seatField;\n' : '') + fabric + varying + shader.vertexShader.replace('#include <project_vertex>', `
        #include <project_vertex>
        ${baked?'vHallUV = hallUV;':''}
        {
          vec4 pos = vec4(transformed,1.);
          #ifdef USE_INSTANCING
            pos = instanceMatrix * pos;
          #endif
          vec3 p = (modelMatrix*pos).xyz;
          screenSheen = 0.;
          screenFacing = 1.;
          returnFacing = 1.;
          ${fabric ? 'seatFinish = finish;' : ''}
          ${receiverVertex(kind)}
          screenUV = (.5 + vec2(0.,layer*${height}.) + clamp(coords,0.,1.)*vec2(${width-1}.,${height-1}.))
                    / vec2(${width}.,${atlasRows}.);
          ${fabric?`
          #ifdef USE_INSTANCING
            vec3 base=instanceMatrix[3].xyz;
            if(seatField){
              float col=round(base.x/1.35)+3.;
              float row=round(base.y/.58);
              // Only interpolate between vertically adjacent receivers.
              // Consoles have separate left and right visibility.
              float zone=smoothstep(-.27,0.,position.y)+smoothstep(.0,.21,position.y)
                        +smoothstep(.21,.68,position.y);
              if(abs(armSide.x)>.5)zone=armSide.x<0.?4.:5.;
              screenUV=(vec2(row*${seatSamples.length}.+zone,${roomRows}.+col)+.5)/vec2(${width}.,${atlasRows}.);
            }
          #endif`:''}
        }
      `);
      shader.fragmentShader = fabric + varying + `
        uniform sampler2D screenField;
        uniform bool indirect;
        uniform float screenGain, people, glints, roomFloor, apronLight;
        ${baked?'uniform sampler2D hallAtlas; uniform float houseMix, hallBlend; varying vec2 vHallUV;':''}
      ` + shader.fragmentShader.replace('#include <opaque_fragment>', `
        ${kind === 'wall' || kind === 'ceiling' ? 'outgoingLight += roomFloor * min(vec3(.10),sqrt(sampledDiffuseColor.rgb));' : ''}
        ${baked?'float filmVisibility=1.;'+staticLighting(kind):''}
        if (screenGain > 0.) {
          vec3 incoming = texture2D(screenField,screenUV).rgb;
          #ifdef USE_MAP
            vec3 texel = sampledDiffuseColor.rgb;
          #endif
          vec3 spill = incoming*incoming * screenGain * (${response[kind]});
          ${kind==='seat'||kind==='wall'||kind==='ceiling'||kind==='step'?`
            // Dark fabric and felt crush the lower midtones in SDR. Open
            // them only under film light, leaving zero and the house lights
            // untouched. A black frame cannot brighten an unlit surface.
            float incident=dot(incoming*incoming,vec3(.2126,.7152,.0722));
            spill*=1.+${kind==='seat'?'1.45':'.82'}*smoothstep(.0004,.012,incident)/(1.+incident*5.);
          `:''}
          #ifdef CINEMA_SEAT_FABRIC
            // Evaluate the local nap against the actual screen direction.
            // Keep micro-occlusion on the diffuse part, not the glint.
            vec3 filmDir=normalize((viewMatrix*vec4(0.,${screenFrame.y},${screenFrame.z},1.)).xyz+vViewPosition);
            float filmCos=max(0.,dot(normal,filmDir));
            if(seatFinish< -1.5){
              // The satin welt already reflects the aperture. Add just
              // the diffuse seat probe, without a second hard specular.
              spill=incoming*incoming*screenGain*vec3(.072,.068,.06);
            }else if(seatFinish>.5){
              float weave=abs(dot(tbn[1],filmDir));
              spill*=clothRelief*(.85+.49*filmCos+.24*weave);
              spill+=incoming*incoming*screenGain*glints*.032*filmCos*screenSheen;
            }else{
              spill*=mix(.51,1.16,filmCos);
            }
          #endif
          ${fill?`
            if(indirect){
              vec3 reflected=texture2D(screenField,screenUV+vec2(0.,${fieldRows/atlasRows})).rgb;
              vec3 indirectLight=reflected*reflected;
              // Fade delayed light on a cut to black. Roll off in highlights
              // and keep panel reveals distinct from the main lit surfaces.
              float directLevel=dot(incoming*incoming,vec3(.2126,.7152,.0722));
              float visibility=smoothstep(.00002,.0015,directLevel)/(1.+10.*directLevel);
              vec3 fill=indirectLight*(${fill});
              spill+=fill*(screenGain*visibility)/(1.+32.*max(fill.r,max(fill.g,fill.b)));
            }
          `:''}
          ${kind==='floor'||kind==='seat'||kind==='ceiling' ? 'spill /= 1. + 3. * max(spill.r,max(spill.g,spill.b));' : ''}
          outgoingLight += spill${baked?' * filmVisibility':''};
        }
        ${kind === 'curtain' ? `
          // Velvet pile brightens the edge of a fold at glancing angles.
          float rim = 1. - abs(dot(normal,normalize(vViewPosition)));
          outgoingLight *= 1. + rim*rim*1.35;
        ` : ''}
        ${fabric ? `
          float grazing = 1. - clamp(dot(normal,normalize(vViewPosition)),0.,1.);
          #ifdef CINEMA_SEAT_FABRIC
            if(seatFinish>.5){
              // The wide grazing highlight stays stable after the thread
              // texture has faded. Keep individual fibres out of the rim.
              vec3 eye=normalize(vViewPosition);
              vec3 velvetN=normalize(mix(tbn[2],normal,.25));
              vec3 L=mat3(viewMatrix)*normalize(vec3(-.32,.86,-.4));
              vec3 H=normalize(L+eye);
              float nh=clamp(dot(velvetN,H),0.,1.);
              float side=clamp(dot(tbn[1],eye),-1.,1.);
              float sheen=pow(max(0.,1.-nh*nh),1.18)*max(0.,dot(velvetN,L));
              float rim=pow(1.-clamp(dot(velvetN,eye),0.,1.),1.45);
              float lobe=.48*(rim*(1.28+.28*side)+.61*sheen+.14*side)+.76*(.21*rim+.065*sheen);
              outgoingLight*=vec3(1.)+vec3(.81,.92,1.03)*lobe;
              outgoingLight+=finishLight*.48*vec3(.004,.006,.009)*(rim+.35*sheen);
            }
          #else
            float pile = grazing*grazing*step(.5,seatFinish);
            outgoingLight += pile * outgoingLight * vec3(.65,.58,.51);
          #endif
          outgoingLight *= 1. + clamp(-seatFinish,0.,1.)*.36*grazing;
        ` : ''}
        #include <opaque_fragment>
      `);
    };
  }

  let revision=0;
  let lastVersion = -1, lastCapture = -Infinity, lastStep = -Infinity;
  function update(texture: THREE.Texture|null, scale: THREE.Vector3, now: number,
    gain: number, prefs: LightSettings, lowLoad: boolean, houseLevel = 0, hdr?:HdrPatches) {
    const economy = lowLoad || prefs.quality === '节能';
    surface.roomFloor.value = .20 * (prefs.ambient / 100) ** 2 * gain;
    // Lit rooms attenuate screen gain to 8%. Retain the near-screen
    // reflection in that state, with no extra light in a dark auditorium.
    surface.houseMix.value = houseLevel;
    surface.apronLight.value = 48 * houseLevel ** 8;
    surface.people.value = Number(prefs.people);
    surface.glints.value = Number(prefs.highlights);
    const reflect=prefs.highlights && !prefs.reduceFlashes && !economy;
    const indirect=!economy;
    const modeChanged=surface.indirect.value!==indirect || surface.reflectFilm.value!==reflect ||
      filter.gentle.value!==prefs.reduceFlashes;
    surface.reflectFilm.value=reflect;
    surface.indirect.value=indirect;
    if (!texture || !prefs.enabled || prefs.strength === 0 || gain <= .001) {
      if(surface.screenGain.value!==0)revision++;
      surface.screenGain.value = 0;
      input.picture.value = null;
      lastStep = -Infinity;
      return;
    }
    surface.screenGain.value = gain * prefs.strength / 50;
    const reset = input.picture.value !== texture;
    const version=hdr?.revision??texture.version;
    const dt = (now-lastStep)/1000;
    const {offset,repeat} = texture;
    const crop = input.crop.value;
    const changed = reset || hdr!==lastHdr || lastVersion !== version || crop.x !== offset.x || crop.y !== offset.y ||
      crop.z !== repeat.x || crop.w !== repeat.y || input.size.value.x !== scale.x || input.size.value.y !== scale.y;
    // A new frame wins over a smoothing tick. In particular a 144Hz display
    // must not quantize 60Hz flashes down to every third refresh.
    if (!reset && !modeChanged && dt < (economy ? .080 : changed ? .008 : .016)) return;
    if (!changed && !modeChanged && now-lastCapture > (prefs.reduceFlashes ? 2000 : 950)) return;
    const previous = renderer.getRenderTarget();
    try {
      if (changed) {
        input.picture.value = texture;
        input.decodeSRGB.value = decodeScreenSRGB(texture);
        crop.set(offset.x, offset.y, repeat.x, repeat.y);
        input.size.value.set(scale.x,scale.y);
        if(hdr){
          if(!hdrTexture){
            hdrTexture=new THREE.DataTexture(new Uint8Array(cols*rows*4),cols,rows);
            hdrTexture.minFilter=hdrTexture.magFilter=THREE.LinearFilter;
          }
          (hdrTexture.image.data as Uint8Array).set(hdr.data);
          hdrTexture.needsUpdate=true;
          filter.patches.value=hdrTexture;
        }else{
          renderer.setRenderTarget(patches);
          renderer.render(capture,ortho);
          filter.patches.value=patches.texture;
        }
        lastHdr=hdr;
        lastVersion = version;
        lastCapture = now;
      }
      filter.elapsed.value = Math.min(.15,dt);
      if(modeChanged)lastCapture=now;
      filter.reset.value = reset;
      filter.gentle.value = prefs.reduceFlashes;
      filter.flash.value = prefs.reduceFlashes || economy ? 0 : prefs.flash / 100;
      filter.history.value = front.texture;
      renderer.setRenderTarget(back);
      renderer.render(integrate,ortho);
      surface.screenField.value = back.texture;
      const old = front; front = back; back = old;
      revision++;
      lastStep = now;
    } finally {
      renderer.setRenderTarget(previous);
    }
  }

  return { bind, update, get revision(){return revision},
    setSeatEye(eye:THREE.Vector3,eyeHeight:number,seat?:readonly [number,number,number]){
      const active=surface.occupiedSeat.value;
      const y=eye.y-eyeHeight;
      // Follow the moving eye rather than the selected seat. Turning in
      // place never changes the hinge, projection or lighting revision.
      const leaving=active.y!==-100;
      const retain=leaving && (eye.x-active.x)**2+(y-active.y)**2+(eye.z-active.z)**2<.72**2;
      if(!retain){
        if(seat && (eye.x-seat[0])**2+(y-seat[1])**2+(eye.z-seat[2])**2<.48**2){
          active.set(seat[0],seat[1],seat[2]);
        }else if(leaving)active.set(0,-100,0);
        else return false;
      }
      const distanceSq=(eye.x-active.x)**2+(y-active.y)**2+(eye.z-active.z)**2;
      const angle=Math.PI/15*(1-THREE.MathUtils.smoothstep(distanceSq,.25**2,.48**2));
      const tilt=surface.backTilt.value;
      const sine=Math.sin(angle);
      if(!retain || tilt.elements[5]!==sine){
        const cosine=Math.cos(angle);
        tilt.set(1,0,0, 0,cosine,-sine, 0,sine,cosine);
        revision++;
      }
      return active.y!==-100;
    },
    projector:{screenPatches:surface.screenPatches,patchExtent:surface.patchExtent,screenGain:surface.screenGain},
    setSeats(proxy:THREE.BufferGeometry,seats:THREE.InstancedMesh[]){
      if(!proxy.index)return;
      const transforms=seats.flatMap(mesh=>Array.from({length:mesh.count},(_,i)=>{
        const matrix=new THREE.Matrix4();
        mesh.getMatrixAt(i,matrix);
        return matrix.elements;
      }));
      weights.set(seatTransfer(proxy.attributes.position.array,proxy.index.array,transforms),width*roomRows*cols*rows);
      coefficients.needsUpdate=true;
      surface.seatField.value=true;
    },
    updateHall(enabled:boolean,dt:number){
      if(hall?.update(enabled && renderer.capabilities.maxTextureSize>=2048,dt))revision++;
    },
    dispose() {
    hdrTexture?.dispose();
    hall?.dispose();
    coefficients.dispose(); panel.dispose(); patches.dispose(); front.dispose(); back.dispose();
    capture.material.dispose(); integrate.material.dispose();
  }};
}
export type ScreenLight = ReturnType<typeof createScreenLight>;
