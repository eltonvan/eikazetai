import * as THREE from 'three';
import { Item } from './source';
import { Socket, leafGeometry } from './tree';
import { leafTexture } from './textures';
import { clamp, rng, smooth } from './util';
import { windDir, windStrength } from './wind';

const VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;

// Screen shader: image + glitch pulse (the artist's touch) + crossfade to a manipulated version.
const FRAG = /* glsl */ `
uniform sampler2D uTex; uniform sampler2D uTex2;
uniform float uMix, uGlitch, uTime, uSeed, uGlow;
varying vec2 vUv;
float h(float n) { return fract(sin(n * 127.1 + uSeed) * 43758.5453); }
void main() {
  vec2 uv = vUv;
  float g = uGlitch;
  float band = floor(uv.y * 26.0);
  float on = step(0.55, h(band * 3.1 + floor(uTime * 9.0)));
  uv.x += (h(band + floor(uTime * 14.0)) - 0.5) * 0.3 * g * on;
  float melt = sin(uMix * 3.14159);
  uv += vec2(sin(uv.y * 18.0 + uTime * 3.0), cos(uv.x * 14.0 + uTime * 2.0)) * 0.012 * melt;
  float ca = 0.014 * g + 0.01 * melt;
  vec3 a = vec3(texture2D(uTex, uv + vec2(ca, 0.)).r, texture2D(uTex, uv).g, texture2D(uTex, uv - vec2(ca, 0.)).b);
  vec3 b = vec3(texture2D(uTex2, uv + vec2(ca, 0.)).r, texture2D(uTex2, uv).g, texture2D(uTex2, uv - vec2(ca, 0.)).b);
  vec3 c = mix(a, b, smoothstep(0., 1., uMix));
  c *= 0.93 + 0.07 * sin(vUv.y * 240. + uTime * 3.);
  c += g * 0.12 * h(floor(uTime * 30.) + band);
  c *= uGlow;
  gl_FragColor = vec4(c, 1.0);
  #include <colorspace_fragment>
}
`;

type ShapeKind = 'round' | 'circle' | 'hex' | 'slab';

function makeShape(kind: ShapeKind, w: number, h: number, scale = 1): THREE.Shape {
  const s = new THREE.Shape();
  const hw = (w / 2) * scale, hh = (h / 2) * scale;
  if (kind === 'circle') {
    s.absellipse(0, 0, hw, hh, 0, Math.PI * 2, false, 0);
  } else if (kind === 'hex') {
    const c = hw * 0.28;
    s.moveTo(-hw + c, -hh); s.lineTo(hw - c, -hh); s.lineTo(hw, 0); s.lineTo(hw - c, hh); s.lineTo(-hw + c, hh); s.lineTo(-hw, 0);
    s.closePath();
  } else {
    const r = Math.min(hw, hh) * (kind === 'slab' ? 0.08 : 0.26);
    s.moveTo(-hw + r, -hh); s.lineTo(hw - r, -hh); s.quadraticCurveTo(hw, -hh, hw, -hh + r);
    s.lineTo(hw, hh - r); s.quadraticCurveTo(hw, hh, hw - r, hh);
    s.lineTo(-hw + r, hh); s.quadraticCurveTo(-hw, hh, -hw, hh - r);
    s.lineTo(-hw, -hh + r); s.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  }
  return s;
}

// A screen is a fruit: glossy dark-green skin around the picture, grown on a flexing stem.
const skinMat = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.42, clearcoat: 0.5, clearcoatRoughness: 0.3 });
const leafBladeMat = new THREE.MeshStandardMaterial({ map: leafTexture(), color: 0x93c45c, side: THREE.DoubleSide, roughness: 0.5 });
const leafFrameMat = new THREE.MeshStandardMaterial({ color: 0x2a4a1c, roughness: 0.7, side: THREE.DoubleSide });
const stemMat = new THREE.MeshStandardMaterial({ color: 0x59622f, roughness: 0.8 });
const knotMat = new THREE.MeshStandardMaterial({ color: 0x5a4636, roughness: 1 });
const sepalMat = new THREE.MeshStandardMaterial({ map: leafTexture(), color: 0x6c9a46, side: THREE.DoubleSide, roughness: 0.6 });
let SEPAL_GEO: THREE.BufferGeometry | null = null;
const UP = new THREE.Vector3(0, 1, 0);
const RESTS = [-0.9, 0.55, 0.35];   // the stem arcs outward, then hangs

