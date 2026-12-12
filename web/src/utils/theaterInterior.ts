import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getSeatPosition3D } from '../types';
import {
  carpetSurface, ceilingSurface, hallNumberSurface, idleSurface, numberSurface, speakerSurface, wallSurface,
} from './theaterSurfaces';

const HALF_WIDTH = 7.4;
const HALF_TURN = Math.PI / 2;
const SEAT_COUNT = 21;

function tint(geometry: THREE.BufferGeometry,
  sample: (position: THREE.Vector3, normal: THREE.Vector3, color: THREE.Color) => void) {
  const { position, normal } = geometry.attributes;
  const p = new THREE.Vector3(), n = new THREE.Vector3(), color = new THREE.Color();
  const colors = new THREE.BufferAttribute(new Float32Array(position.count * 3), 3);
  for (let i = 0; i < position.count; i++) {
    sample(p.fromBufferAttribute(position, i), n.fromBufferAttribute(normal, i), color);
    colors.setXYZ(i, color.r, color.g, color.b);
  }
  geometry.setAttribute('color', colors);
  return geometry;
}

// A single shared upholstered chair, including piping, plinth and armrests.
// Vertex shading keeps the small edge highlights without a real-time shadow pass.
function chairs(root: THREE.Group) {
  const parts: THREE.BufferGeometry[] = [];
  const trim = new THREE.Color('#d88a54'), rim = new THREE.Color('#718ee2');
  const highlight = new THREE.Color();
  function part(w: number, h: number, d: number, radius: number, x: number, y: number, z: number,
    base: string, lean = 0, detail = 1) {
    const shape = new RoundedBoxGeometry(w, h, d, detail, radius);
    const paint = new THREE.Color(base);
    tint(shape, (p, n, color) => {
      const t = p.y / h + 0.5;
      color.copy(paint).multiplyScalar((0.22 + t * 0.78) * (0.78 + n.y * 0.27 - n.x * 0.12));
      if (n.y > 0) {
        color.add(highlight.copy(trim).multiplyScalar(n.y * Math.max(0, -n.x + n.z * 0.3) * 0.34));
        color.add(highlight.copy(rim).multiplyScalar(n.y * Math.max(0, -n.z + n.x * 0.32) * 0.38));
      }
    });
    parts.push(shape.rotateX(lean).translate(x, y, z));
  }
  part(0.84, 0.21, 0.76, 0.05, 0, -0.195, 0.015, '#18141c');
  part(0.91, 0.19, 0.78, 0.085, 0, -0.092, -0.046, '#812032');
  part(0.977, 1.015, 0.298, 0.145, 0, 0.208, 0.356, '#741624', 0.085, 3);
  part(0.912, 0.946, 0.187, 0.091, 0, 0.2, 0.426, '#601220', 0.085, 2);
  part(0.839, 0.264, 0.137, 0.067, 0, 0.532, 0.241, '#8d1c2c', 0.085, 2);
  for (const side of [-1, 1]) {
    part(0.168, 0.447, 0.815, 0.048, side * 0.526, -0.074, -0.018, '#252431');
    part(0.18, 0.08, 0.819, 0.036, side * 0.526, 0.151, -0.018, '#383342');
  }
  const body = new THREE.InstancedMesh(mergeGeometries(parts),
    new THREE.MeshLambertMaterial({ vertexColors: true }), SEAT_COUNT);
  const transform = new THREE.Matrix4();
  const plates: THREE.BufferGeometry[] = [];
  for (let i = 0; i < SEAT_COUNT; i++) {
    const [x, y, z] = getSeatPosition3D(i + 1);
    body.setMatrixAt(i, transform.makeTranslation(x, y, z));
    const plate = new THREE.PlaneGeometry(0.247, 0.123);
    const uv = plate.attributes.uv;
    for (let k = 0; k < uv.count; k++) {
      uv.setXY(k, (i % 7 + uv.getX(k)) / 7, (2 - Math.floor(i / 7) + uv.getY(k)) / 3);
    }
    plates.push(plate.rotateX(0.085).translate(x, y + 0.49, z + 0.552));
  }
  const numbers = new THREE.MeshBasicMaterial({ map: numberSurface(), alphaTest: 0.5 });
  root.add(body, new THREE.Mesh(mergeGeometries(plates), numbers));
  return { seats: body, numbers };
}

