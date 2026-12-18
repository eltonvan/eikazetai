import * as THREE from 'three';
import { barkTextures, leafTexture } from './textures';
import { clamp, rng } from './util';
import { windDir, windStrength } from './wind';

/** A point on a branch where a screen-fruit can grow. */
export interface Socket {
  index: number;
  obj: THREE.Object3D;       // moves with the wind
  base: THREE.Vector3;       // rest position (tree space)
  hanger: unknown | null;
}

export const TRUNK_HEIGHT = 4.6;
const BED_Y = 0.0;

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

// ---- geometry builders --------------------------------------------------------------------

interface Geo { pos: number[]; nor: number[]; uv: number[]; col: number[]; idx: number[] }
const newGeo = (): Geo => ({ pos: [], nor: [], uv: [], col: [], idx: [] });
function toBuffer(g: Geo): THREE.BufferGeometry {
  const b = new THREE.BufferGeometry();
  b.setAttribute('position', new THREE.Float32BufferAttribute(g.pos, 3));
  b.setAttribute('normal', new THREE.Float32BufferAttribute(g.nor, 3));
  b.setAttribute('uv', new THREE.Float32BufferAttribute(g.uv, 2));
  b.setAttribute('color', new THREE.Float32BufferAttribute(g.col, 3));
  b.setIndex(g.idx);
  return b;
}

/** Smooth tapered tube along a polyline (parallel-transport frames). `moss` > 0 tints upward-facing, low surfaces green. */
function tube(g: Geo, pts: THREE.Vector3[], radii: number[], radial: number, moss = 0) {
  const n = pts.length;
  if (n < 2) return;
  const base = g.pos.length / 3;
  const T = pts.map((_, i) => pts[Math.min(i + 1, n - 1)].clone().sub(pts[Math.max(i - 1, 0)]).normalize());
  const axis = Math.abs(T[0].y) < 0.9 ? V(0, 1, 0) : V(1, 0, 0);
  let N = axis.clone().sub(T[0].clone().multiplyScalar(axis.dot(T[0]))).normalize();
  let dist = 0;
  const B = V();
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      dist += pts[i].distanceTo(pts[i - 1]);
      N = N.sub(T[i].clone().multiplyScalar(N.dot(T[i]))).normalize();
    }
    B.crossVectors(T[i], N);
    const R = radii[i];
    const uScale = Math.max(1, Math.round((2 * Math.PI * R) / 0.5));
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const dx = Math.cos(a) * N.x + Math.sin(a) * B.x, dy = Math.cos(a) * N.y + Math.sin(a) * B.y, dz = Math.cos(a) * N.z + Math.sin(a) * B.z;
      const px = pts[i].x + dx * R, py = pts[i].y + dy * R, pz = pts[i].z + dz * R;
      g.pos.push(px, py, pz);
      g.nor.push(dx, dy, dz);
      g.uv.push((j / radial) * uScale, dist);
      if (moss > 0) {
        const nz = 0.5 + 0.5 * Math.sin(px * 6.1 + pz * 4.7) * Math.sin(py * 5.3 + px * 3.1);
        const low = Math.max(0, 1 - py / 3.2);
        const m = clamp((dy * 0.8 + 0.18) * (0.3 + 0.7 * nz) * (0.45 + 0.9 * low) * moss, 0, 1);
        g.col.push(1 - m * 0.5, 1 - m * 0.08, 1 - m * 0.6);
      } else g.col.push(1, 1, 1);
    }
  }
  const row = radial + 1;
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < radial; j++) {
    const a = base + i * row + j, b = a + 1, c = a + row, d = c + 1;
    g.idx.push(a, b, c, b, d, c);
  }
}

interface Branch { pts: THREE.Vector3[]; radii: number[] }

function grow(start: THREE.Vector3, dir: THREE.Vector3, length: number, segs: number, radiusFn: (t: number) => number,
  curl: number, upBias: number, droop: number, r: () => number): Branch {
  const pts = [start.clone()], radii = [radiusFn(0)];
  const d = dir.clone().normalize();
  const step = length / segs;
  for (let i = 1; i <= segs; i++) {
    const t = i / segs;
    d.x += (r() - 0.5) * curl * 2;
    d.y += (r() - 0.5) * curl * 2 + upBias * (1 - t) * 0.15 - droop * t * 0.3;
    d.z += (r() - 0.5) * curl * 2;
    d.normalize();
    pts.push(pts[i - 1].clone().addScaledVector(d, step));
    radii.push(radiusFn(t));
  }
  return { pts, radii };
}

