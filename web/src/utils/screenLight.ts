import * as THREE from 'three';
import type { LightSettings } from '../hooks/useScreenLight';
import { decodeScreenSRGB } from './cinemaVideoTexture';
import { bakeScreenTransfer, cols, rows, width, height, layers } from './screenTransport';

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
  uniform bool reset, gentle;
  void main() {
    ivec2 cell = ivec2(gl_FragCoord.xy);
    int probe = cell.y * ${width} + cell.x;
    vec3 light = vec3(0.);
    float area = 0.;
    for (int y=0; y<${rows}; y++) for (int x=0; x<${cols}; x++) {
      float w = texelFetch(weights,ivec2(y*${cols}+x,probe),0).r;
      vec3 c = texelFetch(patches,ivec2(x,y),0).rgb;
      light += c*c * (w*w/16.);
      area += w*w/16.;
    }
    float level = dot(light, vec3(.2126,.7152,.0722)) / max(.01, area);
    vec4 last = texelFetch(history,cell,0);
    float base = reset ? level : mix(last.a,level,1.-exp(-elapsed*5.));
    float peak = smoothstep(.09,.48,level-base)*smoothstep(.12,.42,level)*flash;
    vec3 target = light * (1.+peak*.65);
    vec3 prior = last.rgb*last.rgb;
    float speed = gentle ? 3. : (level < base ? 15. : 10.);
    float blend = mix(1.-exp(-elapsed*speed),1.,peak);
    // Store gamma-compressed energy, snapping through the last quantization step.
    vec3 result = sqrt(mix(prior,target,blend));
    vec3 end = sqrt(target);
    result = mix(result,end,lessThan(abs(end-last.rgb),vec3(.0021/max(.001,blend))));
    gl_FragColor = vec4(reset ? sqrt(light) : result, base);
  }