function velvet() {
  const cloth = new THREE.PlaneGeometry(1, 5.95, 144, 8);
  const positions = cloth.attributes.position;
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i), y = positions.getY(i);
    const phase = x * Math.PI * 24 + 0.08 * Math.sin(y * 1.3 + x * 10);
    positions.setZ(i, 0.085 * Math.sin(phase) + 0.015 * Math.sin(phase * 2));
  }
  cloth.computeVertexNormals();
  const red = new THREE.Color('#771320');
  return tint(cloth, (p, n, c) => {
    const depth = 0.5 + p.z * 5;
    const falloff = 1 - 0.8 * (p.y / 3) ** 2;
    c.copy(red).multiplyScalar((0.19 + depth * 0.64 + n.x * 0.105) * falloff);
  });
}

function standbyMaterial() {
  // Only the idle screen runs this shader. No canvas updates, video sampling or extra render pass.
  return new THREE.ShaderMaterial({
    uniforms: { poster: { value: idleSurface() }, seconds: { value: 0 } },
    vertexShader: `
      varying vec2 tex;
      void main() {
        tex = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      varying vec2 tex;
      uniform sampler2D poster;
      uniform float seconds;
      void main() {
        vec2 p = (tex - vec2(.519, .484)) * vec2(1.77778, 1.);
        float edge = smoothstep(.24, .43, length(p));
        float a = edge * .057 * sin(seconds * .37);
        vec2 rotated = mat2(cos(a), sin(a), -sin(a), cos(a)) * p;
        float fade = 1. - smoothstep(.45, .5, max(abs(tex.x - .5), abs(tex.y - .5)));
        vec2 uv = tex + fade * (rotated - p) / vec2(1.77778, 1.);
        vec3 rgb = texture2D(poster, uv).rgb;
        gl_FragColor = vec4(rgb * (1. + edge * .23 * sin(seconds * 1.4 + 14. * p.x)), 1.);
        #include <colorspace_fragment>
      }`,
  });
}

// Use the existing black backing, depth-tested after the picture. Only uncovered
// edges need shading. No video sampler, blur buffer or additional render pass.
type ScreenTints = { left: THREE.Color; center: THREE.Color; right: THREE.Color };

function screenBacking(tints: ScreenTints) {
  return new THREE.ShaderMaterial({
    uniforms: {
      halfSize: { value: new THREE.Vector2(4.8, 2.7) },
      spill: { value: 0 },
      tintLeft: { value: tints.left },
      tintCenter: { value: tints.center },
      tintRight: { value: tints.right },
    },
    vertexShader: `
      varying vec2 p;
      void main() {
        p = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      varying vec2 p;
      uniform vec2 halfSize;
      uniform float spill;
      uniform vec3 tintLeft, tintCenter, tintRight;
      void main() {
        vec2 edge = max(abs(p) - halfSize, 0.);
        float fade = 1. - smoothstep(.0, 1.65, dot(edge, edge));
        float across = smoothstep(.0, halfSize.x, abs(p.x));
        vec3 tint = mix(tintCenter, p.x < 0. ? tintLeft : tintRight, across);
        float rim = 1. - smoothstep(2.76, 3.28, abs(p.y));
        gl_FragColor = vec4(tint * (spill * fade * rim), 1.);
        #include <colorspace_fragment>
      }`,
  });
}

