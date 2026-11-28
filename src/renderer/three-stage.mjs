import * as THREE from 'three';

let renderer = null;
let scene = null;
let camera = null;
let animId = null;
let t = 0;
let resizeObs = null;
let mountedEl = null;

const tmpColor = new THREE.Color();
const tmpObj = new THREE.Object3D();
const SUN_DIR = new THREE.Vector3(0.45, 0.82, 0.28).normalize();

// Theme switch: change ACTIVE_THEME to 'green' to revert to the original creek palette.
let ACTIVE_THEME = 'purple'; // 'purple' | 'green'
const THEMES = {
  green: {
    fog: 0x091413, fogDensity: 0.048,
    hemiSky: 0xcfe6d5, hemiGround: 0x16231d, hemi: 0.62,
    sun: 0xffddb8, sunIntensity: 1.55, rim: 0x8ec9ff, rimIntensity: 0.22,
    fill: 0x84c9a0, fillIntensity: 0.35, warm: 0xffc489, warmIntensity: 0.28,
    waterDeep: '#0d332f', waterShallow: '#5ea487', waterGlow: '#ffe0b0', waterFog: '#081211',
    bankHue: 0.33, bankSat: 0.18, bankLit: 0.13,
    grassHue: 0.29, grassSat: 0.38, grassLit: 0.42,
    fern: 0x4f7f4f, bush: 0x5f8f56, treeCanopy: 0x6e8f5a, trunk: 0x4e3b2d,
    leafHue: 0.07, leafSat: 0.72, firefly: 0xffe7b3, glow: 0xffdca8,
    stoneHue: 0.08,
  },
  purple: {
    fog: 0x090812, fogDensity: 0.052,
    hemiSky: 0xd8d2ff, hemiGround: 0x120f1d, hemi: 0.58,
    sun: 0xd8ccff, sunIntensity: 1.35, rim: 0x8d7bff, rimIntensity: 0.28,
    fill: 0x8b7cf6, fillIntensity: 0.32, warm: 0xb7a6ff, warmIntensity: 0.18,
    waterDeep: '#17132a', waterShallow: '#4a3f7a', waterGlow: '#d8ccff', waterFog: '#090812',
    bankHue: 0.74, bankSat: 0.14, bankLit: 0.12,
    grassHue: 0.73, grassSat: 0.22, grassLit: 0.34,
    fern: 0x4b4270, bush: 0x5a4f86, treeCanopy: 0x665b93, trunk: 0x2e2940,
    leafHue: 0.76, leafSat: 0.35, firefly: 0xd9d0ff, glow: 0xcbbcff,
    stoneHue: 0.72,
  },
};
let THEME = THEMES[ACTIVE_THEME] || THEMES.green;
export function setThreeTheme(name) {
  if (!THEMES[name]) return;
  if (ACTIVE_THEME === name && mountedEl) return;
  ACTIVE_THEME = name;
  THEME = THEMES[name];
  if (mountedEl) { const el = mountedEl; unmountThree(); mountThree(el); }
}

function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
function lerp(a, b, k) { return a + (b - a) * k; }
function smoothstep(e0, e1, x) { const k = clamp((x - e0) / (e1 - e0 || 1), 0, 1); return k * k * (3 - 2 * k); }
function hash2(x, y) { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123; return s - Math.floor(s); }
function noise2(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const a = hash2(ix, iy), b = hash2(ix + 1, iy), c = hash2(ix, iy + 1), d = hash2(ix + 1, iy + 1);
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}
function fbm(x, y) { let v = 0, amp = 0.55, f = 1; for (let i = 0; i < 5; i++) { v += amp * noise2(x * f, y * f); f *= 2.03; amp *= 0.52; } return v; }
function windAt(x, z, time) {
  const gust = 0.45 + 0.55 * noise2(time * 0.07, 1.7);
  const swirl = noise2(x * 0.08 + time * 0.05, z * 0.08 - time * 0.03) - 0.5;
  return { x: (0.22 + gust * 0.55) + swirl * 0.25, z: 0.03 + swirl * 0.18, gust };
}