function sample(b: Branch, t: number) {
  const n = b.pts.length - 1, f = clamp(t, 0, 1) * n, i = Math.min(n - 1, Math.floor(f)), k = f - i;
  const p = b.pts[i].clone().lerp(b.pts[i + 1], k);
  const tan = b.pts[i + 1].clone().sub(b.pts[i]).normalize();
  const rad = b.radii[i] * (1 - k) + b.radii[i + 1] * k;
  return { p, tan, rad };
}

const radialFor = (R: number) => (R > 0.1 ? 12 : R > 0.05 ? 9 : R > 0.022 ? 6 : 4);

// ---- wind sway shared by all tree materials (GLSL and JS use the same formula) ---------------

const SWAY_GLSL = /* glsl */ `
uniform float uT; uniform float uStr; uniform vec3 uDir;
vec3 treeSway(vec3 p) {
  float w = clamp(length(p.xz) * 0.2 + max(p.y - 1.2, 0.0) * 0.07, 0.0, 1.0);
  float s = w * uStr * 0.07 * (0.7 + 0.3 * sin(uT * 1.3 + p.x * 0.7 + p.z * 0.5));
  return vec3(uDir.x * s, -abs(s) * 0.25, uDir.z * s);
}
`;
function swayJS(p: THREE.Vector3, t: number, str: number, out: THREE.Vector3) {
  const w = clamp(Math.hypot(p.x, p.z) * 0.2 + Math.max(p.y - 1.2, 0) * 0.07, 0, 1);
  const s = w * str * 0.07 * (0.7 + 0.3 * Math.sin(t * 1.3 + p.x * 0.7 + p.z * 0.5));
  return out.set(windDir.x * s, -Math.abs(s) * 0.25, windDir.z * s);
}