export function createTheaterInterior(scene: THREE.Scene, tints: ScreenTints) {
  const root = new THREE.Group();
  scene.add(root);
  const plane = (w: number, h: number, mat: THREE.Material, x: number, y: number, z: number,
    yaw = 0, pitch = 0) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.position.set(x, y, z);
    mesh.rotation.set(pitch, yaw, 0);
    root.add(mesh);
    return mesh;
  };
  // Unlit trim doesn't respond to scene lights. Keep the original colour as the lights-on endpoint.
  const trim: { color: THREE.Color; lit: THREE.Color; dim: number }[] = [];
  const box = (w: number, h: number, d: number, color: string, x: number, y: number, z: number, dim = 0.28) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ color }));
    trim.push({ color: mesh.material.color, lit: mesh.material.color.clone(), dim });
    mesh.position.set(x, y, z);
    root.add(mesh);
  };

  const wall = new THREE.MeshLambertMaterial({ map: wallSurface() });
  const ceiling = new THREE.MeshBasicMaterial({ map: ceilingSurface() });
  const surround = new THREE.MeshBasicMaterial({ map: speakerSurface() });
  const hallNumber = new THREE.MeshBasicMaterial({ map: hallNumberSurface(), transparent: true, depthWrite: false });
  for (const side of [-1, 1]) {
    plane(15.7, 6.84, wall, side * HALF_WIDTH, 3.12, -1.35, -side * HALF_TURN);
    plane(1.22, 1.22, hallNumber, side * 7.39, 3.22, 2.575, -side * HALF_TURN);
    // Only the side surrounds have visible cabinets. Audio positions are independent of scenery.
    plane(0.58, 1.015, surround, side * 7.38, 3.06, 0.2, -side * HALF_TURN);
  }
  plane(14.8, 6.84, wall, 0, 3.12, 6.5, Math.PI);
  plane(14.8, 15.7, ceiling, 0, 6.54, -1.35, 0, HALF_TURN);
  box(14.8, 6.84, 0.1, '#10101a', 0, 3.12, -9.16);
  box(14.8, 0.046, 0.08, '#ffc282', 0, 6.503, -9.04, 0.008);
  const backing = screenBacking(tints);
  plane(12.8, 6.56, backing, 0, 3.05, -8.82).renderOrder = 1;
  box(14.8, 0.412, 1.04, '#10121a', 0, -0.056, -8.68);
  box(14.78, 0.038, 0.1, '#efaa70', 0, -0.281, -8.23, 0.012);

  const floor = new THREE.MeshLambertMaterial({ map: carpetSurface(false) });
  const carpet = new THREE.MeshLambertMaterial({ map: carpetSurface(true) });
  plane(14.8, 5.5, floor, 0, -0.3, -5.625, 0, -HALF_TURN);
  for (let row = 0; row < 3; row++) {
    const [, y, z] = getSeatPosition3D(row * 7 + 1);
    plane(14.8, 2.15, carpet, 0, y - 0.3, z, 0, -HALF_TURN);
    if (row > 0) box(14.8, 0.58, 2.15, '#15121c', 0, y - 0.591, z);
  }
  box(14.8, 1.16, 2.93, '#191721', 0, 0.28, 5.04);

  const { seats, numbers } = chairs(root);
  const left = new THREE.Mesh(velvet(), new THREE.MeshLambertMaterial({ vertexColors: true }));
  const right = left.clone();
  root.add(left, right);
  const idle = standbyMaterial();
  let opening = 0.45;

  return {
    seats, idle,
    update(open: boolean, light: number, projection: number, scale: THREE.Vector3, dt: number, now: number) {
      opening = THREE.MathUtils.damp(opening, open ? 1 : 0, 4.2, dt);
      const width = HALF_WIDTH + 0.005 - opening * 4.905;
      left.scale.x = right.scale.x = width;
      left.position.set(-HALF_WIDTH + width / 2, 3.14, -8.56);
      right.position.set(-left.position.x, 3.14, -8.56);
      const standby = 1 - projection;
      const blackout = projection * (1 - light);
      backing.uniforms.halfSize.value.set(4.8 * scale.x, 2.7 * scale.y);
      backing.uniforms.spill.value = 0.022 * blackout;
      wall.color.setScalar(THREE.MathUtils.lerp(0.36 * standby, 2.58, light));
      ceiling.color.setScalar(THREE.MathUtils.lerp(0.018 * standby, 2, light));
      hallNumber.color.setScalar(THREE.MathUtils.lerp(0.055 * standby, 1, light));
      numbers.color.setScalar(THREE.MathUtils.lerp(0.1 - 0.094 * projection, 1, light));
      surround.color.setScalar(THREE.MathUtils.lerp(0.13 * standby, 1, light));
      floor.color.setScalar(1).lerp(tints.center, blackout);
      left.material.color.setScalar(1 - 0.18 * blackout);
      for (const { color, lit, dim } of trim) {
        color.copy(lit).multiplyScalar(THREE.MathUtils.lerp(dim * standby, 1, light));
      }
      idle.uniforms.seconds.value = now * 0.001;
    },
    dispose() {
      scene.remove(root);
      const materials = new Set<THREE.MeshBasicMaterial | THREE.MeshLambertMaterial | THREE.ShaderMaterial>();
      const geometries = new Set<THREE.BufferGeometry>();
      root.traverse(node => {
        if (!(node instanceof THREE.Mesh)) return;
        geometries.add(node.geometry);
        materials.add(node.material);
      });
      seats.dispose();
      geometries.forEach(geo => geo.dispose());
      materials.forEach(mat => { if ('map' in mat) mat.map?.dispose(); mat.dispose(); });
      idle.uniforms.poster.value.dispose();
      idle.dispose();
    },
  };
}
