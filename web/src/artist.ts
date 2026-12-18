import * as THREE from 'three';
import { dreadBump, eyeTexture, metalBump, paintedTexture, skinTexture } from './textures';
import { clamp, rng } from './util';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import headUrl from './artistHead.glb';

const HIP = 0.9;

const skinTex = skinTexture();
const skin = new THREE.MeshStandardMaterial({ map: skinTex, roughness: 0.62, vertexColors: true });
const skinPlain = new THREE.MeshStandardMaterial({ map: skinTex, roughness: 0.65 });
const mb = metalBump(); mb.repeat.set(2, 2);
const metal = new THREE.MeshStandardMaterial({ color: 0xa5acb6, metalness: 0.95, roughness: 0.3, bumpMap: mb, bumpScale: 1.5 });
const metalDark = new THREE.MeshStandardMaterial({ color: 0x40454e, metalness: 0.9, roughness: 0.42, bumpMap: mb, bumpScale: 1 });
const rubber = new THREE.MeshStandardMaterial({ color: 0x141517, roughness: 0.55, metalness: 0.2 });
const glowCyan = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.3, 1.6, 2.2) });
const paintTex = paintedTexture('#17171a', 21, 150);
const jacket = new THREE.MeshStandardMaterial({ map: paintTex, roughness: 0.5, metalness: 0.05, side: THREE.DoubleSide });
const dreadMat = new THREE.MeshStandardMaterial({ color: 0x15110f, roughness: 0.9, bumpMap: dreadBump(), bumpScale: 2 });
const silverMat = new THREE.MeshStandardMaterial({ color: 0xc9ccd2, roughness: 0.55, metalness: 0.25 });
const trousers = new THREE.MeshStandardMaterial({ color: 0x25282e, roughness: 0.9 });
const boot = new THREE.MeshStandardMaterial({ color: 0x1a1816, roughness: 0.5 });

/** Capsule limb with its pivot at the top. Total length = len + 2r. */
function cap(r: number, len: number, mat: THREE.Material) {
  const g = new THREE.CapsuleGeometry(r, len, 5, 12);
  g.translate(0, -(len / 2 + r), 0);
  return new THREE.Mesh(g, mat);
}

interface Arm { pivot: THREE.Group; elbow: THREE.Group; hand: THREE.Mesh }

/** Gaussian bumps on a unit-sphere direction, in object units. */
const BUMPS: [number, number, number, number, number][] = [
  // x, y, z (direction), sigma, amplitude (negative digs in)
  [0.0, 0.02, 1.0, 0.17, 0.016],     // nose
  [0.0, 0.2, 0.98, 0.12, 0.006],     // bridge
  [-0.38, 0.27, 0.88, 0.3, 0.006], [0.38, 0.27, 0.88, 0.3, 0.006],    // brow
  [-0.36, 0.1, 0.92, 0.2, -0.007], [0.36, 0.1, 0.92, 0.2, -0.007],    // sockets
  [-0.62, -0.12, 0.76, 0.28, 0.006], [0.62, -0.12, 0.76, 0.28, 0.006], // cheekbones
  [-0.3, -0.18, 0.93, 0.14, -0.003], [0.3, -0.18, 0.93, 0.14, -0.003], // under-eye / nasolabial
  [0.0, -0.4, 0.93, 0.15, 0.004],    // lips
  [0.0, -0.46, 0.92, 0.07, -0.002],  // mouth line
  [0.0, -0.74, 0.68, 0.24, 0.012],   // chin
  [-0.55, -0.55, 0.6, 0.3, 0.004], [0.55, -0.55, 0.6, 0.3, 0.004],    // jaw
  [-1.0, 0.0, 0.0, 0.2, 0.012], [1.0, 0.0, 0.0, 0.2, 0.012],           // ears
];