/** One leaf: pointed, slightly folded and drooping. Local +Y is the tip, +Z the face normal. Also used for ferns and calyx sepals. */
export function leafGeometry() {
  const rows = 6, cols = 2;
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let r = 0; r <= rows; r++) {
    const v = r / rows;
    const hw = 0.27 * Math.pow(Math.max(0, Math.sin(Math.PI * Math.pow(v, 0.75))), 0.8);
    for (let c = 0; c <= cols; c++) {
      const x = (c / cols - 0.5) * 2 * hw;
      pos.push(x, v, 0.5 * Math.abs(x) + 0.22 * v * v);
      uv.push(c / cols, v);
    }
  }
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const a = r * (cols + 1) + c, b = a + 1, d = a + cols + 1, e = d + 1;
    idx.push(a, b, d, b, e, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

export class Tree {
  readonly group = new THREE.Group();
  readonly sockets: Socket[] = [];
  private uni = { uT: { value: 0 }, uStr: { value: 1 }, uDir: { value: windDir.clone() } };
  private leds: { mat: THREE.MeshStandardMaterial; phase: number }[] = [];
  private pulseMats: THREE.MeshBasicMaterial[] = [];
  private tmp = V();

  private applySway(mat: THREE.Material, instanced = false) {
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.uni);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + SWAY_GLSL);
      if (instanced) {
        sh.vertexShader = sh.vertexShader
          .replace('#include <begin_vertex>', `#include <begin_vertex>
            vec3 ip = instanceMatrix[3].xyz;
            transformed.z += sin(uT * 3.1 + ip.x * 5.0 + ip.y * 4.0 + position.y * 2.5) * 0.07 * (0.4 + uStr * 0.6) * position.y;
            transformed.x += sin(uT * 2.3 + ip.z * 6.0) * 0.03 * position.y;`)
          .replace('#include <project_vertex>', `
            vec4 mvPosition = vec4( transformed, 1.0 );
            mvPosition = instanceMatrix * mvPosition;
            mvPosition.xyz += treeSway(mvPosition.xyz);
            mvPosition = modelViewMatrix * mvPosition;
            gl_Position = projectionMatrix * mvPosition;`);
      } else {
        sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n transformed += treeSway(position);');
      }
    };
    mat.customProgramCacheKey = () => (instanced ? 'sway-inst' : 'sway');
  }

  constructor(socketCount = 30, lowPower = false) {
    const r = rng(1337);
    const rv = () => V(r() - 0.5, r() - 0.5, r() - 0.5);
    const wood = newGeo(), plate = newGeo(), copper = newGeo(), rubber = newGeo(), glow = newGeo();
    const leaves: { p: THREE.Vector3; tan: THREE.Vector3 }[] = [];
    const glowLeaves: { p: THREE.Vector3; tan: THREE.Vector3 }[] = [];
    const up = V(0, 1, 0);

    // ---- trunk: thick, gnarled, with a wide root flare ----------------------------------------
    const trunkR = (t: number) => 0.40 + (0.085 - 0.40) * Math.pow(t, 0.8) + 0.30 * Math.exp(-t * 9);
    const trunk = grow(V(0, BED_Y, 0), up, TRUNK_HEIGHT, 16, trunkR, 0.07, 0, 0, r);
    tube(wood, trunk.pts, trunk.radii, 16, 1);
    const trunkAxis = (y: number) => sample(trunk, (y - BED_Y) / TRUNK_HEIGHT);

    // buttress roots spreading over the bed; a few carry cables with a glowing line
    const roots: Branch[] = [];
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + r() * 0.5;
      const root = grow(V(Math.cos(a) * 0.2, BED_Y + 0.5, Math.sin(a) * 0.2), V(Math.cos(a), -0.28, Math.sin(a)), 1.5 + r() * 1.0, 9,
        (t) => 0.2 * Math.pow(1 - t, 0.9) + 0.025, 0.09, 0, 0.45, r);
      roots.push(root);
      tube(wood, root.pts, root.radii, 8, 1.3);
      // thin side roots
      for (let k = 0; k < 2; k++) {
        const sp = sample(root, 0.45 + k * 0.25);
        const side = grow(sp.p, V(sp.tan.x + (r() - 0.5), -0.15, sp.tan.z + (r() - 0.5)), 0.7 + r() * 0.5, 5, (t) => 0.05 * (1 - t) + 0.01, 0.1, 0, 0.5, r);
        tube(wood, side.pts, side.radii, 5, 1.3);
      }
    }
    for (const ri of [1, 4, 7]) {
      const rt = roots[ri];
      const off = (p: THREE.Vector3, k: number) => p.clone().add(V(0, 0.032 + k, 0));
      const pts = rt.pts.slice(0, 8).map((p) => off(p, 0));
      tube(rubber, pts, pts.map((_, i) => 0.03 * (1 - i / 14)), 6);
      const gl = rt.pts.slice(1, 8).map((p) => off(p, 0.02));
      tube(glow, gl, gl.map(() => 0.0065), 4);
      // clamp band where the cable meets the trunk
      tube(plate, [pts[0].clone().add(V(0, 0.0, 0)), pts[1].clone()], [0.05, 0.05], 8);
    }

    // ---- branches -------------------------------------------------------------------------------
    const primaries: Branch[] = [];
    const secondaries: Branch[] = [];
    const twigs: Branch[] = [];
    const nPrim = 9;
    const sleeved = new Set([1, 3, 5, 7]);
    for (let i = 0; i < nPrim; i++) {
      const t = 0.3 + 0.62 * (i / (nPrim - 1)) + (r() - 0.5) * 0.05;
      const s = sample(trunk, t);
      const a = i * 2.399 + r() * 0.3;
      const dir = V(Math.cos(a) * 0.92, 0.3 + r() * 0.3, Math.sin(a) * 0.92);
      const len = 3.2 - 1.3 * t + (r() - 0.5) * 0.4;
      const r0 = s.rad * 0.62;
      const b = grow(s.p.clone().addScaledVector(V(Math.cos(a), 0, Math.sin(a)), s.rad * 0.6), dir, len, 9, (u) => r0 * Math.pow(1 - u, 0.85) + 0.02, 0.08, 0.6, 0.38, r);
      primaries.push(b);
      tube(wood, b.pts, b.radii, radialFor(b.radii[0]), 1);

      if (sleeved.has(i)) {
        // a plated mechanical sleeve around part of the branch, with glowing trim and a cable
        const A = 1, B = 4;
        const sp = b.pts.slice(A, B + 1), sr = b.radii.slice(A, B + 1).map((x) => x * 1.22);
        tube(plate, sp, sr, 12);
        for (const k of [A, B]) {
          const tn = sample(b, k / 9).tan, c = b.pts[k];
          tube(plate, [c.clone().addScaledVector(tn, -0.06), c.clone().addScaledVector(tn, 0.06)], [b.radii[k] * 1.5, b.radii[k] * 1.5], 12);
        }
        for (const f of [0.3, 0.55, 0.8]) {
          const q = sample(b, (A + (B - A) * f) / 9);
          tube(glow, [q.p.clone().addScaledVector(q.tan, -0.006), q.p.clone().addScaledVector(q.tan, 0.006)], [q.rad * 1.3, q.rad * 1.3], 14);
        }
        const cab = b.pts.slice(0, B + 1).map((p, k) => p.clone().add(V(0, -b.radii[k] * 1.15, 0)));
        tube(rubber, cab, cab.map(() => 0.016), 5);
      }

      for (let k = 0; k < 3; k++) {
        const u = 0.28 + k * 0.22 + r() * 0.1;
        const sp = sample(b, u);
        const perp = V().crossVectors(sp.tan, rv()).normalize();
        const d2 = sp.tan.clone().multiplyScalar(0.55).addScaledVector(perp, 0.85).add(V(0, 0.15, 0)).normalize();
        const l2 = (1.5 - 0.4 * u) * (0.8 + r() * 0.5);
        const r2 = Math.max(0.022, sp.rad * 0.5);
        const b2 = grow(sp.p, d2, l2, 6, (x) => r2 * Math.pow(1 - x, 0.9) + 0.008, 0.08, 0.4, 0.35, r);
        secondaries.push(b2);
        tube(wood, b2.pts, b2.radii, radialFor(r2), 1);
        for (let q = 0; q < 5; q++) {
          const v = 0.2 + q * 0.17 + r() * 0.08;
          const tp = sample(b2, v);
          const perp2 = V().crossVectors(tp.tan, rv()).normalize();
          const d3 = tp.tan.clone().multiplyScalar(0.5).addScaledVector(perp2, 0.8).add(V(0, 0.1, 0)).normalize();
          const r3 = Math.max(0.008, tp.rad * 0.5);
          const b3 = grow(tp.p, d3, 0.38 + r() * 0.35, 3, (x) => r3 * (1 - x * 0.8), 0.1, 0.2, 0.3, r);
          twigs.push(b3);
          tube(wood, b3.pts, b3.radii, 4, 0.5);
        }
      }
    }

    // ---- the machine heart set into the trunk ---------------------------------------------------
    const face = 0.35;                                         // yaw the heart faces
    const hc = trunkAxis(1.35);
    const fx = Math.sin(face), fz = Math.cos(face);
    const heartPos = V(hc.p.x + fx * hc.rad * 0.93, hc.p.y, hc.p.z + fz * hc.rad * 0.93);
    const trunkLine = (y0: number, y1: number, ang: number, off: number, wob: number, n = 24) => {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= n; i++) {
        const y = y0 + (y1 - y0) * (i / n), s = trunkAxis(y);
        const a = ang + wob * Math.sin(i * 0.6 + ang * 3);
        const R = s.rad + off;
        pts.push(V(s.p.x + Math.sin(a) * R, y, s.p.z + Math.cos(a) * R));
      }
      return pts;
    };
    for (const [ang, y0, y1] of [[face - 0.28, 0.35, 3.0], [face + 0.3, 0.35, 2.6], [face + 0.08, 1.5, 3.4]] as number[][]) {
      const p = trunkLine(y0, y1, ang, 0.03, 0.12);
      tube(rubber, p, p.map(() => 0.026), 6);
    }
    for (const [ang, y0, y1] of [[face - 0.55, 0.5, 3.6], [face + 0.6, 0.7, 3.0], [face + 0.95, 0.4, 2.2], [face - 0.95, 0.6, 2.8], [face + 1.5, 1.0, 3.2]] as number[][]) {
      // glowing circuit lines, drawn in broken segments
      for (let seg = 0; seg < 3; seg++) {
        const ya = y0 + (y1 - y0) * (seg / 3 + 0.02), yb = y0 + (y1 - y0) * ((seg + 0.78) / 3);
        const p = trunkLine(ya, yb, ang + seg * 0.1, 0.004, 0.18, 14);
        tube(glow, p, p.map(() => 0.0065), 4);
      }
    }
    for (const h of [0.9, 2.35]) {
      const s = trunkAxis(h);
      tube(plate, [V(s.p.x, h - 0.07, s.p.z), V(s.p.x, h + 0.07, s.p.z)], [s.rad + 0.03, s.rad + 0.03], 18);
      tube(glow, [V(s.p.x, h + 0.075, s.p.z), V(s.p.x, h + 0.082, s.p.z)], [s.rad + 0.032, s.rad + 0.032], 18);
    }
    // copper coil
    for (let hlx = 0; hlx < 2; hlx++) {
      const pts: THREE.Vector3[] = [], rad: number[] = [];
      for (let i = 0; i <= 40; i++) {
        const y = 0.5 + (i / 40) * 1.6, s = trunkAxis(y), a = y * 11 + hlx * Math.PI;
        const R = s.rad + 0.02;
        pts.push(V(s.p.x + Math.cos(a) * R, y, s.p.z + Math.sin(a) * R)); rad.push(0.011);
      }
      tube(copper, pts, rad, 5);
    }

    // ---- leaves ---------------------------------------------------------------------------------
    const per = lowPower ? 3 : 6;
    for (const tw of twigs) {
      for (let i = 1; i < tw.pts.length; i++) {
        const tan = tw.pts[i].clone().sub(tw.pts[i - 1]).normalize();
        for (let k = 0; k < per; k++) leaves.push({ p: tw.pts[i].clone().add(rv().multiplyScalar(0.05)), tan });
      }
      const last = tw.pts.length - 1;
      const tan = tw.pts[last].clone().sub(tw.pts[last - 1]).normalize();
      for (let k = 0; k < per + 2; k++) leaves.push({ p: tw.pts[last].clone().add(rv().multiplyScalar(0.05)), tan });
    }
    for (const b2 of secondaries) {
      const last = b2.pts.length - 1;
      const tan = b2.pts[last].clone().sub(b2.pts[last - 1]).normalize();
      for (let k = 0; k < per + 3; k++) leaves.push({ p: b2.pts[last].clone().add(rv().multiplyScalar(0.08)), tan });
    }
    // a few glowing, translucent leaves like the reference
    const glowPool = twigs.filter((_, i) => i % 5 === 2);
    for (const tw of glowPool.slice(0, lowPower ? 10 : 22)) {
      const last = tw.pts.length - 1;
      glowLeaves.push({ p: tw.pts[last].clone(), tan: tw.pts[last].clone().sub(tw.pts[last - 1]).normalize() });
    }

    // ---- materials & meshes --------------------------------------------------------------------
    const bark = barkTextures();
    const woodMat = new THREE.MeshStandardMaterial({ map: bark.color, normalMap: bark.normal, normalScale: new THREE.Vector2(1.5, 1.5), roughness: 1, vertexColors: true });
    const plateMat = new THREE.MeshStandardMaterial({ color: 0x3b4048, metalness: 0.92, roughness: 0.42 });
    const rubberMat = new THREE.MeshStandardMaterial({ color: 0x17181a, metalness: 0.2, roughness: 0.55 });
    const copperMat = new THREE.MeshStandardMaterial({ color: 0xb8723c, metalness: 0.92, roughness: 0.32 });
    const glowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.3, 1.5, 2.1) });
    this.pulseMats.push(glowMat);
    const leafMat = new THREE.MeshStandardMaterial({ map: leafTexture(), side: THREE.DoubleSide, roughness: 0.55, color: 0xffffff });
    const glowLeafMat = new THREE.MeshStandardMaterial({ map: leafTexture(), side: THREE.DoubleSide, roughness: 0.4, color: 0x9ff6f0, emissive: 0x1fc8d6, emissiveIntensity: 1.3, transparent: true, opacity: 0.9 });
    for (const m of [woodMat, plateMat, rubberMat, copperMat, glowMat]) this.applySway(m);
    this.applySway(leafMat, true); this.applySway(glowLeafMat, true);

    const mk = (g: Geo, m: THREE.Material, shadow = true) => {
      const mesh = new THREE.Mesh(toBuffer(g), m);
      mesh.castShadow = shadow; mesh.receiveShadow = true;
      this.group.add(mesh);
    };
    mk(wood, woodMat); mk(plate, plateMat); mk(rubber, rubberMat); mk(copper, copperMat); mk(glow, glowMat, false);

    // the heart itself
    {
      const heart = new THREE.Group();
      heart.position.copy(heartPos); heart.rotation.y = face;
      const dark = new THREE.MeshStandardMaterial({ color: 0x0f1012, roughness: 0.5, metalness: 0.6 });
      const cavG = new THREE.CylinderGeometry(0.2, 0.22, 0.1, 18); cavG.rotateX(Math.PI / 2);
      const cav = new THREE.Mesh(cavG, dark); cav.position.z = -0.02;
      const coreG = new THREE.CylinderGeometry(0.07, 0.07, 0.34, 14);
      const coreMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.4, 1.8, 2.5) });
      this.pulseMats.push(coreMat);
      const core = new THREE.Mesh(coreG, coreMat); core.position.z = 0.04;
      heart.add(cav, core);
      for (const y of [-0.1, 0, 0.1]) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.014, 8, 20), plateMat);
        ring.rotation.x = Math.PI / 2; ring.position.set(0, y, 0.04); heart.add(ring);
      }
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        const pl = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.13, 0.03), plateMat);
        pl.position.set(Math.cos(a) * 0.19, Math.sin(a) * 0.19, 0.03); pl.rotation.z = a + Math.PI / 2; pl.rotation.x = -0.15;
        heart.add(pl);
      }
      for (const [dx, dy] of [[-0.12, 0.2], [0.12, 0.2], [-0.12, -0.2], [0.12, -0.2]]) {
        const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.26, 8), rubberMat);
        pipe.position.set(dx, dy, 0.0); heart.add(pipe);
      }
      heart.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).castShadow = true; });
      this.group.add(heart);
    }

    const leafGeo = leafGeometry();
    const leafMesh = new THREE.InstancedMesh(leafGeo, leafMat, leaves.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), q2 = new THREE.Quaternion(), sc = V(), col = new THREE.Color(), d = V();
    leaves.forEach((lf, i) => {
      d.copy(lf.tan).multiplyScalar(0.45).addScaledVector(rv().normalize(), 0.9).add(V(0, -0.15, 0)).normalize();
      q.setFromUnitVectors(up, d);
      q2.setFromAxisAngle(up, r() * Math.PI * 2);
      q.multiply(q2);
      const s = 0.13 + r() * 0.1;
      sc.set(s, s, s);
      m4.compose(lf.p, q, sc);
      leafMesh.setMatrixAt(i, m4);
      leafMesh.setColorAt(i, col.setHSL(0.24 + r() * 0.09, 0.55 + r() * 0.25, 0.2 + r() * 0.15));
    });
    leafMesh.castShadow = true; leafMesh.receiveShadow = true; leafMesh.frustumCulled = false;
    this.group.add(leafMesh);

    const gl = new THREE.InstancedMesh(leafGeo, glowLeafMat, glowLeaves.length);
    glowLeaves.forEach((lf, i) => {
      d.copy(lf.tan).multiplyScalar(0.6).addScaledVector(rv().normalize(), 0.5).add(V(0, -0.1, 0)).normalize();
      q.setFromUnitVectors(up, d);
      q.multiply(q2.setFromAxisAngle(up, r() * 6.28));
      const s = 0.3 + r() * 0.12;
      sc.set(s * 0.7, s, s * 0.7);
      m4.compose(lf.p, q, sc);
      gl.setMatrixAt(i, m4);
    });
    gl.frustumCulled = false;
    this.group.add(gl);

    // ---- sockets: places on the outer branches where screen-fruit will grow ------------------------
    const cands: THREE.Vector3[] = [];
    for (const b of primaries) for (const t of [0.5, 0.65, 0.8, 0.95]) cands.push(sample(b, t).p);
    for (const b of secondaries) for (const t of [0.5, 0.75, 0.95]) cands.push(sample(b, t).p);
    const ok = cands.filter((p) => p.y > 1.7 && p.y < 4.6 && Math.hypot(p.x, p.z) > 0.9);
    for (let i = ok.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [ok[i], ok[j]] = [ok[j], ok[i]]; }
    for (const minSep of [0.8, 0.6, 0.45, 0.3]) {
      for (const p of ok) {
        if (this.sockets.length >= socketCount) break;
        if (this.sockets.some((s) => s.base.distanceTo(p) < minSep)) continue;
        const obj = new THREE.Object3D();
        obj.position.copy(p);
        this.group.add(obj);
        this.sockets.push({ index: this.sockets.length, obj, base: p.clone(), hanger: null });
      }
      if (this.sockets.length >= socketCount) break;
    }
  }

  update(t: number) {
    const str = windStrength(t, 0, 0);
    this.uni.uT.value = t; this.uni.uStr.value = str;
    for (const s of this.sockets) {
      swayJS(s.base, t, str, this.tmp);
      s.obj.position.copy(s.base).add(this.tmp);
    }
    const k = 0.8 + 0.25 * Math.sin(t * 1.4);
    this.pulseMats.forEach((m, i) => m.color.setRGB(0.3 * k + i * 0.1, 1.5 * k, 2.1 * k));
    for (const l of this.leds) l.mat.emissiveIntensity = 0.5 + 1.4 * Math.max(0, Math.sin(t * 2.2 + l.phase));
  }
}