/** A screen-fruit growing from a branch: bud -> stem lengthens -> screen swells and lights up. */
export class Hanger {
  readonly root = new THREE.Group();          // at the branch, faces outward
  readonly screenGroup = new THREE.Group();   // the fruit itself
  readonly face: THREE.Mesh;
  readonly mat: THREE.ShaderMaterial;
  readonly outYaw: number;
  readonly height: number;
  readonly width: number;
  socket: Socket | null;
  born = 0;
  leaf = false;
  claimed = false;
  private st: 'hang' | 'fall' | 'carry' | 'burn' = 'hang';
  private tw = 0;
  private twFrom = new THREE.Vector3();
  private twTo = new THREE.Vector3();
  private sceneRef: THREE.Scene | null = null;
  onBurned: (() => void) | null = null;

  private chain: THREE.Group[] = [];
  private ax = 0; private az = 0; private vx = 0; private vz = 0;
  private k: number; private phase: number;
  private glitch = 0;
  private mixT = -1;
  private pendingTex: THREE.Texture | null = null;
  private growT = 0;
  fallen = false;
  private vy = 0; private spin = new THREE.Vector3(); private rest = 0;
  disposed = false;

  constructor(readonly item: Item, socket: Socket, parentWorldPos: THREE.Vector3) {
    this.socket = socket;
    SEPAL_GEO ??= leafGeometry();
    const r = rng(item.id * 97 + 5);
    this.phase = r() * 6.28;
    this.k = 5 + r() * 3;

    // ---- the fruit: a lathe body (papaya, round, pear, drop) with the screen set into a hollow in its flesh ----
    const aspect = clamp(item.aspect, 0.5, 1.9);
    const hsT = 0.22 + r() * 0.12;
    let ws = clamp(hsT * aspect, 0.16, 0.38), hs = ws / aspect;
    const m = 0.014;                                       // lip around the screen
    const hx = ws / 2 + m, hy = hs / 2 + m;
    const leafy = r() < 0.3;
    const kinds = aspect > 1.3 ? ['round', 'pear'] : aspect < 0.8 ? ['papaya', 'drop', 'papaya'] : ['pear', 'round', 'papaya', 'drop'];
    const kind = leafy ? 'leaf' : kinds[Math.floor(r() * kinds.length)];
    const prof: Record<string, (u: number) => number> = {
      papaya: (u) => Math.pow(Math.sin(Math.PI * Math.pow(u, 0.75)), 0.55),
      round: (u) => Math.pow(Math.sin(Math.PI * u), 0.5),
      pear: (u) => Math.pow(Math.sin(Math.PI * Math.pow(u, 0.62)), 0.7),
      drop: (u) => Math.pow(Math.sin(Math.PI * Math.pow(u, 0.85)), 0.6) * (0.75 + 0.25 * (1 - u)),
    };
    let body: THREE.Mesh, H: number, yc: number, zp: number, Rmax: number;
    if (!leafy) {
      const f = prof[kind];
      H = Math.max(hy * 4.2, kind === 'round' ? 0.2 : 0.3);
      const uc = kind === 'round' ? 0.5 : 0.42;
      yc = (uc - 0.5) * H;
      let fmin = 1;
      for (let k = -10; k <= 10; k++) fmin = Math.min(fmin, f(clamp(uc + (k / 10) * (hy / H), 0.02, 0.98)));
      Rmax = (hx / 0.7) / Math.max(0.2, fmin);
      const zs = 0.85;
      zp = 0.66 * (hx / 0.7) * zs;

      const N = 56, pts: THREE.Vector2[] = [];
      for (let k = 0; k <= N; k++) { const u = k / N; pts.push(new THREE.Vector2(Math.max(0.0015, Rmax * f(u)), (u - 0.5) * H)); }
      const bg = new THREE.LatheGeometry(pts, 64);
      const bp = bg.attributes.position, cols: number[] = [];
      const top = new THREE.Color(0x6f9a2e), mid = new THREE.Color(0xc3b23a), low = new THREE.Color(0xe39a2a), flesh = new THREE.Color(0xd9741c), tmp = new THREE.Color();
      const hue = r() * 0.05;
      for (let i = 0; i < bp.count; i++) {
        const x = bp.getX(i), y = bp.getY(i);
        let z = bp.getZ(i) * zs;
        let inCav = 0;
        if (z > 0 && Math.abs(x) < hx && Math.abs(y - yc) < hy) { z = Math.min(z, zp); inCav = 1; }
        bp.setXYZ(i, x, y, z);
        const t = y / H + 0.5;
        tmp.copy(top).lerp(mid, smooth(0.2, 0.75, 1 - t)).lerp(low, smooth(0.6, 1.0, 1 - t));
        const n = 0.88 + 0.12 * Math.sin(x * 90 + y * 47) * Math.sin(z * 71 - y * 60);
        tmp.multiplyScalar(n);
        tmp.offsetHSL(hue, 0, 0);
        if (inCav) tmp.copy(flesh).multiplyScalar(0.8 + 0.2 * Math.sin(x * 120 + y * 80));
        cols.push(tmp.r, tmp.g, tmp.b);
      }
      bg.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
      bg.computeVertexNormals();
      body = new THREE.Mesh(bg, skinMat);
    } else {
      // a leaf-screen: a flat blade with the screen set into it
      H = Math.max(hs * 2.2, 0.32);
      const tc = 0.42;
      yc = H / 2 - tc * H;
      const wf = (t: number) => Math.pow(Math.max(0, Math.sin(Math.PI * Math.pow(t, 0.8))), 0.75);
      let fmin = 1;
      for (let k = -10; k <= 10; k++) fmin = Math.min(fmin, wf(clamp(tc + (k / 10) * (hy / H), 0.03, 0.97)));
      Rmax = (ws + 0.07) / Math.max(0.2, fmin) / 2;
      zp = 0.003;
      const rows = 26, cl = 10, lp: number[] = [], lu: number[] = [], li: number[] = [];
      for (let i = 0; i <= rows; i++) {
        const t = i / rows, w = Rmax * wf(t);
        for (let c = 0; c <= cl; c++) {
          const cc = (c / cl) * 2 - 1, x = cc * w;
          const bend = -0.55 * Math.max(0, Math.abs(x) - hx) - 0.35 * Math.max(0, t - 0.75) ** 2 * 2;
          lp.push(x, H / 2 - t * H, bend + 0.012 * Math.sin(i * 1.3 + c));
          lu.push(c / cl, 1 - t);
        }
      }
      for (let i = 0; i < rows; i++) for (let c = 0; c < cl; c++) {
        const p = i * (cl + 1) + c;
        li.push(p, p + cl + 1, p + 1, p + 1, p + cl + 1, p + cl + 2);
      }
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
      lg.setAttribute('uv', new THREE.Float32BufferAttribute(lu, 2));
      lg.setIndex(li); lg.computeVertexNormals();
      body = new THREE.Mesh(lg, leafBladeMat);
      const frame = new THREE.Mesh(new THREE.ShapeGeometry(makeShape('round', ws + 0.024, hs + 0.024, 1), 8), leafFrameMat);
      frame.position.set(0, yc, 0.003);
      body.add(frame);
      this.leaf = true;
    }
    this.width = Rmax * 2; this.height = H;
    body.castShadow = true;

    const fg = new THREE.ShapeGeometry(makeShape('round', ws, hs, 1), 10);
    const pos = fg.attributes.position, uv = fg.attributes.uv;
    for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / ws + 0.5, pos.getY(i) / hs + 0.5);
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uTex: { value: item.texture }, uTex2: { value: item.texture },
        uMix: { value: 0 }, uGlitch: { value: 0 }, uTime: { value: 0 }, uSeed: { value: item.id * 1.7 }, uGlow: { value: 0.15 },
      },
      vertexShader: VERT, fragmentShader: FRAG,
    });
    this.face = new THREE.Mesh(fg, this.mat);
    this.face.position.set(0, yc, zp + (leafy ? 0.005 : 0.004));

    // moss and torn flesh around the lip
    const lip = new THREE.Group();
    const lipM = new THREE.MeshStandardMaterial({ color: 0x4f6b2a, roughness: 1 });
    const nM = 10 + Math.floor(r() * 8);
    for (let i = 0; i < nM; i++) {
      const per = r() * 2 * (hx + hy);
      let px: number, py: number;
      if (per < hx) { px = -hx + per * 2; py = hy; } else if (per < hx + hy) { px = hx; py = hy - (per - hx) * 2; } else if (per < 2 * hx + hy) { px = hx - (per - hx - hy) * 2; py = -hy; } else { px = -hx; py = -hy + (per - 2 * hx - hy) * 2; }
      const mo = new THREE.Mesh(new THREE.SphereGeometry(0.006 + r() * 0.009, 6, 5), lipM);
      mo.scale.set(1, 1, 0.6); mo.position.set(px, yc + py, zp + 0.006);
      lip.add(mo);
    }
    for (let i = 0; i < 4; i++) {      // thin roots creeping over the skin
      const x0 = (r() > 0.5 ? 1 : -1) * hx, y0 = (r() - 0.5) * hy * 2;
      const rt = new THREE.Mesh(new THREE.CylinderGeometry(0.0012, 0.0018, 0.05 + r() * 0.05, 4), new THREE.MeshStandardMaterial({ color: 0x3a2a1a, roughness: 1 }));
      rt.position.set(x0 * 1.05, yc + y0, zp + 0.02); rt.rotation.z = (r() - 0.5) * 1.2;
      lip.add(rt);
    }

    // stem: three flexing segments with little nodes, one small leaf
    const L = 0.22 + r() * 0.22, l = L / 3;
    let parent: THREE.Object3D = this.root;
    for (let i = 0; i < 3; i++) {
      const seg = new THREE.Group();
      seg.position.y = i === 0 ? 0 : -l;
      seg.rotation.x = RESTS[i];
      const rad0 = 0.016 - i * 0.002, rad1 = 0.013 - i * 0.002;
      const g = new THREE.CylinderGeometry(rad1, rad0, l, 7); g.translate(0, -l / 2, 0);
      const m = new THREE.Mesh(g, stemMat);
      const node = new THREE.Mesh(new THREE.SphereGeometry(rad1 * 1.3, 7, 5), stemMat);
      node.position.y = -l;
      seg.add(m, node);
      parent.add(seg);
      this.chain.push(seg);
      parent = seg;
    }
    const lf = new THREE.Mesh(SEPAL_GEO, sepalMat);
    lf.scale.setScalar(0.1 + r() * 0.04);
    lf.position.set(0, -l * 0.7, 0.01);
    lf.quaternion.setFromUnitVectors(UP, new THREE.Vector3(0.7, 0.55, 0.45).normalize());
    this.chain[1].add(lf);
    const knot = new THREE.Mesh(new THREE.SphereGeometry(0.027, 8, 6), knotMat);
    knot.scale.set(1, 0.8, 1);
    this.root.add(knot);

    // the fruit hangs from the end of the stem, with a calyx of sepals at the top
    this.screenGroup.position.y = -l - H / 2 * 0.97;
    this.screenGroup.add(body, this.face, lip);
    for (let i = 0; i < (leafy ? 0 : 5); i++) {
      const a = (i / 5) * Math.PI * 2 + r() * 0.3;
      const sepal = new THREE.Mesh(SEPAL_GEO, sepalMat);
      sepal.scale.setScalar(0.05 + Math.min(Rmax, 0.12) * 0.25);
      sepal.position.set(Math.sin(a) * 0.01, H / 2 * 0.985, Math.cos(a) * 0.01);
      sepal.quaternion.setFromUnitVectors(UP, new THREE.Vector3(Math.sin(a) * 0.55, -0.75, Math.cos(a) * 0.55).normalize());
      this.screenGroup.add(sepal);
    }
    parent.add(this.screenGroup);

    // face outward from the trunk
    const out = new THREE.Vector3(parentWorldPos.x, 0, parentWorldPos.z);
    if (out.lengthSq() < 0.01) out.set(0, 0, 1);
    out.normalize();
    this.outYaw = Math.atan2(out.x, out.z);
    this.root.rotation.y = this.outYaw;
    this.root.scale.setScalar(0.001);
    socket.obj.add(this.root);
    socket.hanger = this;
  }

  /** World position of the picture centre (for the artist to reach for). */
  centerWorld(out = new THREE.Vector3()) {
    return this.face.getWorldPosition(out);
  }

  get isGrown() { return this.growT >= 1; }
  finishGrowth() { this.growT = 1; this.root.scale.setScalar(1); this.mat.uniforms.uGlow.value = 1; }

  pulse(strength = 1) { this.glitch = Math.max(this.glitch, strength); }

  setNext(tex: THREE.Texture) {
    this.pendingTex = tex;
    this.mat.uniforms.uTex2.value = tex;
    this.mixT = 0;
  }

  /** The fruit ripens and drops: the stem lets go and the screen falls. */
  release(scene: THREE.Scene) {
    if (this.socket) { this.socket.hanger = null; this.socket = null; }
    this.sceneRef = scene;
    scene.attach(this.screenGroup);
    this.root.removeFromParent();
    this.fallen = true; this.st = 'fall';
    this.vy = 0.3;
    this.spin.set((Math.random() - 0.5) * 3, (Math.random() - 0.5) * 3, (Math.random() - 0.5) * 3);
  }

  /** Resting on the floor and free to be picked up. */
  get isResting() { return this.fallen && this.st === 'fall' && !this.claimed && this.rest > 0.8; }

  /** Pick up into the artist's hand (anchor lives in the artist's frame). */
  grab(anchor: THREE.Object3D) {
    this.st = 'carry'; this.tw = 0;
    anchor.attach(this.screenGroup);
    this.twFrom.copy(this.screenGroup.position);
    this.twTo.set(0, 0, 0);
    this.screenGroup.scale.setScalar(0.55 / 0.92);
  }

  /** Let go over the incinerator: arc into the mouth. */
  incinerate(to: THREE.Vector3) {
    if (!this.sceneRef) return;
    this.sceneRef.attach(this.screenGroup);
    this.st = 'burn'; this.tw = 0;
    this.twFrom.copy(this.screenGroup.position);
    this.twTo.copy(to);
  }

  dispose() {
    this.screenGroup.removeFromParent();
    this.root.removeFromParent();
    this.mat.dispose();
  }

  update(dt: number, t: number) {
    const u = this.mat.uniforms;
    u.uTime.value = t;
    this.glitch = Math.max(0, this.glitch - dt * 0.55);
    u.uGlitch.value = this.glitch;
    if (this.mixT >= 0) {
      this.mixT += dt / 3.2;
      u.uMix.value = Math.min(1, this.mixT);
      if (this.mixT >= 1 && this.pendingTex) {
        u.uTex.value = this.pendingTex;
        u.uMix.value = 0; this.mixT = -1;
        this.pendingTex = null;
      }
    }

    if (this.fallen) {
      const g = this.screenGroup;
      if (this.st === 'carry') {
        this.tw = Math.min(1, this.tw + dt / 0.5);
        const e = smooth(0, 1, this.tw);
        g.position.lerpVectors(this.twFrom, this.twTo, e);
        g.rotation.x *= 1 - e * 0.2; g.rotation.y *= 1 - e * 0.2; g.rotation.z *= 1 - e * 0.2;
        return;
      }
      if (this.st === 'burn') {
        this.tw += dt / 1.1;
        const e = Math.min(1, this.tw);
        g.position.lerpVectors(this.twFrom, this.twTo, e);
        g.position.y += Math.sin(e * Math.PI) * 0.35;
        g.rotation.x += dt * 3; g.rotation.z += dt * 2;
        g.scale.setScalar(Math.max(0.15, 0.55 * (1 - e * 0.6)));
        if (e >= 1) { this.disposed = true; this.onBurned?.(); }
        return;
      }
      const lie = this.leaf ? 0.035 : 0.5 * (this.width * Math.cos(1.2) + this.height * Math.sin(1.2)) * 0.9 + 0.02;
      if (g.position.y > lie) {
        this.vy -= 9.8 * dt;
        g.position.y += this.vy * dt;
        g.rotation.x += this.spin.x * dt; g.rotation.y += this.spin.y * dt; g.rotation.z += this.spin.z * dt;
        g.position.addScaledVector(windDir, dt * 0.4);
      } else {
        g.position.y = lie;
        this.rest += dt;
        const tx = this.leaf ? -Math.PI / 2 : 0, tz = this.leaf ? 0 : (this.spin.z > 0 ? 1.2 : -1.2);
        const k = clamp(dt * 8, 0, 1);
        g.rotation.x += (tx - g.rotation.x) * k; g.rotation.z += (tz - g.rotation.z) * k;
      }
      return;
    }

    // growth: a bud swells, the stem lengthens, the picture slowly lights up
    if (this.growT < 1) {
      this.growT = Math.min(1, this.growT + dt / 6);
      const g = this.growT;
      const e = g < 0.85 ? smooth(0, 0.85, g) * 1.04 : 1.04 - 0.04 * smooth(0.85, 1, g);
      this.root.scale.setScalar(Math.max(0.001, e));
      u.uGlow.value = 0.15 + 0.85 * smooth(0.35, 1, g);
    }

    // the whole stem is a spring pendulum pushed by the wind; its bend is shared between the segments
    const p = this.root.getWorldPosition(_v);
    const f = windStrength(t, p.x, p.z) * 0.9 * (0.7 + 0.3 * Math.sin(t * 1.7 + this.phase));
    const c = 0.9;
    this.vx += (f * windDir.x - this.k * this.ax - c * this.vx) * dt;
    this.vz += (f * windDir.z - this.k * this.az - c * this.vz) * dt;
    this.ax += this.vx * dt; this.az += this.vz * dt;
    const cy = Math.cos(this.outYaw), sy = Math.sin(this.outYaw);
    const lx = clamp(this.ax * cy - this.az * sy, -0.7, 0.7), lz = clamp(this.ax * sy + this.az * cy, -0.7, 0.7);
    for (let i = 0; i < 3; i++) {
      this.chain[i].rotation.x = RESTS[i] - lz / 3;
      this.chain[i].rotation.z = lx / 3;
    }
    this.screenGroup.rotation.y = 0.35 * Math.sin(t * 0.23 + this.phase) + windDir.x * 0.1;
  }
}
const _v = new THREE.Vector3();