function makeHead() {
  const R = 0.105;
  const g = new THREE.SphereGeometry(R, 72, 54);
  const p = g.attributes.position, n = g.attributes.normal;
  const col: number[] = [];
  const d = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    d.set(p.getX(i), p.getY(i), p.getZ(i)).normalize();
    let disp = 0, ao = 0;
    for (const [bx, by, bz, s, a] of BUMPS) {
      const l = Math.hypot(bx, by, bz);
      const dist2 = (d.x - bx / l) ** 2 + (d.y - by / l) ** 2 + (d.z - bz / l) ** 2;
      const w = Math.exp(-dist2 / (2 * s * s));
      disp += a * w;
      if (a < 0) ao += -a * w * 55;
    }
    // narrow the lower face into a jaw
    const jaw = d.y < -0.2 ? 1 - Math.min(0.2, (-d.y - 0.2) * 0.3) : 1;
    const rr = R + disp;
    p.setXYZ(i, d.x * rr * jaw, d.y * rr * 1.12, d.z * rr * 1.03);
    const c = clamp(1 - ao, 0.62, 1);
    col.push(c, c * 0.97, c * 0.95);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  void n;
  return g;
}

/** Half-shell of the head mesh on the right-front: a ragged boundary where skin ends and metal begins. */
function makeMetalHalf(head: THREE.BufferGeometry) {
  const pos = head.attributes.position, idx = head.index!;
  const out: number[] = [];
  const ok = (a: number) => {
    const x = pos.getX(a), y = pos.getY(a), z = pos.getZ(a);
    const edge = 0.004 + 0.012 * Math.sin(y * 150) * Math.cos(z * 90) + 0.01 * Math.sin(y * 60 + 1.0);
    return x > edge && z > -0.03 && y < 0.17;
  };
  for (let i = 0; i < idx.count; i += 3) {
    const a = idx.getX(i), b = idx.getX(i + 1), c = idx.getX(i + 2);
    if (ok(a) && ok(b) && ok(c)) out.push(a, b, c);
  }
  const g = head.clone();
  g.setIndex(out);
  g.deleteAttribute('color');
  const p = g.attributes.position, nn = g.attributes.normal;
  for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) + nn.getX(i) * 0.0025, p.getY(i) + nn.getY(i) * 0.0025, p.getZ(i) + nn.getZ(i) * 0.0025);
  return g;
}

function strand(points: THREE.Vector3[], r0: number, mat: THREE.Material, seg = 14) {
  const curve = new THREE.CatmullRomCurve3(points);
  const g = new THREE.TubeGeometry(curve, seg, r0, 6, false);
  // taper toward the end
  const p = g.attributes.position;
  const rings = seg + 1, per = 7;
  for (let i = 0; i < rings; i++) {
    const t = i / seg, c = curve.getPoint(t), k = 1 - 0.55 * t * t;
    for (let j = 0; j < per; j++) {
      const idx = i * per + j;
      p.setXYZ(idx, c.x + (p.getX(idx) - c.x) * k, c.y + (p.getY(idx) - c.y) * k, c.z + (p.getZ(idx) - c.z) * k);
    }
  }
  const m = new THREE.Mesh(g, mat);
  m.castShadow = true;
  return m;
}

/**
 * The artist. Stylised, mostly organic: sculpted face, black dreadlocks on one side and silver swept hair on
 * the other, round glasses, a red cyborg eye, a paint-splattered leather jacket. The machine part: right half of
 * the face, the right arm and leg and the metal chest. Built from primitives and animated procedurally.
 */
export class Artist {
  readonly group = new THREE.Group();
  private body = new THREE.Group();
  private head = new THREE.Group();
  private armH!: Arm; private armM!: Arm;
  private legs: { thigh: THREE.Group; knee: THREE.Group }[] = [];
  private stilt = new THREE.Group();
  private pole: THREE.Mesh;
  private poleBase: THREE.Mesh;
  private poleRings: THREE.Mesh[] = [];
  private carried: THREE.Mesh | null = null;
  private lens: THREE.Mesh;