function makeWater() {
  const geo = new THREE.PlaneGeometry(22, 22, 180, 180);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: true,
    uniforms: {
      uTime: { value: 0 }, uSun: { value: SUN_DIR.clone() },
      uDeep: { value: new THREE.Color(THEME.waterDeep) }, uShallow: { value: new THREE.Color(THEME.waterShallow) },
      uGlow: { value: new THREE.Color(THEME.waterGlow) }, uFog: { value: new THREE.Color(THEME.waterFog) },
      uFlow: { value: new THREE.Vector2(0.18, 0.0) },
    },
    vertexShader: `
      uniform float uTime; uniform vec2 uFlow;
      varying vec3 vWorld; varying vec3 vNormal; varying float vWave; varying vec2 vUvW;
      float h(vec2 p){ vec2 f=p-uFlow*uTime*0.35; float w1=sin(f.x*0.95+uTime*0.55)*0.055; float w2=cos(f.y*1.25-uTime*0.42)*0.045; float w3=sin((f.x*0.7+f.y*0.9)+uTime*0.35)*0.035; float r=sin(length(p*0.55)*2.8-uTime*1.1)*0.018; float micro=sin(f.x*4.2+uTime*0.9)*cos(f.y*3.6-uTime*0.7)*0.008; return w1+w2+w3+r+micro; }
      void main(){ vec3 pos=position; float y=h(pos.xz); pos.y+=y; float eps=0.07; float hx=h(pos.xz+vec2(eps,0.0))-h(pos.xz-vec2(eps,0.0)); float hz=h(pos.xz+vec2(0.0,eps))-h(pos.xz-vec2(0.0,eps)); vec3 n=normalize(vec3(-hx,2.0*eps,-hz)); vNormal=normalMatrix*n; vec4 wp=modelMatrix*vec4(pos,1.0); vWorld=wp.xyz; vWave=y; vUvW=pos.xz; gl_Position=projectionMatrix*viewMatrix*wp; }
    `,
    fragmentShader: `
      uniform float uTime; uniform vec3 uSun,uDeep,uShallow,uGlow,uFog;
      varying vec3 vWorld; varying vec3 vNormal; varying float vWave; varying vec2 vUvW;
      void main(){ vec3 N=normalize(vNormal); vec3 V=normalize(cameraPosition-vWorld); vec3 L=normalize(uSun); float ndl=clamp(dot(N,L),0.0,1.0); float fres=pow(1.0-clamp(dot(N,V),0.0,1.0),4.0); vec3 H=normalize(L+V); float spec=pow(clamp(dot(N,H),0.0,1.0),180.0); float spec2=pow(clamp(dot(N,H),0.0,1.0),28.0); float depth=smoothstep(-0.1,0.16,vWave); vec3 col=mix(uDeep,uShallow,depth); float c1=sin(vUvW.x*3.2+uTime*0.7+sin(vUvW.y*2.1-uTime*0.4)); float c2=cos(vUvW.y*3.7-uTime*0.6+cos(vUvW.x*1.8+uTime*0.5)); float caust=smoothstep(1.2,1.85,c1+c2)*0.08; col+=caust*mix(uShallow,uGlow,0.35); col+=ndl*vec3(0.07,0.08,0.11); col+=spec*uGlow*2.0; col+=spec2*uGlow*0.12; vec3 refl=mix(uDeep*1.4, uGlow*0.35, clamp(N.y*0.5+0.5,0.0,1.0)); col=mix(col,refl,fres*0.45); float bank=smoothstep(1.4,3.8,abs(vUvW.y)); col*=mix(0.86,1.0,1.0-bank*0.35); float dist=length(vWorld.xz); float fog=smoothstep(2.8,11.5,dist); col=mix(col,uFog,fog*0.58); gl_FragColor=vec4(col,0.94-fog*0.08); }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = -0.58;
  return { mesh, mat, geo };
}

function makeBanks() {
  const group = new THREE.Group();
  const bankMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0, flatShading: true, vertexColors: true });
  const mk = (side) => {
    const g = new THREE.PlaneGeometry(22, 9, 90, 28);
    g.rotateX(-Math.PI / 2);
    const pos = g.attributes.position;
    const col = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      const edge = smoothstep(1.1, 6.8, Math.abs(z));
      const n = fbm(x * 0.32 + side * 2.7, z * 0.32);
      const ridge = smoothstep(0.55, 0.9, n) * 0.35;
      pos.setY(i, -0.62 + edge * (1.0 + n * 1.35 + ridge) + n * 0.06);
      const moist = 1 - smoothstep(1.2, 3.0, Math.abs(z));
      tmpColor.setHSL(THEME.bankHue - moist * 0.03, THEME.bankSat + moist * 0.05, THEME.bankLit + n * 0.08 + moist * 0.02);
      col[i * 3] = tmpColor.r; col[i * 3 + 1] = tmpColor.g; col[i * 3 + 2] = tmpColor.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    pos.needsUpdate = true; g.computeVertexNormals();
    const m = new THREE.Mesh(g, bankMat);
    m.position.z = side * 4.3;
    return m;
  };
  group.add(mk(1), mk(-1));
  return group;
}

function makeStones() {
  const geo = new THREE.IcosahedronGeometry(0.18, 0);
  const mat = new THREE.MeshStandardMaterial({ color: 0x697169, roughness: 0.96, metalness: 0.02, flatShading: true });
  const count = 36;
  const inst = new THREE.InstancedMesh(geo, mat, count);
  for (let i = 0; i < count; i++) {
    const x = (hash2(i, 2.3) - 0.5) * 12;
    const z = (hash2(i, 9.1) - 0.5) * 2.8;
    const s = 0.28 + hash2(i, 4.7) * 1.45;
    tmpObj.position.set(x, -0.56 + s * 0.07, z);
    tmpObj.rotation.set(hash2(i, 1.1) * Math.PI, hash2(i, 1.7) * Math.PI, hash2(i, 1.9) * Math.PI);
    tmpObj.scale.set(s * (0.8 + hash2(i, 2.2) * 0.5), s * (0.55 + hash2(i, 2.8) * 0.5), s);
    tmpObj.updateMatrix(); inst.setMatrixAt(i, tmpObj.matrix);
    tmpColor.setHSL(THEME.stoneHue, 0.05, 0.22 + hash2(i, 7.2) * 0.2);
    inst.setColorAt(i, tmpColor);
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  return inst;
}

function makeBladeGeometry(width, height, segs = 6) {
  const g = new THREE.PlaneGeometry(width, height, 1, segs);
  g.translate(0, height / 2, 0);
  const pos = g.attributes.position;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const tt = clamp(y / height, 0, 1);
    const bend = Math.pow(tt, 2.3) * width * 2.8;
    const taper = 1 - Math.pow(tt, 1.5) * 0.82;
    const curl = Math.sin(tt * Math.PI) * width * 0.18;
    pos.setX(i, pos.getX(i) * taper + bend);
    pos.setZ(i, pos.getZ(i) * (1 - tt * 0.35) + curl);
    tmpColor.setHSL(THEME.grassHue + tt * 0.04, THEME.grassSat * (0.9 + tt * 0.2), 0.12 + tt * 0.3);
    col[i * 3] = tmpColor.r; col[i * 3 + 1] = tmpColor.g; col[i * 3 + 2] = tmpColor.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  pos.needsUpdate = true; g.computeVertexNormals();
  return g;
}

function makeGrass() {
  const microGeo = makeBladeGeometry(0.022, 0.18, 4);
  const shortGeo = makeBladeGeometry(0.032, 0.34, 5);
  const tallGeo = makeBladeGeometry(0.048, 0.72, 6);
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.96, metalness: 0, side: THREE.DoubleSide, vertexColors: true });

  const microCount = 2200, shortCount = 1600, tallCount = 900;
  const micro = new THREE.InstancedMesh(microGeo, mat, microCount);
  const short = new THREE.InstancedMesh(shortGeo, mat, shortCount);
  const tall = new THREE.InstancedMesh(tallGeo, mat, tallCount);

  const place = (inst, count, hMin, hMax, wMin, wMax, zMin, zMax, stiffMin, stiffMax, seedOff) => {
    const seeds = [];
    for (let i = 0; i < count; i++) {
      const side = i < count / 2 ? 1 : -1;
      const clump = Math.floor(i / 5);
      const cx = (hash2(clump, 11.2 + seedOff) - 0.5) * 18;
      const czBase = side * (zMin + hash2(clump, 13.7 + seedOff) * (zMax - zMin));
      const x = cx + (hash2(i, 21.1 + seedOff) - 0.5) * 0.45;
      const z = czBase + (hash2(i, 15.1 + seedOff) - 0.5) * 0.55;
      // keep creek clear
      if (Math.abs(z) < 2.0) { seeds.push(null); continue; }
      const h = hMin + hash2(i, 17.3 + seedOff) * (hMax - hMin);
      const w = wMin + hash2(i, 18.1 + seedOff) * (wMax - wMin);
      const rot = hash2(i, 19.9 + seedOff) * Math.PI * 2;
      tmpObj.position.set(x, -0.58, z);
      tmpObj.rotation.set(0, rot, 0);
      tmpObj.scale.set(w, h, w);
      tmpObj.updateMatrix();
      inst.setMatrixAt(i, tmpObj.matrix);
      const hue = THEME.grassHue + hash2(i, 25.6 + seedOff) * 0.1;
      const sat = THEME.grassSat + hash2(i, 26.1 + seedOff) * 0.18;
      const lit = THEME.grassLit + hash2(i, 23.4 + seedOff) * 0.2;
      tmpColor.setHSL(hue, sat, lit);
      inst.setColorAt(i, tmpColor);
      seeds.push({ x, z, rot, h, w, ph: hash2(i, 29.2 + seedOff) * Math.PI * 2, stiff: stiffMin + hash2(i, 30.1 + seedOff) * (stiffMax - stiffMin), sway: 0, swayVel: 0, swayZ: 0, swayZVel: 0 });
    }
    // fill nulls with hidden instances
    for (let i = 0; i < count; i++) {
      if (!seeds[i]) {
        tmpObj.position.set(0, -10, 0); tmpObj.rotation.set(0,0,0); tmpObj.scale.set(0,0,0); tmpObj.updateMatrix();
        inst.setMatrixAt(i, tmpObj.matrix);
        seeds[i] = { hidden: true };
      }
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.userData.seeds = seeds;
  };

  place(micro, microCount, 0.35, 0.8, 0.5, 1.0, 1.9, 5.8, 0.45, 0.7, 0);
  place(short, shortCount, 0.5, 1.15, 0.65, 1.25, 2.1, 5.7, 0.55, 0.85, 100);
  place(tall, tallCount, 0.6, 1.45, 0.75, 1.4, 2.4, 5.9, 0.7, 1.1, 200);
  return { micro, short, tall };
}

function makeGroundTufts() {
  // Small broad leaf tufts near water edge
  const geo = new THREE.CircleGeometry(0.12, 6);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) { pos.setY(i, pos.getY(i) + hash2(i, 301.1) * 0.03); }
  pos.needsUpdate = true; geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.98, metalness: 0, side: THREE.DoubleSide, vertexColors: true });
  const count = 180;
  const inst = new THREE.InstancedMesh(geo, mat, count);
  const col = new Float32Array(geo.attributes.position.count * 3);
  for (let i = 0; i < geo.attributes.position.count; i++) { tmpColor.setHSL(THEME.grassHue, THEME.grassSat * 0.8, 0.22); col[i*3]=tmpColor.r; col[i*3+1]=tmpColor.g; col[i*3+2]=tmpColor.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const seeds = [];
  for (let i = 0; i < count; i++) {
    const side = i < count / 2 ? 1 : -1;
    const x = (hash2(i, 311.2) - 0.5) * 16;
    const z = side * (2.05 + hash2(i, 313.7) * 1.4);
    const s = 0.5 + hash2(i, 315.3) * 1.2;
    tmpObj.position.set(x, -0.575, z); tmpObj.rotation.set(0, hash2(i, 317.1) * Math.PI * 2, 0); tmpObj.scale.set(s, 1, s); tmpObj.updateMatrix();
    inst.setMatrixAt(i, tmpObj.matrix);
    tmpColor.setHSL(THEME.grassHue + hash2(i, 319.1) * 0.06, THEME.grassSat * 0.7, 0.24 + hash2(i, 319.5) * 0.12);
    inst.setColorAt(i, tmpColor);
    seeds.push({ x, z, ph: hash2(i, 320.2) * Math.PI * 2 });
  }
  inst.instanceMatrix.needsUpdate = true; if (inst.instanceColor) inst.instanceColor.needsUpdate = true; inst.userData.seeds = seeds;
  return inst;
}

function makeFerns() {
  const geo = new THREE.PlaneGeometry(0.42, 0.58, 2, 4);
  geo.translate(0, 0.29, 0);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const tt = clamp(pos.getY(i) / 0.58, 0, 1);
    const side = Math.sign(pos.getX(i) || 1);
    const notch = Math.sin(tt * Math.PI * 4) * 0.015 * (1 - tt);
    pos.setX(i, pos.getX(i) * (1 - tt * 0.62) + Math.pow(tt, 1.7) * 0.14 + notch * side);
    pos.setZ(i, pos.getZ(i) + Math.sin(tt * Math.PI) * 0.02);
  }
  pos.needsUpdate = true; geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0, side: THREE.DoubleSide, vertexColors: true });
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) { const tt = clamp(pos.getY(i) / 0.58, 0, 1); tmpColor.setHSL(THEME.grassHue + 0.02, 0.32, 0.16 + tt * 0.24); col[i*3]=tmpColor.r; col[i*3+1]=tmpColor.g; col[i*3+2]=tmpColor.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const count = 160; const inst = new THREE.InstancedMesh(geo, mat, count); const seeds = [];
  for (let i = 0; i < count; i++) {
    const side = i < count / 2 ? 1 : -1;
    const x = (hash2(i, 71.2) - 0.5) * 16;
    const z = side * (2.35 + hash2(i, 73.7) * 4.0);
    if (Math.abs(z) < 2.0) { tmpObj.position.set(0,-10,0); tmpObj.scale.set(0,0,0); tmpObj.updateMatrix(); inst.setMatrixAt(i,tmpObj.matrix); seeds.push({hidden:true}); continue; }
    const s = 0.55 + hash2(i, 75.3) * 1.25;
    const rot = hash2(i, 77.1) * Math.PI * 2;
    tmpObj.position.set(x, -0.57, z); tmpObj.rotation.set(0.12, rot, 0); tmpObj.scale.set(s, s * (0.75 + hash2(i, 78.2) * 0.55), s); tmpObj.updateMatrix();
    inst.setMatrixAt(i, tmpObj.matrix);
    tmpColor.setHSL(THEME.grassHue + 0.03 + hash2(i, 79.1) * 0.04, 0.3, 0.3 + hash2(i, 79.5) * 0.12);
    inst.setColorAt(i, tmpColor);
    seeds.push({ x, z, rot, s, ph: hash2(i, 80.2) * Math.PI * 2, sway: 0, swayVel: 0 });
  }
  inst.instanceMatrix.needsUpdate = true; if (inst.instanceColor) inst.instanceColor.needsUpdate = true; inst.userData.seeds = seeds;
  return inst;
}

function makeBushes() {
  const leafGeo = new THREE.IcosahedronGeometry(0.3, 1);
  const leafMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.96, metalness: 0, flatShading: true, vertexColors: true });
  const col = new Float32Array(leafGeo.attributes.position.count * 3);
  for (let i=0;i<leafGeo.attributes.position.count;i++){ tmpColor.setHSL(THEME.grassHue+0.01,0.3,0.28); col[i*3]=tmpColor.r; col[i*3+1]=tmpColor.g; col[i*3+2]=tmpColor.b; }
  leafGeo.setAttribute('color', new THREE.BufferAttribute(col,3));
  const count = 44; const inst = new THREE.InstancedMesh(leafGeo, leafMat, count); const seeds = [];
  for (let i = 0; i < count; i++) {
    const side = i < count / 2 ? 1 : -1;
    const x = (hash2(i, 91.1) - 0.5) * 15;
    const z = side * (2.9 + hash2(i, 92.2) * 3.9);
    if (Math.abs(z) < 2.2) { tmpObj.position.set(0,-10,0); tmpObj.scale.set(0,0,0); tmpObj.updateMatrix(); inst.setMatrixAt(i,tmpObj.matrix); seeds.push({hidden:true}); continue; }
    const s = 0.65 + hash2(i, 93.3) * 1.5;
    const y = -0.36 + s * 0.14;
    tmpObj.position.set(x, y, z); tmpObj.rotation.set(hash2(i, 94.1) * 0.35, hash2(i, 94.2) * Math.PI * 2, hash2(i, 94.3) * 0.35);
    tmpObj.scale.set(s * (0.95 + hash2(i, 95.1) * 0.45), s * (0.62 + hash2(i, 95.2) * 0.45), s * (0.95 + hash2(i, 95.3) * 0.45));
    tmpObj.updateMatrix(); inst.setMatrixAt(i, tmpObj.matrix);
    tmpColor.setHSL(THEME.grassHue + hash2(i, 96.1) * 0.07, 0.26 + hash2(i, 96.2) * 0.14, 0.24 + hash2(i, 96.3) * 0.16);
    inst.setColorAt(i, tmpColor);
    seeds.push({ x, y, z, s, rotY: tmpObj.rotation.y, ph: hash2(i, 97.1) * Math.PI * 2, sway: 0, swayVel: 0 });
  }
  inst.instanceMatrix.needsUpdate = true; if (inst.instanceColor) inst.instanceColor.needsUpdate = true; inst.userData.seeds = seeds;
  const group = new THREE.Group(); group.add(inst); return group;
}

function makeTrees() {
  const group = new THREE.Group();
  const trunkGeo = new THREE.CylinderGeometry(0.07, 0.12, 1.6, 7); trunkGeo.translate(0, 0.8, 0);
  const trunkMat = new THREE.MeshStandardMaterial({ color: THEME.trunk, roughness: 1, metalness: 0 });
  const canopyGeo = new THREE.IcosahedronGeometry(0.75, 1);
  const canopyMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.96, metalness: 0, flatShading: true, vertexColors: true });
  const ccol = new Float32Array(canopyGeo.attributes.position.count*3);
  for(let i=0;i<canopyGeo.attributes.position.count;i++){ tmpColor.setHSL(THEME.grassHue,0.28,0.3); ccol[i*3]=tmpColor.r; ccol[i*3+1]=tmpColor.g; ccol[i*3+2]=tmpColor.b; }
  canopyGeo.setAttribute('color', new THREE.BufferAttribute(ccol,3));
  const count = 12; const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, count); const canopies = new THREE.InstancedMesh(canopyGeo, canopyMat, count); const seeds = [];
  for (let i = 0; i < count; i++) {
    const side = i % 2 === 0 ? 1 : -1;
    const x = -8 + (i * 1.6) + (hash2(i, 101.1) - 0.5) * 1.4;
    const z = side * (5.0 + hash2(i, 102.2) * 2.2);
    const h = 1.0 + hash2(i, 103.3) * 1.0;
    const lean = (hash2(i, 104.1) - 0.5) * 0.08;
    tmpObj.position.set(x, -0.58, z); tmpObj.rotation.set(lean, hash2(i, 104.2) * Math.PI * 2, -lean * 0.4); tmpObj.scale.set(0.8 + hash2(i, 105.1) * 0.7, h, 0.8 + hash2(i, 105.1) * 0.7); tmpObj.updateMatrix();
    trunks.setMatrixAt(i, tmpObj.matrix);
    const cs = 0.9 + hash2(i, 107.1) * 0.9;
    tmpObj.position.set(x + lean * 0.6, -0.58 + h * 1.45, z); tmpObj.rotation.set(0, hash2(i, 108.1) * Math.PI * 2, 0); tmpObj.scale.set(cs * 1.15, cs * 0.78, cs); tmpObj.updateMatrix();
    canopies.setMatrixAt(i, tmpObj.matrix);
    tmpColor.setHSL(THEME.grassHue + hash2(i, 109.1) * 0.07, 0.24 + hash2(i, 109.2) * 0.14, 0.26 + hash2(i, 109.3) * 0.14);
    canopies.setColorAt(i, tmpColor);
    seeds.push({ x, z, h, cs, ph: hash2(i, 110.1) * Math.PI * 2, sway: 0, swayVel: 0 });
  }
  trunks.instanceMatrix.needsUpdate = true; canopies.instanceMatrix.needsUpdate = true; if (canopies.instanceColor) canopies.instanceColor.needsUpdate = true;
  canopies.userData.seeds = seeds; group.add(trunks); group.add(canopies); group.userData.canopies = canopies; return group;
}

function makeLeaves() {
  const geo = new THREE.PlaneGeometry(0.085, 0.115, 1, 1);
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82, metalness: 0.02, side: THREE.DoubleSide, vertexColors: true });
  const colors = new Float32Array(geo.attributes.position.count * 3); for (let i = 0; i < colors.length; i += 3) { colors[i] = 1; colors[i + 1] = 1; colors[i + 2] = 1; }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const count = 180; const inst = new THREE.InstancedMesh(geo, mat, count); const seeds = [];
  for (let i = 0; i < count; i++) {
    const s = { x: (hash2(i,31.1)-0.5)*12, y: 0.5+hash2(i,33.2)*3.2, z: (hash2(i,35.3)-0.5)*9, vx:0, vy:-0.2-hash2(i,34.1)*0.25, vz:0, rx:hash2(i,37.4)*Math.PI*2, ry:hash2(i,38.4)*Math.PI*2, rz:hash2(i,39.4)*Math.PI*2, vrx:(hash2(i,40.1)-0.5)*2.0, vry:(hash2(i,40.2)-0.5)*1.8, vrz:(hash2(i,40.3)-0.5)*1.6, size:0.7+hash2(i,45.8)*1.0, phase:hash2(i,43.7)*Math.PI*2, water:0, waterT:0 };
    seeds.push(s);
    tmpObj.position.set(s.x,s.y,s.z); tmpObj.rotation.set(s.rx,s.ry,s.rz); tmpObj.scale.setScalar(s.size); tmpObj.updateMatrix(); inst.setMatrixAt(i,tmpObj.matrix);
    tmpColor.setHSL(THEME.leafHue + hash2(i,47.9)*0.08, THEME.leafSat + hash2(i,48.2)*0.15, 0.45 + hash2(i,48.5)*0.12);
    inst.setColorAt(i,tmpColor);
  }
  inst.instanceMatrix.needsUpdate = true; if (inst.instanceColor) inst.instanceColor.needsUpdate = true; inst.userData.seeds = seeds; return inst;
}

function makeFireflies() {
  const count = 45; const pos = new Float32Array(count*3); const seeds = [];
  for (let i=0;i<count;i++){ const s={x:(hash2(i,51.1)-0.5)*9,y:-0.15+hash2(i,53.2)*2.0,z:(hash2(i,55.3)-0.5)*7,ph:hash2(i,57.4)*Math.PI*2,sp:0.35+hash2(i,59.5)*0.8,amp:0.18+hash2(i,60.1)*0.35}; seeds.push(s); pos[i*3]=s.x; pos[i*3+1]=s.y; pos[i*3+2]=s.z; }
  const geo=new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos,3));
  const mat=new THREE.PointsMaterial({ color: THEME.firefly, size:0.05, transparent:true, opacity:0.7, blending:THREE.AdditiveBlending, depthWrite:false, sizeAttenuation:true });
  const pts=new THREE.Points(geo,mat); pts.userData.seeds=seeds; return pts;
}

function makeGlowSprites() {
  const group=new THREE.Group();
  const canvas=document.createElement('canvas'); canvas.width=canvas.height=64;
  const ctx=canvas.getContext('2d'); const grd=ctx.createRadialGradient(32,32,2,32,32,32);
  grd.addColorStop(0,'rgba(255,255,255,0.9)'); grd.addColorStop(0.25,'rgba(255,255,255,0.25)'); grd.addColorStop(1,'rgba(255,255,255,0)');
  ctx.fillStyle=grd; ctx.fillRect(0,0,64,64);
  const tex=new THREE.CanvasTexture(canvas); tex.colorSpace=THREE.SRGBColorSpace;
  const mat=new THREE.SpriteMaterial({ map:tex, color:THEME.glow, transparent:true, opacity:0.18, blending:THREE.AdditiveBlending, depthWrite:false });
  [[-3.2,0.1,2.7],[3.4,0.05,-2.6],[1.8,0.15,3.4],[-2.4,0.12,-3.5]].forEach((p)=>{ const s=new THREE.Sprite(mat.clone()); s.position.set(p[0],p[1],p[2]); const sc=0.8+hash2(p[0],p[2])*0.8; s.scale.setScalar(sc); s.userData.base=sc; s.userData.ph=hash2(p[0],p[2])*Math.PI*2; group.add(s); });
  group.userData.texture=tex; return group;
}

export function mountThree(el) {
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (rect.width < 10 || rect.height < 10) return;
  if (animId) unmountThree();
  const dt = document.documentElement?.dataset?.theme;
  if (dt === 'purple' || dt === 'green') { ACTIVE_THEME = dt; THEME = THEMES[dt]; }
  mountedEl = el;

  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(rect.width, rect.height, false);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
  el.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(THEME.fog, THEME.fogDensity);
  camera = new THREE.PerspectiveCamera(46, rect.width / rect.height, 0.1, 90);
  camera.position.set(0, 1.35, 6.1); camera.lookAt(0, -0.12, 0);

  const hemi = new THREE.HemisphereLight(THEME.hemiSky, THEME.hemiGround, THEME.hemi); scene.add(hemi);
  const sun = new THREE.DirectionalLight(THEME.sun, THEME.sunIntensity); sun.position.copy(SUN_DIR).multiplyScalar(8); scene.add(sun);
  const rim = new THREE.DirectionalLight(THEME.rim, THEME.rimIntensity); rim.position.set(-4, 2.5, -3); scene.add(rim);
  const fill = new THREE.PointLight(THEME.fill, THEME.fillIntensity, 26, 2); fill.position.set(-3.2, 1.2, -1.8); scene.add(fill);
  const warmBank = new THREE.PointLight(THEME.warm, THEME.warmIntensity, 12, 2); warmBank.position.set(2.8, 0.4, 3.0); scene.add(warmBank);

  const water = makeWater(); const banks = makeBanks(); const stones = makeStones(); const grass = makeGrass();
  const groundTufts = makeGroundTufts();
  const ferns = makeFerns(); const bushes = makeBushes(); const trees = makeTrees(); const leaves = makeLeaves();
  const fireflies = makeFireflies(); const glows = makeGlowSprites();

  scene.add(water.mesh, banks, stones, grass.micro, grass.short, grass.tall, groundTufts, ferns, bushes, trees, leaves, fireflies, glows);
  scene.userData = { water, grass, groundTufts, ferns, bushes, trees, leaves, fireflies, glows, sun, fill, warmBank, hemi, rim };

  t = 0; animId = requestAnimationFrame(animFrame);
  resizeObs = new ResizeObserver(() => resizeThree()); resizeObs.observe(el);
}

export function unmountThree() {
  if (animId) { cancelAnimationFrame(animId); animId = null; }
  if (resizeObs) { resizeObs.disconnect(); resizeObs = null; }
  if (renderer) { const c = renderer.domElement; if (c && c.parentNode) c.parentNode.removeChild(c); renderer.dispose(); }
  if (scene) {
    if (scene.userData?.glows?.userData?.texture) scene.userData.glows.userData.texture.dispose();
    scene.traverse((obj) => { if (obj.geometry) obj.geometry.dispose(); if (obj.material) { const mats = Array.isArray(obj.material) ? obj.material : [obj.material]; mats.forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); }); } });
  }
  renderer = null; scene = null; camera = null; mountedEl = null;
}

export function resizeThree() {
  if (!renderer || !camera) return;
  const el = mountedEl || renderer.domElement.parentElement;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (rect.width < 10 || rect.height < 10) return;
  renderer.setSize(rect.width, rect.height, false);
  camera.aspect = rect.width / rect.height; camera.updateProjectionMatrix();
}

function updateGrassLayer(inst, time, dt) {
  const seeds = inst.userData.seeds; if (!seeds) return;
  const out = inst.instanceMatrix.array;
  for (let i = 0; i < seeds.length; i++) {
    const s = seeds[i];
    if (s.hidden) continue;
    const w = windAt(s.x, s.z, time);
    const gustWave = Math.sin(time * 1.6 + s.x * 0.45 + s.ph) * 0.5 + 0.5;
    const gustWave2 = Math.sin(time * 0.9 + s.x * 0.18 - s.z * 0.12 + s.ph * 1.7) * 0.5 + 0.5;
    const target = (w.x * 0.14 + gustWave * 0.07 + gustWave2 * 0.03) * s.stiff;
    const targetZ = (w.z * 0.09 + Math.cos(time * 1.2 + s.z * 0.35 + s.ph) * 0.03) * s.stiff;
    // spring-damper for natural lag/recovery
    const k = 18.0, d = 6.5;
    s.swayVel += (target - s.sway) * k * dt;
    s.swayVel *= Math.exp(-d * dt);
    s.sway += s.swayVel * dt;
    s.swayZVel += (targetZ - s.swayZ) * k * dt;
    s.swayZVel *= Math.exp(-d * dt);
    s.swayZ += s.swayZVel * dt;
    tmpObj.position.set(s.x, -0.58, s.z);
    tmpObj.rotation.set(s.swayZ, s.rot, -s.sway);
    tmpObj.scale.set(s.w, s.h * (1 - Math.abs(s.sway) * 0.06), s.w);
    tmpObj.updateMatrix();
    tmpObj.matrix.toArray(out, i * 16);
  }
  inst.instanceMatrix.needsUpdate = true;
}

function animFrame() {
  animId = requestAnimationFrame(animFrame);
  if (!renderer || !scene || !camera) return;
  const dt = 0.016; t += dt;
  const d = scene.userData; const { water, grass, ferns, bushes, trees, leaves, fireflies, glows } = d;

  water.mat.uniforms.uTime.value = t;
  water.mat.uniforms.uFlow.value.set(0.16 + Math.sin(t * 0.04) * 0.03, Math.cos(t * 0.03) * 0.01);

  camera.position.x = Math.sin(t * 0.075) * 0.62;
  camera.position.y = 1.34 + Math.sin(t * 0.11) * 0.07;
  camera.position.z = 6.05 + Math.cos(t * 0.065) * 0.22;
  camera.lookAt(Math.sin(t * 0.045) * 0.22, -0.14, -0.25);

  // Lighting is intentionally static (no moving/animated lights).

  updateGrassLayer(grass.micro, t, dt); updateGrassLayer(grass.short, t, dt); updateGrassLayer(grass.tall, t, dt);

  if (ferns?.userData.seeds) {
    const seeds = ferns.userData.seeds; const out = ferns.instanceMatrix.array;
    for (let i = 0; i < seeds.length; i++) {
      const s = seeds[i]; if (s.hidden) continue;
      const w = windAt(s.x, s.z, t);
      const target = Math.sin(t * 1.1 + s.ph) * 0.06 + w.x * 0.06;
      s.swayVel = (s.swayVel || 0) + (target - (s.sway || 0)) * 14 * dt;
      s.swayVel *= Math.exp(-5.5 * dt);
      s.sway = (s.sway || 0) + s.swayVel * dt;
      tmpObj.position.set(s.x, -0.57, s.z);
      tmpObj.rotation.set(0.12 + Math.cos(t * 0.9 + s.ph) * 0.03 + s.sway * 0.15, s.rot, -s.sway);
      tmpObj.scale.set(s.s, s.s * (0.75 + hash2(i, 78.2) * 0.55) * (1 - Math.abs(s.sway) * 0.05), s.s);
      tmpObj.updateMatrix(); tmpObj.matrix.toArray(out, i * 16);
    }
    ferns.instanceMatrix.needsUpdate = true;
  }
  if (bushes?.children?.[0]?.userData.seeds) {
    const inst = bushes.children[0]; const seeds = inst.userData.seeds; const out = inst.instanceMatrix.array;
    for (let i = 0; i < seeds.length; i++) {
      const s = seeds[i]; if (s.hidden) continue;
      const w = windAt(s.x, s.z, t);
      const target = Math.sin(t * 0.8 + s.ph) * 0.025 + w.x * 0.025;
      s.swayVel = (s.swayVel || 0) + (target - (s.sway || 0)) * 10 * dt;
      s.swayVel *= Math.exp(-4.5 * dt);
      s.sway = (s.sway || 0) + s.swayVel * dt;
      tmpObj.position.set(s.x, s.y, s.z);
      tmpObj.rotation.set(s.sway * 0.35, s.rotY + Math.sin(t * 0.35 + s.ph) * 0.01, -s.sway);
      const pulse = 1 + Math.sin(t * 0.6 + s.ph) * 0.008;
      tmpObj.scale.set(s.s * 1.05 * pulse, s.s * 0.72 * pulse, s.s * 1.05 * pulse);
      tmpObj.updateMatrix(); tmpObj.matrix.toArray(out, i * 16);
    }
    inst.instanceMatrix.needsUpdate = true;
  }
  if (trees?.userData.canopies?.userData.seeds) {
    const inst = trees.userData.canopies; const seeds = inst.userData.seeds; const out = inst.instanceMatrix.array;
    for (let i = 0; i < seeds.length; i++) {
      const s = seeds[i]; const w = windAt(s.x, s.z, t);
      const target = Math.sin(t * 0.55 + s.ph) * 0.018 + w.x * 0.018;
      s.swayVel = (s.swayVel || 0) + (target - (s.sway || 0)) * 6 * dt;
      s.swayVel *= Math.exp(-3.2 * dt);
      s.sway = (s.sway || 0) + s.swayVel * dt;
      tmpObj.position.set(s.x + s.sway * 0.7, -0.58 + s.h * 1.45, s.z);
      tmpObj.rotation.set(s.sway * 0.18, 0, -s.sway * 0.45);
      tmpObj.scale.set(s.cs * 1.15, s.cs * 0.78, s.cs);
      tmpObj.updateMatrix(); tmpObj.matrix.toArray(out, i * 16);
    }
    inst.instanceMatrix.needsUpdate = true;
  }

  if (leaves?.userData.seeds) {
    const seeds = leaves.userData.seeds;
    for (let i=0;i<seeds.length;i++){ const s=seeds[i]; const w=windAt(s.x,s.z,t);
      if (s.water){ s.waterT+=dt; s.x+=(0.22+w.x*0.08)*dt; s.z+=Math.sin(t*0.4+s.phase)*0.01*dt; s.y=-0.56+Math.sin(t*1.6+s.phase)*0.006; s.rx=lerp(s.rx,Math.PI*0.5,0.08); s.rz=lerp(s.rz,0,0.08); s.ry+=0.15*dt; if(s.x>8.5||s.waterT>18){s.water=0;s.waterT=0;s.x=-6-hash2(i,t*0.3)*4;s.y=2.4+hash2(i,t*0.7)*1.2;s.z=(hash2(i,35.3+t*0.1)-0.5)*8;s.vx=0;s.vy=-0.2-hash2(i,34.1)*0.25;s.vz=0;} }
      else { const flutter=Math.sin(t*2.2+s.phase)*0.15; s.vx+=(w.x*0.45+flutter*0.2)*dt; s.vy+=-0.55*dt; s.vz+=(w.z*0.35+Math.cos(t*1.7+s.phase)*0.08)*dt; s.vx*=0.985; s.vy*=0.992; s.vz*=0.985; s.vy=Math.max(s.vy,-0.55); s.x+=s.vx*dt; s.y+=s.vy*dt; s.z+=s.vz*dt; s.vrx+=(s.vy*-1.5-s.vrx)*0.02; s.vrz+=(s.vx*0.8-s.vrz)*0.02; s.rx+=s.vrx*dt; s.ry+=s.vry*dt; s.rz+=s.vrz*dt; if(s.y<=-0.54&&Math.abs(s.z)<2.4){s.water=1;s.waterT=0;s.vx*=0.2;s.vy=0;s.vz*=0.2;} else if(s.y<-0.65){s.x=(hash2(i,t*0.2)-0.5)*12;s.y=2.6+hash2(i,t*0.5)*1.4;s.z=(hash2(i,35.3+t*0.13)-0.5)*9;s.vx=0;s.vy=-0.2-hash2(i,34.1)*0.25;s.vz=0;} }
      tmpObj.position.set(s.x,s.y,s.z); tmpObj.rotation.set(s.rx,s.ry,s.rz); tmpObj.scale.setScalar(s.size); tmpObj.updateMatrix(); leaves.setMatrixAt(i,tmpObj.matrix);
    }
    leaves.instanceMatrix.needsUpdate = true;
  }

  if (fireflies?.userData.seeds) {
    const seeds=fireflies.userData.seeds; const pos=fireflies.geometry.attributes.position.array;
    for(let i=0;i<seeds.length;i++){ const s=seeds[i]; const w=windAt(s.x,s.z,t); pos[i*3]=s.x+Math.sin(t*s.sp+s.ph)*s.amp+w.x*0.08; pos[i*3+1]=s.y+Math.sin(t*(s.sp*0.75)+s.ph*1.3)*(s.amp*0.45); pos[i*3+2]=s.z+Math.cos(t*(s.sp*0.65)+s.ph)*s.amp; }
    fireflies.geometry.attributes.position.needsUpdate = true;
    fireflies.material.opacity = 0.55; // static light intensity
  }

  if (glows) { glows.children.forEach((s)=>{ s.material.opacity = 0.16; }); } // static glow, no pulsing

  renderer.render(scene, camera);
}