`;

type Receiver = 'wall' | 'ceiling' | 'floor' | 'tier' | 'seat' | 'person' | 'curtain' | 'plate' | 'border' | 'stage' | 'step';
const response: Record<Receiver,string> = {
  // Original maps contain painted lamp glows. Limit their contribution so a
  // flash reveals the acoustic panels, without turning on the fixtures.
  wall: 'min(vec3(.18),.022 + .72 * sqrt(texel))',
  ceiling: 'min(vec3(.11),.012 + .43 * sqrt(texel))',
  floor: 'min(vec3(.16),.014 + .59 * sqrt(texel))',
  tier: 'min(vec3(.09),.42 * sqrt(texel))',
  stage: 'vec3(.012 + .027 * screenSheen)',
  step: 'vec3(.045 + .025 * screenSheen)',
  seat: 'diffuseColor.rgb * screenFacing + vec3(screenSheen * .10 * glints)',
  person: '(diffuseColor.rgb * screenFacing + vec3(screenSheen * .045 * glints)) * people',
  plate: 'texel * (.035 + .10 * glints * screenSheen)',
  curtain: 'diffuseColor.rgb * (1.6 + screenSheen)',
  border: 'vec3(.029)',
};

function receiverVertex(kind: Receiver) {
  switch (kind) {
    case 'wall': return `
      bool rear = abs(normalize(mat3(modelMatrix)*normal).z) > .5;
      float layer = rear ? 2. : (p.x<0. ? 0. : 1.);
      vec2 coords = vec2(rear ? p.x/14.8+.5 : (p.z+9.2)/15.7, (p.y+.3)/6.84);`;
    case 'ceiling':
    case 'floor': return `
      float layer = ${kind === 'ceiling' ? '4.' : '3.'};
      vec2 coords = vec2(p.x/14.8+.5,(p.z+9.2)/15.7);`;
    case 'tier': return `
      float layer = 7.;
      vec2 coords = vec2(p.x/14.8+.5,(p.z+2.875)/6.45);`;
    case 'border':
    case 'stage':
    case 'curtain': return `
      float layer = 6.;
      vec2 coords = vec2(p.x/14.8+.5,(p.y+.3)/6.84);
      screenSheen = max(0.,${kind === 'stage' ? 'normal.y' : 'normal.z'});`;
    case 'step':
    case 'plate': return `
      float layer = 5.;
      vec2 coords = vec2(p.x/14.8+.5,(p.z+3.)/7.);
      screenSheen = ${kind === 'step' ? 'max(0.,normal.y)' : 'pow(abs(normalize(cameraPosition-p).z),8.)'};`;
    default: return `
      float layer = 5.;
      vec2 coords = vec2(p.x/14.8+.5,(p.z+3.)/7.);
      vec3 n = normalize(vec3(dot(viewMatrix[0].xyz,transformedNormal),
                              dot(viewMatrix[1].xyz,transformedNormal),
                              dot(viewMatrix[2].xyz,transformedNormal)));
      vec3 l = normalize(vec3(0.,3.05,-8.8)-p);
      float facing = dot(n,l);
      screenFacing = .048 + .90 * max(0.,facing+.14);
      float edge = 1.-abs(dot(n,normalize(cameraPosition-p)));
      screenSheen = smoothstep(-.32,.34,facing)*edge*edge;
      ${kind === 'seat' ? 'screenFacing *= smoothstep(-.33,.28,position.y);' : ''}`;
  }
}

export function createScreenLight(renderer: THREE.WebGLRenderer) {
  const coefficients = new THREE.DataTexture(bakeScreenTransfer(), cols*rows, width*height*layers.length, THREE.RedFormat);
  coefficients.needsUpdate = true;
  const patches = new THREE.WebGLRenderTarget(cols,rows,{depthBuffer:false});
  let front = new THREE.WebGLRenderTarget(width,height*layers.length,{depthBuffer:false});
  let back = front.clone();
  const panel = new THREE.PlaneGeometry(2,2);
  const ortho = new THREE.OrthographicCamera(-1,1,1,-1,0,1);
  const input = {
    picture: {value:null as THREE.Texture|null}, crop: {value:new THREE.Vector4()},
    size: {value:new THREE.Vector2()}, decodeSRGB: {value:false},
  };
  const filter = {
    patches:{value:patches.texture}, weights:{value:coefficients}, history:{value:back.texture},
    elapsed:{value:0}, flash:{value:0}, reset:{value:true}, gentle:{value:false},
  };
  const surface = {
    screenField:{value:null as THREE.Texture|null}, screenGain:{value:0}, people:{value:1}, glints:{value:1},
    roomFloor:{value:0},
  };
  const pass = (fragmentShader:string, uniforms:Record<string,THREE.IUniform>) => {
    const mesh = new THREE.Mesh(panel,new THREE.ShaderMaterial({
      vertexShader,fragmentShader,uniforms,depthWrite:false,depthTest:false,
    }));
    mesh.frustumCulled = false;
    return mesh;
  };
  const capture = pass(downsample,input), integrate = pass(transport,filter);

  function bind(material: THREE.Material, kind: Receiver) {
    material.customProgramCacheKey = () => 'cinema-light-' + kind;
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms,surface);
      const varying = 'varying vec2 screenUV; varying float screenFacing, screenSheen;\n';
      shader.vertexShader = varying + shader.vertexShader.replace('#include <project_vertex>', `
        #include <project_vertex>
        {
          vec4 pos = vec4(transformed,1.);
          #ifdef USE_INSTANCING
            pos = instanceMatrix * pos;
          #endif
          vec3 p = (modelMatrix*pos).xyz;
          screenSheen = 0.;
          screenFacing = 1.;
          ${receiverVertex(kind)}
          screenUV = (.5 + vec2(0.,layer*${height}.) + clamp(coords,0.,1.)*vec2(${width-1}.,${height-1}.))
                    / vec2(${width}.,${height*layers.length}.);
        }
      `);
      shader.fragmentShader = varying + `
        uniform sampler2D screenField;
        uniform float screenGain, people, glints, roomFloor;
      ` + shader.fragmentShader.replace('#include <opaque_fragment>', `
        ${kind === 'wall' || kind === 'ceiling' ? 'outgoingLight += roomFloor * min(vec3(.10),sqrt(sampledDiffuseColor.rgb));' : ''}
        if (screenGain > 0.) {
          vec3 incoming = texture2D(screenField,screenUV).rgb;
          #ifdef USE_MAP
            vec3 texel = sampledDiffuseColor.rgb;
          #endif
          outgoingLight += incoming*incoming * screenGain * (${response[kind]});
        }
        #include <opaque_fragment>
      `);
    };
  }

  let lastVersion = -1, lastCapture = -Infinity, lastStep = -Infinity;
  function update(texture: THREE.Texture|null, scale: THREE.Vector3, now: number,
    gain: number, prefs: LightSettings, lowLoad: boolean) {
    const economy = lowLoad || prefs.quality === '节能';
    surface.roomFloor.value = .20 * (prefs.ambient / 100) ** 2 * gain;
    surface.people.value = Number(prefs.people);
    surface.glints.value = Number(prefs.highlights);
    if (!texture || !prefs.enabled || prefs.strength === 0 || gain <= .001) {
      surface.screenGain.value = 0;
      input.picture.value = null;
      lastStep = -Infinity;
      return;
    }
    surface.screenGain.value = gain * prefs.strength / 50;
    const reset = input.picture.value !== texture;
    const dt = (now-lastStep)/1000;
    const {offset,repeat} = texture;
    const crop = input.crop.value;
    const changed = reset || lastVersion !== texture.version || crop.x !== offset.x || crop.y !== offset.y ||
      crop.z !== repeat.x || crop.w !== repeat.y || input.size.value.x !== scale.x || input.size.value.y !== scale.y;
    // A new frame wins over a smoothing tick. In particular a 144Hz display
    // must not quantize 60Hz flashes down to every third refresh.
    if (!reset && dt < (economy ? .080 : changed ? .008 : .016)) return;
    if (!changed && now-lastCapture > (prefs.reduceFlashes ? 2000 : 950)) return;
    const previous = renderer.getRenderTarget();
    try {
      if (changed) {
        input.picture.value = texture;
        input.decodeSRGB.value = decodeScreenSRGB(texture);
        crop.set(offset.x, offset.y, repeat.x, repeat.y);
        input.size.value.set(scale.x,scale.y);
        renderer.setRenderTarget(patches);
        renderer.render(capture,ortho);
        lastVersion = texture.version;
        lastCapture = now;
      }
      filter.elapsed.value = Math.min(.15,dt);
      filter.reset.value = reset;
      filter.gentle.value = prefs.reduceFlashes;
      filter.flash.value = prefs.reduceFlashes || economy ? 0 : prefs.flash / 100;
      filter.history.value = front.texture;
      renderer.setRenderTarget(back);
      renderer.render(integrate,ortho);
      surface.screenField.value = back.texture;
      const old = front; front = back; back = old;
      lastStep = now;
    } finally {
      renderer.setRenderTarget(previous);
    }
  }

  return { bind, update, dispose() {
    coefficients.dispose(); panel.dispose(); patches.dispose(); front.dispose(); back.dispose();
    capture.material.dispose(); integrate.material.dispose();
  }};
}
export type ScreenLight = ReturnType<typeof createScreenLight>;