  /** Replace the procedural head with the generated GLB head (trimmed above the chest). Falls back silently. */
  private loadScannedHead() {
    new GLTFLoader().load(headUrl, (gltf) => {
      const CUT = 0.355, SC = 0.95, CHIN = 0.425;
      const root = new THREE.Group();
      gltf.scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const g = m.geometry as THREE.BufferGeometry, pos = g.attributes.position;
        const src = g.index ? Array.from(g.index.array as ArrayLike<number>) : Array.from({ length: pos.count }, (_, i) => i);
        const keep: number[] = [];
        for (let i = 0; i < src.length; i += 3) {
          const y = (pos.getY(src[i]) + pos.getY(src[i + 1]) + pos.getY(src[i + 2])) / 3;
          if (y >= CUT) keep.push(src[i], src[i + 1], src[i + 2]);
        }
        if (!keep.length) { m.visible = false; return; }
        g.setIndex(keep);
        m.castShadow = true;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mt of mats) { const sm = mt as THREE.MeshStandardMaterial; if (sm.side !== undefined) sm.side = THREE.DoubleSide; }
      });
      root.add(gltf.scene);
      root.scale.setScalar(SC);
      root.position.y = -CHIN * SC - 0.03;
      for (const c of [...this.head.children]) c.visible = false;
      this.head.add(root);
    }, undefined, () => { /* keep procedural head */ });
  }
  private phase = 0;
  /** Where a carried fruit sits: in front of the human forearm. */
  readonly fruitAnchor = new THREE.Object3D();
  carryingFruit = false;

  // driven by the Director
  walk = 0;
  hover = 0;
  reachTarget: THREE.Vector3 | null = null;
  reach = 0;
  wiggle = 0;
  look: THREE.Vector3 | null = null;

  private qTmp = new THREE.Quaternion();
  private eTmp = new THREE.Euler();
  private vTmp = new THREE.Vector3();
  private vTmp2 = new THREE.Vector3();

  constructor() {
    const r = rng(77);
    this.body.scale.setScalar(0.92);
    this.group.add(this.body);

    // ---- torso: jacket, open at the front over a metal chest ----------------------------------------
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.16, 0.3, 8, 18), jacket);
    torso.scale.set(1.25, 1, 0.82); torso.position.y = HIP + 0.4;
    const hemG = new THREE.CylinderGeometry(0.2, 0.245, 0.3, 20, 1, true);
    const hem = new THREE.Mesh(hemG, jacket); hem.position.y = HIP + 0.05;
    const hips = new THREE.Mesh(new THREE.SphereGeometry(0.14, 14, 10), trousers);
    hips.scale.set(1.3, 0.75, 0.95); hips.position.y = HIP - 0.02;
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.058, 0.13, 12), skinPlain);
    neck.position.y = HIP + 0.8;
    // exposed chest plate
    const chest = new THREE.Group(); chest.position.set(0.0, HIP + 0.5, 0.136);
    const plate = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.23, 0.03), metal);
    chest.add(plate);
    for (let i = 0; i < 4; i++) {
      const rib = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.012, 0.045), metalDark);
      rib.position.y = -0.08 + i * 0.05; chest.add(rib);
    }
    const core = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.02, 14), glowCyan);
    core.rotation.x = Math.PI / 2; core.position.set(0.0, 0.07, 0.02); chest.add(core);
    for (const x of [-0.05, 0.05]) {
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.2, 8), rubber);
      pipe.position.set(x, 0.17, 0.0); pipe.rotation.z = x * 1.5; chest.add(pipe);
    }
    // lapels and collar
    const lapel = (side: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.3, 0.012), jacket);
      m.position.set(side * 0.108, HIP + 0.5, 0.128);
      m.rotation.set(0.0, side * -0.28, side * 0.17);
      return m;
    };
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.083, 0.024, 8, 22, Math.PI * 1.55), jacket);
    collar.rotation.set(Math.PI / 2 - 0.25, 0, Math.PI * 0.725 + Math.PI); collar.position.set(0, HIP + 0.75, -0.012);
    this.body.add(torso, hem, hips, neck, chest, lapel(-1), lapel(1), collar);

    // ---- head -----------------------------------------------------------------------------------------
    this.head.position.set(0, HIP + 0.84, 0);
    const headGeo = makeHead();
    const skull = new THREE.Mesh(headGeo, skin);
    skull.position.y = 0.1;
    const half = new THREE.Mesh(makeMetalHalf(headGeo), metal);
    half.position.y = 0.1;
    this.head.add(skull, half);

    // eyes
    const eyeY = 0.1 + 0.105 * 1.12 * 0.1 + 0.001, eyeZ = 0.104;
    const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.0145, 14, 10), new THREE.MeshStandardMaterial({ map: eyeTexture(), roughness: 0.2 }));
    eyeL.position.set(-0.038, eyeY, eyeZ);
    this.lens = new THREE.Mesh(new THREE.SphereGeometry(0.0155, 14, 10), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.04, 0.02), toneMapped: false }));
    this.lens.position.set(0.038, eyeY, eyeZ);
    const housing = new THREE.Mesh(new THREE.TorusGeometry(0.0165, 0.0045, 8, 18), metalDark);
    housing.position.set(0.038, eyeY, eyeZ + 0.011);
    const lid = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.004, 0.012), skinPlain);
    lid.position.set(-0.038, eyeY + 0.012, eyeZ + 0.004);
    this.head.add(eyeL, this.lens, housing, lid);

    // round glasses
    const rim = (x: number) => {
      const m = new THREE.Mesh(new THREE.TorusGeometry(0.0285, 0.0032, 8, 28), rubber);
      m.position.set(x, eyeY, 0.128);
      const lensG = new THREE.Mesh(new THREE.CircleGeometry(0.0285, 24), new THREE.MeshStandardMaterial({ color: 0x9fb4c4, transparent: true, opacity: 0.12, roughness: 0.05, metalness: 0.3 }));
      lensG.position.set(x, eyeY, 0.1285);
      this.head.add(m, lensG);
    };
    rim(-0.038); rim(0.038);
    const bridge = new THREE.Mesh(new THREE.TorusGeometry(0.01, 0.0028, 6, 10, Math.PI), rubber);
    bridge.position.set(0, eyeY + 0.002, 0.13);
    this.head.add(bridge);
    for (const s of [-1, 1]) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.003, 0.12), rubber);
      arm.position.set(s * 0.0715, eyeY, 0.066); arm.rotation.y = s * 0.02;
      this.head.add(arm);
    }

    // mouth: dark line to give the lips a read
    const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.003, 0.004), new THREE.MeshBasicMaterial({ color: 0x4a2623 }));
    mouth.position.set(0, 0.1 - 0.105 * 1.12 * 0.46 + 0.006, 0.0985);
    this.head.add(mouth);

    // hair: left black dreadlocks, right silver, swept back
    const capGeo = (start: number) => {
      const g = new THREE.SphereGeometry(0.1125, 28, 14, start, Math.PI, 0, Math.PI * 0.56);
      return g;
    };
    const capL = new THREE.Mesh(capGeo(-Math.PI / 2), dreadMat);
    const capR = new THREE.Mesh(capGeo(Math.PI / 2), silverMat);
    for (const c of [capL, capR]) { c.scale.set(1, 1.12, 1.06); c.position.set(0, 0.106, -0.014); c.rotation.x = -0.32; c.castShadow = true; this.head.add(c); }
    const root = new THREE.Vector3();
    for (let i = 0; i < 26; i++) {
      // left side: black dreads, hanging from the scalp
      const th = 0.25 + r() * 1.05, ph = -Math.PI / 2 + (i % 13) / 12 * Math.PI + (r() - 0.5) * 0.1;
      const R = 0.108;
      root.set(-Math.cos(ph) * Math.sin(th) * R * 0.95, 0.1 + Math.cos(th) * R * 1.1, Math.sin(ph) * Math.sin(th) * R * 1.0 - 0.014);
      if (root.x > -0.015) root.x = -0.015 - r() * 0.02;
      const out = new THREE.Vector3(root.x, 0, root.z - 0.005).normalize();
      const len = 0.16 + r() * 0.2, pts: THREE.Vector3[] = [root.clone()];
      let cur = root.clone();
      for (let k = 1; k <= 4; k++) {
        cur = cur.clone().addScaledVector(out, 0.012 * (5 - k) * 0.5).add(new THREE.Vector3((r() - 0.5) * 0.02, -len / 4, (r() - 0.5) * 0.02 - 0.004));
        if (k === 1) cur.addScaledVector(out, 0.012);
        pts.push(cur);
      }
      this.head.add(strand(pts, 0.0048 + r() * 0.0022, dreadMat));
    }
    for (let i = 0; i < 34; i++) {
      // right side: silver, swept back and slightly up, like a flowing wave
      const th = 0.15 + r() * 1.1, ph = Math.PI / 2 + (i % 17) / 16 * Math.PI + (r() - 0.5) * 0.12;
      const R = 0.109;
      root.set(-Math.cos(ph) * Math.sin(th) * R, 0.1 + Math.cos(th) * R * 1.12, Math.sin(ph) * Math.sin(th) * R * 1.04 - 0.014);
      if (root.x < 0.012) root.x = 0.012 + r() * 0.02;
      const back = 0.14 + r() * 0.12;
      const pts = [root.clone()];
      for (let k = 1; k <= 4; k++) {
        const t = k / 4;
        pts.push(root.clone().add(new THREE.Vector3(0.01 * t + (r() - 0.5) * 0.01, -0.02 * t * t + 0.012 * Math.sin(t * 3.1), -back * t + 0.0)));
      }
      this.head.add(strand(pts, 0.0034, silverMat, 10));
    }
    this.body.add(this.head);
    this.loadScannedHead();

    // ---- arms ------------------------------------------------------------------------------------------
    const mkArm = (side: number, machine: boolean): Arm => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.215, HIP + 0.66, 0);
      const elbow = new THREE.Group(); elbow.position.y = -0.294;
      let hand: THREE.Mesh;
      if (machine) {
        // the sleeve is torn away: bare metal arm with pistons and cables
        pivot.add(cap(0.05, 0.2, metal));
        const sh = new THREE.Mesh(new THREE.SphereGeometry(0.062, 14, 10), jacket); sh.position.y = -0.0; pivot.add(sh);
        const pst = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.22, 6), metalDark);
        pst.position.set(0, -0.15, 0.055); pivot.add(pst);
        elbow.add(cap(0.04, 0.19, metal));
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.046, 0.007, 6, 16), glowCyan);
        ring.rotation.x = Math.PI / 2; elbow.add(ring);
        const piston = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.2, 6), metalDark);
        piston.position.set(0, -0.14, 0.05); elbow.add(piston);
        const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.3, 5), rubber);
        cable.position.set(-0.035, -0.0, -0.03); cable.rotation.z = 0.12; elbow.add(cable);
        hand = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.08, 0.04), metal);
        for (let i = -1.5; i <= 1.5; i++) {
          const f = new THREE.Mesh(new THREE.CapsuleGeometry(0.0075, 0.065, 3, 6), metalDark);
          f.position.set(i * 0.02, -0.07, 0.004); hand.add(f);
        }
      } else {
        pivot.add(cap(0.05, 0.2, jacket));
        elbow.add(cap(0.044, 0.19, jacket));
        const cuff = new THREE.Mesh(new THREE.TorusGeometry(0.041, 0.009, 6, 14), jacket);
        cuff.rotation.x = Math.PI / 2; cuff.position.y = -0.23; elbow.add(cuff);
        hand = new THREE.Mesh(new THREE.SphereGeometry(0.04, 12, 10), skinPlain);
        hand.scale.set(0.95, 1.05, 0.62);
        for (let i = -1.5; i <= 1.5; i++) {
          const f = new THREE.Mesh(new THREE.CapsuleGeometry(0.0085, 0.05, 3, 6), skinPlain);
          f.position.set(i * 0.0185, -0.05, 0.004); f.scale.set(1, 1, 1.4); hand.add(f);
        }
        const th = new THREE.Mesh(new THREE.CapsuleGeometry(0.009, 0.035, 3, 6), skinPlain);
        th.position.set(0.04, -0.01, 0.01); th.rotation.z = -0.8; hand.add(th);
      }
      hand.position.y = -0.31;
      elbow.add(hand);
      pivot.add(elbow);
      this.body.add(pivot);
      return { pivot, elbow, hand };
    };
    this.armH = mkArm(-1, false);
    this.armM = mkArm(1, true);
    this.fruitAnchor.position.set(0, -0.3, 0.13);
    this.armH.elbow.add(this.fruitAnchor);

    // ---- legs: left is trousers and boot, right is machine ----------------------------------------------
    for (const side of [-1, 1]) {
      const machine = side === 1;
      const thigh = new THREE.Group();
      thigh.position.set(side * 0.09, HIP - 0.02, 0);
      const knee = new THREE.Group(); knee.position.y = -0.45;
      if (machine) {
        thigh.add(cap(0.075, 0.3, trousers));
        knee.add(cap(0.052, 0.27, metal));
        const piston = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.3, 6), metalDark);
        piston.position.set(0, -0.2, -0.065); knee.add(piston);
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.057, 0.009, 6, 14), glowCyan);
        ring.rotation.x = Math.PI / 2; ring.position.y = -0.02; knee.add(ring);
        const foot = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.05, 0.23), metalDark);
        foot.position.set(0, -0.415, 0.05); knee.add(foot);
      } else {
        thigh.add(cap(0.075, 0.3, trousers));
        knee.add(cap(0.058, 0.27, trousers));
        const foot = new THREE.Mesh(new THREE.CapsuleGeometry(0.05, 0.14, 4, 10), boot);
        foot.rotation.x = Math.PI / 2; foot.scale.set(1, 1, 0.65);
        foot.position.set(0, -0.405, 0.055); knee.add(foot);
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.06, 0.13, 12), boot);
        shaft.position.y = -0.34; knee.add(shaft);
      }
      thigh.add(knee);
      this.body.add(thigh);
      this.legs.push({ thigh, knee });
    }

    // ---- stilt: his machine leg extends as a pole to reach the high branches ------------------------
    this.stilt.position.set(0.083, 0, 0.046);
    this.pole = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 1, 10), metal);
    this.poleBase = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.12, 0.03, 18), metalDark);
    for (let i = 0; i < 3; i++) {
      const rg = new THREE.Mesh(new THREE.TorusGeometry(0.03, 0.01, 6, 12), metalDark);
      rg.rotation.x = Math.PI / 2; this.poleRings.push(rg); this.stilt.add(rg);
    }
    this.stilt.add(this.pole, this.poleBase);
    this.group.add(this.stilt);

    this.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).castShadow = true; });
  }

  setCarry(tex: THREE.Texture | null, aspect = 1) {
    if (this.carried) { this.carried.removeFromParent(); this.carried.geometry.dispose(); this.carried = null; }
    if (!tex) return;
    // he carries a seed-screen: a small glowing picture
    const h = 0.13, w = h * aspect;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, toneMapped: false }));
    m.position.set(0, 0.0, 0.07);
    m.rotation.set(-0.4, 0, 0);
    this.armH.hand.add(m);
    this.carried = m;
  }
  get isCarrying() { return !!this.carried; }

  private aimArm(arm: Arm, target: THREE.Vector3, dt: number) {
    const local = this.body.worldToLocal(this.vTmp.copy(target));
    const dir = local.sub(arm.pivot.position).normalize();
    this.qTmp.setFromUnitVectors(this.vTmp2.set(0, -1, 0), dir);
    arm.pivot.quaternion.slerp(this.qTmp, clamp(dt * 6, 0, 1));
    arm.elbow.rotation.x += (-0.08 - arm.elbow.rotation.x) * clamp(dt * 6, 0, 1);
  }

  update(dt: number, t: number) {
    const lift = this.group.position.y;
    this.phase += dt * (3 + this.walk * 5) * (this.walk > 0.02 ? 1 : 0.2);
    const w = this.walk * (1 - this.hover);
    const s = Math.sin(this.phase);
    const idle = Math.sin(t * 1.3) * 0.5;

    this.body.position.y = Math.abs(Math.cos(this.phase)) * 0.04 * w + idle * 0.004;
    this.body.rotation.z = Math.sin(this.phase) * 0.03 * w;

    this.legs.forEach((l, i) => {
      const sgn = i === 0 ? 1 : -1;
      let swing = s * sgn * 0.75 * w;
      let bend = Math.max(0, -Math.sin(this.phase + (sgn > 0 ? 0.9 : 0.9 + Math.PI))) * 0.9 * w + 0.02;
      if (this.hover > 0.01) {
        const tuck = i === 0 ? this.hover : 0;
        swing = swing * (1 - tuck) + (-0.85 + Math.sin(t * 1.5) * 0.04) * tuck;
        bend = bend * (1 - tuck) + 1.55 * tuck;
      }
      l.thigh.rotation.x += (swing - l.thigh.rotation.x) * clamp(dt * 12, 0, 1);
      l.knee.rotation.x += (bend - l.knee.rotation.x) * clamp(dt * 12, 0, 1);
    });

    const showStilt = lift > 0.04;
    this.stilt.visible = showStilt;
    if (showStilt) {
      this.pole.scale.y = lift;
      this.pole.position.y = -lift / 2 - 0.02;
      this.poleBase.position.y = -lift + 0.015;
      this.poleRings.forEach((rg, i) => (rg.position.y = -lift * (0.25 + i * 0.25)));
    }

    const carrying = this.carried !== null || this.carryingFruit;
    const hX = carrying ? -1.05 : -s * 0.6 * w + idle * 0.03;
    const hE = carrying ? -1.0 : -0.2 - Math.max(0, s) * 0.3 * w;
    this.armH.pivot.quaternion.slerp(this.qTmp.setFromEuler(this.eTmp.set(hX, 0, -0.05)), clamp(dt * 8, 0, 1));
    this.armH.elbow.rotation.x += (hE - this.armH.elbow.rotation.x) * clamp(dt * 8, 0, 1);

    if (this.reachTarget && this.reach > 0.01) {
      this.aimArm(this.armM, this.reachTarget, dt);
      this.armM.hand.rotation.z = Math.sin(t * 38) * 0.35 * this.wiggle;
      this.armM.hand.rotation.x = Math.sin(t * 31 + 1) * 0.25 * this.wiggle;
    } else {
      const mt = s * 0.6 * w + idle * 0.03;
      this.armM.pivot.quaternion.slerp(this.qTmp.setFromEuler(this.eTmp.set(mt, 0, 0.05)), clamp(dt * 8, 0, 1));
      this.armM.elbow.rotation.x += ((-0.2 - Math.max(0, -s) * 0.3 * w) - this.armM.elbow.rotation.x) * clamp(dt * 8, 0, 1);
      this.armM.hand.rotation.set(0, 0, 0);
    }

    const tgtYaw = this.look ? this.lookYaw() : Math.sin(t * 0.4) * 0.35;
    const tgtPitch = this.look ? this.lookPitch() : Math.sin(t * 0.31) * 0.08;
    this.head.rotation.y += (tgtYaw - this.head.rotation.y) * clamp(dt * 4, 0, 1);
    this.head.rotation.x += (tgtPitch - this.head.rotation.x) * clamp(dt * 4, 0, 1);
    this.lens.scale.setScalar(1 + 0.12 * Math.sin(t * 3));
  }

  private lookYaw() {
    const l = this.group.worldToLocal(this.vTmp.copy(this.look!));
    return clamp(Math.atan2(l.x, l.z), -0.9, 0.9);
  }
  private lookPitch() {
    const l = this.group.worldToLocal(this.vTmp.copy(this.look!));
    return clamp(-Math.atan2(l.y - 1.7, Math.hypot(l.x, l.z)), -0.6, 0.6);
  }
}