export class ScreenManager {
  readonly hangers: Hanger[] = [];
  private falling: Hanger[] = [];
  constructor(private scene: THREE.Scene, private sockets: Socket[]) {}

  freeSocket(rand: () => number): Socket | null {
    const free = this.sockets.filter((s) => !s.hanger);
    if (!free.length) return null;
    return free[Math.floor(rand() * free.length)];
  }

  nextFallen(): Hanger | null { return this.falling.find((h) => h.isResting) ?? null; }

  oldest(): Hanger | null {
    return this.hangers.length ? this.hangers.reduce((a, b) => (a.born <= b.born ? a : b)) : null;
  }

  attach(item: Item, socket: Socket, t: number): Hanger {
    socket.obj.updateWorldMatrix(true, false);
    const wp = socket.obj.getWorldPosition(new THREE.Vector3());
    const h = new Hanger(item, socket, wp);
    h.born = t;
    this.hangers.push(h);
    return h;
  }

  drop(h: Hanger) {
    const i = this.hangers.indexOf(h);
    if (i >= 0) this.hangers.splice(i, 1);
    h.release(this.scene);
    this.falling.push(h);
  }

  update(dt: number, t: number) {
    for (const h of this.hangers) h.update(dt, t);
    for (let i = this.falling.length - 1; i >= 0; i--) {
      const h = this.falling[i];
      h.update(dt, t);
      if (h.disposed) { h.dispose(); this.falling.splice(i, 1); }
    }
  }
}
