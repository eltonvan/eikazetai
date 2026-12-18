import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { leafGeometry } from './tree';
import { concreteTextures, glowSprite, leafTexture, paintedTexture, plasterBump, soilTexture, woodTexture } from './textures';
import { rng } from './util';
import { windDir, windStrength } from './wind';

/** The gallery: a white room, very high ceiling, tall windows, daylight, polished concrete floor. */
export const ROOM = { halfX: 12, halfZ: 16, height: 12 };
export const INCINERATOR = new THREE.Vector3(10.3, 0, -12.2);
export const BED_RADIUS = 1.3;

const WALL_T = 0.5;

function wallMesh(length: number, height: number, holes: { x: number; y: number; w: number; h: number }[], mat: THREE.Material) {
  const s = new THREE.Shape();
  s.moveTo(-length / 2, 0); s.lineTo(length / 2, 0); s.lineTo(length / 2, height); s.lineTo(-length / 2, height); s.closePath();
  for (const o of holes) {
    const p = new THREE.Path();
    p.moveTo(o.x - o.w / 2, o.y); p.lineTo(o.x + o.w / 2, o.y); p.lineTo(o.x + o.w / 2, o.y + o.h); p.lineTo(o.x - o.w / 2, o.y + o.h); p.closePath();
    s.holes.push(p);
  }
  const g = new THREE.ExtrudeGeometry(s, { depth: WALL_T, bevelEnabled: false });
  g.translate(0, 0, -WALL_T / 2);
  const m = new THREE.Mesh(g, mat);
  m.castShadow = true; m.receiveShadow = true;
  return m;
}

export class World {
  readonly scene = new THREE.Scene();
  readonly sun: THREE.DirectionalLight;
  private dust: THREE.Points;
  private dustBase: Float32Array;
  private halos: THREE.Sprite[] = [];

  constructor(readonly lowPower: boolean) {
    const scene = this.scene;
    const { halfX, halfZ, height } = ROOM;
    const r = rng(9);

    // --- the outside: an urban street, seen through the windows ---------------------------------
    const skyGeo = new THREE.SphereGeometry(300, 24, 16);
    const col: number[] = [];
    const sp = skyGeo.attributes.position;
    const c = new THREE.Color(), top = new THREE.Color(0x7f9cbd), hor = new THREE.Color(0xe3e7ea);
    for (let i = 0; i < sp.count; i++) {
      const y = sp.getY(i) / 300;
      c.copy(hor).lerp(top, Math.pow(Math.min(1, Math.max(0, y) * 1.4), 0.7));
      col.push(c.r, c.g, c.b);
    }
    skyGeo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    scene.add(new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, toneMapped: false, fog: false })));
    // asphalt street with lane markings and pavements
    const streetC = document.createElement('canvas'); streetC.width = 256; streetC.height = 256;
    {
      const g = streetC.getContext('2d')!;
      g.fillStyle = '#4b4e53'; g.fillRect(0, 0, 256, 256);
      for (let i = 0; i < 2500; i++) { g.fillStyle = `rgba(${r() > 0.5 ? 255 : 0},${r() > 0.5 ? 255 : 0},${r() > 0.5 ? 255 : 0},0.05)`; g.fillRect(r() * 256, r() * 256, 2, 2); }
      g.fillStyle = '#d8d8d0'; g.fillRect(124, 20, 8, 90); g.fillRect(124, 146, 8, 90);
    }
    const streetT = new THREE.CanvasTexture(streetC); streetT.wrapS = streetT.wrapT = THREE.RepeatWrapping; streetT.colorSpace = THREE.SRGBColorSpace;
    for (const side of [-1, 1]) {
      const road = new THREE.Mesh(new THREE.PlaneGeometry(14, 400), new THREE.MeshBasicMaterial({ map: streetT }));
      road.rotation.x = -Math.PI / 2; road.position.set(side * 27, -0.42, 0);
      streetT.repeat.set(1, 60);
      scene.add(road);
      const walk = new THREE.Mesh(new THREE.PlaneGeometry(6, 400), new THREE.MeshBasicMaterial({ color: 0x9a9c9e }));
      walk.rotation.x = -Math.PI / 2; walk.position.set(side * 19, -0.4, 0);
      scene.add(walk);
    }
    const southRoad = new THREE.Mesh(new THREE.PlaneGeometry(400, 14), new THREE.MeshBasicMaterial({ color: 0x4b4e53 }));
    southRoad.rotation.x = -Math.PI / 2; southRoad.position.set(0, -0.42, 27);
    scene.add(southRoad);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(900, 900), new THREE.MeshBasicMaterial({ color: 0x77797b }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -0.45;
    scene.add(ground);
    // building facades
    const facade = (seed: number, tint: string) => {
      const rr = rng(seed), cv = document.createElement('canvas'); cv.width = 256; cv.height = 512;
      const g = cv.getContext('2d')!;
      g.fillStyle = tint; g.fillRect(0, 0, 256, 512);
      for (let i = 0; i < 1800; i++) { g.fillStyle = `rgba(0,0,0,${rr() * 0.06})`; g.fillRect(rr() * 256, rr() * 512, 3, 3); }
      const cols = 5 + Math.floor(rr() * 3), rows = 14;
      for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
        const lit = rr() > 0.82;
        g.fillStyle = lit ? '#f2e2b0' : (rr() > 0.5 ? '#5a6a7c' : '#3f4c5c');
        g.fillRect(8 + x * (240 / cols), 10 + y * 36, 240 / cols - 10, 24);
      }
      const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
    };
    const tints = ['#c9c0b2', '#b4a99a', '#d6d2c8', '#a9a39a', '#bfb5a8', '#9c8f80'];
    const faceMats = tints.map((t, i) => new THREE.MeshBasicMaterial({ map: facade(40 + i, t) }));
    const roofMat = new THREE.MeshBasicMaterial({ color: 0x77716a });
    for (const side of [-1, 1]) {
      let z = -150;
      while (z < 150) {
        const w = 14 + r() * 16, h = 18 + r() * 46, depth = 16 + r() * 8;
        const m = faceMats[Math.floor(r() * faceMats.length)];
        const b = new THREE.Mesh(new THREE.BoxGeometry(depth, h, w), [m, m, roofMat, roofMat, m, m]);
        const tx = m.map!.clone(); tx.needsUpdate = true; tx.wrapS = tx.wrapT = THREE.RepeatWrapping; tx.repeat.set(w / 16, h / 30);
        const mm = new THREE.MeshBasicMaterial({ map: tx });
        b.material = [mm, mm, roofMat, roofMat, mm, mm];
        b.position.set(side * (44 + depth / 2 + r() * 6), h / 2 - 0.45, z + w / 2);
        scene.add(b);
        z += w + 1 + r() * 3;
      }
    }
    // the south side: one row of buildings across the street
    {
      let x = -150;
      while (x < 150) {
        const w = 14 + r() * 16, h = 16 + r() * 40, depth = 16;
        const m = faceMats[Math.floor(r() * faceMats.length)];
        const tx = m.map!.clone(); tx.needsUpdate = true; tx.wrapS = tx.wrapT = THREE.RepeatWrapping; tx.repeat.set(w / 16, h / 30);
        const mm = new THREE.MeshBasicMaterial({ map: tx });
        const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, depth), [mm, mm, roofMat, roofMat, mm, mm]);
        b.position.set(x + w / 2, h / 2 - 0.45, 40 + depth / 2 + r() * 4);
        scene.add(b);
        x += w + 1 + r() * 3;
      }
    }
    // street trees and lamp posts
    const poleM = new THREE.MeshBasicMaterial({ color: 0x2a2d31 });
    for (const side of [-1, 1]) for (let z = -120; z <= 120; z += 14) {
      const lp = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 8, 6), poleM);
      lp.position.set(side * 21.5, 3.5, z); scene.add(lp);
      const tr = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.2, 3, 5), new THREE.MeshBasicMaterial({ color: 0x5a5148 }));
      tr.position.set(side * 17, 1.1, z + 7);
      const cr = new THREE.Mesh(new THREE.IcosahedronGeometry(2.1, 1), new THREE.MeshBasicMaterial({ color: new THREE.Color().setHSL(0.25 + r() * 0.05, 0.3, 0.42 + r() * 0.1) }));
      cr.position.set(side * 17, 3.8, z + 7);
      scene.add(lp, tr, cr);
    }
    // a few parked cars
    const carCols = [0x8a2b2b, 0x2d4a6b, 0xcfcfcf, 0x1d1f22, 0xb29a3a];
    for (const side of [-1, 1]) for (let i = 0; i < 9; i++) {
      const zc = -90 + i * 21 + r() * 8;
      const body = new THREE.Mesh(new THREE.BoxGeometry(2, 0.8, 4.4), new THREE.MeshBasicMaterial({ color: carCols[Math.floor(r() * carCols.length)] }));
      body.position.set(side * (23.2 + r() * 0.3), 0.4, zc);
      const cab = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.7, 2.2), new THREE.MeshBasicMaterial({ color: 0x2b3540 }));
      cab.position.set(body.position.x, 1.15, zc - 0.2);
      scene.add(body, cab);
    }

    // --- room shell -----------------------------------------------------------------------
    const plaster = plasterBump();
    plaster.repeat.set(8, 8);
    const white = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, bumpMap: plaster, bumpScale: 0.35 });
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x1f2326, roughness: 0.5, metalness: 0.5 });

    const addWindows = (wall: THREE.Mesh, holes: { x: number; y: number; w: number; h: number }[]) => {
      for (const o of holes) {
        const f = 0.07, d = 0.1;
        const bar = (w: number, h: number, x: number, y: number) => {
          const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), frameMat);
          b.position.set(x, y, 0); b.castShadow = true; wall.add(b);
        };
        bar(o.w, f, o.x, o.y + f / 2); bar(o.w, f, o.x, o.y + o.h - f / 2);
        bar(f, o.h, o.x - o.w / 2 + f / 2, o.y + o.h / 2); bar(f, o.h, o.x + o.w / 2 - f / 2, o.y + o.h / 2);
        bar(f * 0.7, o.h, o.x, o.y + o.h / 2);
        for (const k of [0.33, 0.66]) bar(o.w, f * 0.7, o.x, o.y + o.h * k);
        const sill = new THREE.Mesh(new THREE.BoxGeometry(o.w + 0.2, 0.08, WALL_T + 0.25), white);
        sill.position.set(o.x, o.y - 0.04, 0.125); wall.add(sill);
      }
    };
    const longHoles = [-10.5, -3.5, 3.5, 10.5].map((z) => ({ x: z, y: 1.0, w: 3.4, h: 8.2 }));
    const west = wallMesh(halfZ * 2, height, longHoles, white);
    west.rotation.y = Math.PI / 2; west.position.set(-halfX - WALL_T / 2, 0, 0);
    addWindows(west, longHoles);
    const east = wallMesh(halfZ * 2, height, longHoles, white);
    east.rotation.y = -Math.PI / 2; east.position.set(halfX + WALL_T / 2, 0, 0);
    addWindows(east, longHoles);
    const shortHoles = [-5, 5].map((x) => ({ x, y: 1.0, w: 3.4, h: 8.2 }));
    const south = wallMesh(halfX * 2 + WALL_T * 2, height, shortHoles, white);
    south.position.set(0, 0, halfZ + WALL_T / 2); south.rotation.y = Math.PI;
    addWindows(south, shortHoles);
    const north = wallMesh(halfX * 2 + WALL_T * 2, height, [], white);
    north.position.set(0, 0, -halfZ - WALL_T / 2);
    scene.add(west, east, south, north);

    // --- ceiling: a grid of glowing diffuse panels, with a few deeper beams ----------------------
    const ceil = new THREE.Mesh(new THREE.PlaneGeometry(halfX * 2, halfZ * 2), new THREE.MeshStandardMaterial({ color: 0xf2f1ee, roughness: 1, side: THREE.DoubleSide }));
    ceil.rotation.x = Math.PI / 2; ceil.position.y = height;
    scene.add(ceil);
    const pitch = 2.0, nx = Math.floor((halfX * 2) / pitch), nz = Math.floor((halfZ * 2) / pitch);
    const panelGeo = new THREE.PlaneGeometry(pitch - 0.14, pitch - 0.14);
    panelGeo.rotateX(Math.PI / 2);
    const panelMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 2.4, 2.4) });
    const panels = new THREE.InstancedMesh(panelGeo, panelMat, nx * nz);
    const mm = new THREE.Matrix4();
    let pi = 0;
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      mm.setPosition(-halfX + pitch * (i + 0.5) + (halfX * 2 - nx * pitch) / 2, height - 0.03, -halfZ + pitch * (j + 0.5) + (halfZ * 2 - nz * pitch) / 2);
      panels.setMatrixAt(pi++, mm);
    }
    scene.add(panels);
    const beamMat = new THREE.MeshStandardMaterial({ color: 0xf4f3f0, roughness: 0.9 });
    for (const z of [-12, -4, 4, 12]) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(halfX * 2, 0.5, 0.3), beamMat);
      b.position.set(0, height - 0.25, z); scene.add(b);
    }

    // --- track lighting: three rails with small spot heads --------------------------------------
    const railMat = new THREE.MeshStandardMaterial({ color: 0x151618, roughness: 0.5, metalness: 0.6 });
    const lensMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 2.8, 2.4) });
    const glow = glowSprite();
    const railY = 9.6;
    for (const x of [-6, 0, 6]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.05, 28), railMat);
      rail.position.set(x, railY, 0); scene.add(rail);
      for (const z of [-12, -4, 4, 12]) {
        const w = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, height - railY, 4), railMat);
        w.position.set(x, railY + (height - railY) / 2, z); scene.add(w);
      }
      for (let z = -12; z <= 12; z += 3.5) {
        const head = new THREE.Group();
        const body = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.05, 0.14, 10), railMat);
        const lens = new THREE.Mesh(new THREE.CircleGeometry(0.045, 10), lensMat);
        lens.position.y = -0.072; lens.rotation.x = Math.PI / 2;
        body.add(lens);
        head.add(body);
        head.position.set(x, railY - 0.1, z);
        head.lookAt(0, 1.5, 0); head.rotateX(-Math.PI / 2);
        // aim the lens at the middle of the room
        head.rotation.set(0, 0, 0); head.lookAt(new THREE.Vector3(0, 2, 0).sub(head.position).multiplyScalar(1).add(head.position));
        head.rotateX(Math.PI / 2);
        scene.add(head);
        const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: 0xfff1dc, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }));
        halo.scale.setScalar(0.5); halo.position.set(x, railY - 0.2, z);
        scene.add(halo); this.halos.push(halo);
      }
    }

    // --- floor: polished concrete ---------------------------------------------------------------
    const ct = concreteTextures();
    ct.color.repeat.set((halfX * 2) / 4, (halfZ * 2) / 4);
    ct.rough.repeat.copy(ct.color.repeat);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(halfX * 2, halfZ * 2), new THREE.MeshStandardMaterial({
      map: ct.color, roughnessMap: ct.rough, roughness: 0.9, metalness: 0.0, envMapIntensity: 0.9,
    }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);
    this.floorGeo = new THREE.PlaneGeometry(halfX * 2, halfZ * 2);

    // dark shadow-gap skirting like the reference
    const gap = new THREE.MeshStandardMaterial({ color: 0x141517, roughness: 0.6 });
    for (const [w, d, x, z] of [[halfX * 2, 0.06, 0, -halfZ], [halfX * 2, 0.06, 0, halfZ], [0.06, halfZ * 2, -halfX, 0], [0.06, halfZ * 2, halfX, 0]] as number[][]) {
      const s = new THREE.Mesh(new THREE.BoxGeometry(w, 0.1, d), gap);
      s.position.set(x, 0.05, z); scene.add(s);
    }

    const darkLegs = new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.6 });
    // --- studio: canvases on easels and a long table of paints ------------------------------------
    const wood = woodTexture(); wood.repeat.set(1, 1);
    const woodMat = new THREE.MeshStandardMaterial({ map: wood, roughness: 0.5, metalness: 0 });
    const easelWood = new THREE.MeshStandardMaterial({ color: 0x8a6a45, roughness: 0.7 });
    const sh = (m: THREE.Object3D) => { m.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; } }); return m; };
    const easel = (x: number, z: number, ry: number, w: number, h: number, seed: number) => {
      const g = new THREE.Group();
      const leg = (px: number, pz: number, tx: number, tz: number, len: number) => {
        const l = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.035, len, 6), easelWood);
        l.position.set((px + tx) / 2, len / 2 * 0.98, (pz + tz) / 2);
        l.lookAt(tx, len, tz); l.rotateX(Math.PI / 2); l.position.set((px + tx) / 2, len / 2, (pz + tz) / 2);
        g.add(l);
      };
      const top = h + 0.9;
      leg(-w * 0.42, 0.55, -w * 0.3, 0, top); leg(w * 0.42, 0.55, w * 0.3, 0, top); leg(0, -0.7, 0, 0, top * 0.98);
      const ledge = new THREE.Mesh(new THREE.BoxGeometry(w * 0.95, 0.06, 0.18), easelWood);
      ledge.position.set(0, 0.85, 0.2); g.add(ledge);
      const tex = paintedTexture('#f1ede4', seed, 70);
      const cv = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.05), [easelWood, easelWood, easelWood, easelWood, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 }), easelWood]);
      cv.position.set(0, 0.88 + h / 2, 0.24); cv.rotation.x = -0.08;
      g.add(cv);
      g.position.set(x, 0, z); g.rotation.y = ry;
      scene.add(sh(g));
    };
    easel(-7.5, -8, 0.5, 2.0, 2.6, 5);
    easel(8, -6, -0.6, 2.4, 1.8, 8);
    easel(-8.5, 6, 1.1, 1.8, 2.4, 12);
    easel(7, 9, -2.4, 2.2, 2.8, 17);
    // long worktable
    {
      const g = new THREE.Group();
      const top = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.09, 1.4), woodMat); top.position.y = 0.9;
      g.add(top);
      for (const [lx, lz] of [[-1.95, -0.6], [1.95, -0.6], [-1.95, 0.6], [1.95, 0.6]]) {
        const l = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.9, 0.09), darkLegs); l.position.set(lx, 0.45, lz); g.add(l);
      }
      const shelf = new THREE.Mesh(new THREE.BoxGeometry(3.9, 0.04, 1.2), woodMat); shelf.position.y = 0.25; g.add(shelf);
      const pc = [0xe8c21a, 0xe0407a, 0x21c4be, 0xff7a1a, 0x4a7bff, 0xd93a3a, 0x6fd16a, 0xf4f1ea];
      // paint cans
      for (let i = 0; i < 9; i++) {
        const c = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.17, 14), new THREE.MeshStandardMaterial({ color: 0xb9bcc0, metalness: 0.8, roughness: 0.4 }));
        c.position.set(-1.8 + i * 0.22, 0.995 + 0.0, -0.45 + (i % 2) * 0.12);
        const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.012, 14), new THREE.MeshStandardMaterial({ color: pc[i % pc.length], roughness: 0.3 }));
        lid.position.y = 0.09; c.add(lid);
        g.add(c);
      }
      // jars with brushes
      for (let i = 0; i < 4; i++) {
        const j = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.06, 0.2, 12), new THREE.MeshStandardMaterial({ color: 0xdfe7ea, transparent: true, opacity: 0.45, roughness: 0.1 }));
        j.position.set(0.3 + i * 0.28, 1.04, -0.35);
        for (let k = 0; k < 5; k++) {
          const b = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.3, 5), new THREE.MeshStandardMaterial({ color: 0x8a6a45 }));
          b.position.set((k - 2) * 0.016, 0.08, (k % 2) * 0.02); b.rotation.set((k - 2) * 0.12, 0, (k - 2) * 0.1);
          const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.004, 0.05, 5), new THREE.MeshStandardMaterial({ color: pc[(i * 5 + k) % pc.length] }));
          tip.position.y = 0.17; b.add(tip); j.add(b);
        }
        g.add(j);
      }
      // palettes with paint blobs
      for (const [px, pz, pr] of [[-0.6, 0.2, 0.3], [0.9, 0.25, -0.5]]) {
        const p = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.012, 24), new THREE.MeshStandardMaterial({ color: 0xe9e2d2, roughness: 0.5 }));
        p.scale.set(1.3, 1, 0.9); p.position.set(px, 0.95, pz); p.rotation.y = pr;
        for (let k = 0; k < 8; k++) {
          const bl = new THREE.Mesh(new THREE.SphereGeometry(0.028 + (k % 3) * 0.006, 8, 6), new THREE.MeshStandardMaterial({ color: pc[k], roughness: 0.25 }));
          bl.scale.y = 0.5; const a = k * 0.7; bl.position.set(Math.cos(a) * 0.2, 0.012, Math.sin(a) * 0.14); p.add(bl);
        }
        g.add(p);
      }
      // paint tubes, rags, a spilled splash, spray cans
      for (let i = 0; i < 12; i++) {
        const t = new THREE.Mesh(new THREE.CapsuleGeometry(0.014, 0.09, 3, 6), new THREE.MeshStandardMaterial({ color: pc[i % pc.length], roughness: 0.4 }));
        t.rotation.set(Math.PI / 2, 0, i * 0.8); t.position.set(-1.7 + i * 0.1, 0.96, 0.5 + (i % 3) * 0.05);
        g.add(t);
      }
      for (let i = 0; i < 3; i++) {
        const sp = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.2, 10), new THREE.MeshStandardMaterial({ color: pc[i + 2], metalness: 0.4, roughness: 0.35 }));
        sp.position.set(1.5 + i * 0.1, 1.05, 0.1 + i * 0.12); g.add(sp);
      }
      const rag = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), new THREE.MeshStandardMaterial({ color: 0xcfc8b8, roughness: 1 }));
      rag.scale.set(1.4, 0.4, 1); rag.position.set(0.0, 0.96, 0.4); g.add(rag);
      const splash = new THREE.Mesh(new THREE.CircleGeometry(0.2, 14), new THREE.MeshStandardMaterial({ color: 0xe0407a, roughness: 0.3 }));
      splash.rotation.x = -Math.PI / 2; splash.position.set(1.0, 0.947, -0.3); splash.scale.set(1.4, 0.8, 1); g.add(splash);
      g.position.set(-8.6, 0, -2.0); g.rotation.y = Math.PI / 2 + 0.08;
      scene.add(sh(g));
      // paint splatters on the floor beneath
      const fl = new THREE.Mesh(new THREE.CircleGeometry(0.45, 16), new THREE.MeshStandardMaterial({ color: 0x21c4be, roughness: 0.3 }));
      fl.rotation.x = -Math.PI / 2; fl.position.set(-7.6, 0.008, -1.0); fl.scale.set(1.6, 1, 1); scene.add(fl);
    }

    // --- the tree grows straight out of the floor: a small patch of broken concrete, soil and moss ----
    const bed = new THREE.Group();
    const soilT = soilTexture(); soilT.repeat.set(2, 2);
    const patch = new THREE.Mesh(new THREE.CircleGeometry(1.25, 40), new THREE.MeshStandardMaterial({ map: soilT, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2 }));
    patch.rotation.x = -Math.PI / 2; patch.position.y = 0.012; patch.scale.set(1, 1.0, 1);
    const pp = patch.geometry.attributes.position;
    for (let i = 1; i < pp.count; i++) { const a = Math.atan2(pp.getY(i), pp.getX(i)); const k = 0.75 + 0.25 * Math.sin(a * 5 + 1) * Math.cos(a * 3); pp.setXY(i, pp.getX(i) * k, pp.getY(i) * k); }
    patch.geometry.computeVertexNormals();
    patch.receiveShadow = true;
    bed.add(patch);
    const slabM = new THREE.MeshStandardMaterial({ color: 0xa9a7a0, roughness: 0.9, flatShading: true });
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * 6.28 + r() * 0.3, d = 1.0 + r() * 0.5, s = 0.1 + r() * 0.2;
      const sl = new THREE.Mesh(new THREE.DodecahedronGeometry(s, 0), slabM);
      sl.scale.y = 0.35; sl.position.set(Math.cos(a) * d, s * 0.25, Math.sin(a) * d); sl.rotation.set(r() * 0.5, r() * 6, r() * 0.5);
      sl.castShadow = true; sl.receiveShadow = true; bed.add(sl);
    }
    for (let i = 0; i < 26; i++) {
      const a = r() * 6.28, d = 0.35 + r() * 0.8, s = 0.07 + r() * 0.16;
      const m = new THREE.Mesh(new THREE.SphereGeometry(s, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(0.25 + r() * 0.06, 0.42, 0.18 + r() * 0.1), roughness: 1 }));
      m.scale.y = 0.45; m.position.set(Math.cos(a) * d, 0.012, Math.sin(a) * d); m.receiveShadow = true;
      bed.add(m);
    }
    const nFern = lowPower ? 40 : 90;
    const frond = leafGeometry();
    const fernMat = new THREE.MeshStandardMaterial({ map: leafTexture(), side: THREE.DoubleSide, roughness: 0.7 });
    const ferns = new THREE.InstancedMesh(frond, fernMat, nFern);
    const q = new THREE.Quaternion(), s3 = new THREE.Vector3(), p3 = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), tmpC = new THREE.Color();
    for (let i = 0; i < nFern; i++) {
      const a = r() * 6.28, d = 0.8 + r() * 0.5;
      p3.set(Math.cos(a) * d, 0.02, Math.sin(a) * d);
      const dir = new THREE.Vector3(Math.cos(a) * (0.6 + r() * 0.5), 0.55 + r() * 0.5, Math.sin(a) * (0.6 + r() * 0.5)).normalize();
      q.setFromUnitVectors(up, dir);
      q.multiply(new THREE.Quaternion().setFromAxisAngle(up, r() * 6.28));
      const s = 0.25 + r() * 0.3;
      s3.set(s * 0.8, s, s * 0.8);
      ferns.setMatrixAt(i, new THREE.Matrix4().compose(p3, q, s3));
      ferns.setColorAt(i, tmpC.setHSL(0.27 + r() * 0.06, 0.5 + r() * 0.2, 0.2 + r() * 0.12));
    }
    ferns.castShadow = true; ferns.receiveShadow = true;
    bed.add(ferns);
    scene.add(bed);

    // --- light -----------------------------------------------------------------------------
    scene.add(new THREE.HemisphereLight(0xffffff, 0xeae6df, 0.9));
    this.sun = new THREE.DirectionalLight(0xfff3e0, 3.6);
    this.sun.position.set(-21, 11, 8.5);
    this.sun.target.position.set(0, 0, 0);
    scene.add(this.sun, this.sun.target);
    if (!lowPower) {
      this.sun.castShadow = true;
      const sc = this.sun.shadow.camera;
      sc.left = -24; sc.right = 24; sc.top = 24; sc.bottom = -24; sc.near = 1; sc.far = 90;
      this.sun.shadow.mapSize.set(2048, 2048);
      this.sun.shadow.bias = -0.0004;
      this.sun.shadow.normalBias = 0.04;
      this.sun.shadow.radius = 3;
    }
    // track spots: warm accents on the tree
    for (const [x, z] of [[-6, 7], [6, 7], [0, -8]] as number[][]) {
      const sl = new THREE.SpotLight(0xfff0dc, 260, 30, 0.42, 0.7, 2);
      sl.position.set(x, railY - 0.2, z);
      sl.target.position.set(0, 2.2, 0);
      scene.add(sl, sl.target);
    }

    // dust motes drifting in the room
    const n = lowPower ? 90 : 240;
    this.dustBase = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      this.dustBase[i * 3] = (r() - 0.5) * (halfX * 2 - 2);
      this.dustBase[i * 3 + 1] = 0.5 + r() * 9;
      this.dustBase[i * 3 + 2] = (r() - 0.5) * (halfZ * 2 - 2);
    }
    const dg = new THREE.BufferGeometry();
    dg.setAttribute('position', new THREE.BufferAttribute(this.dustBase.slice(), 3));
    this.dust = new THREE.Points(dg, new THREE.PointsMaterial({ color: 0xfff6e6, size: 0.035, transparent: true, opacity: 0.7, depthWrite: false }));
    this.dust.frustumCulled = false;
    scene.add(this.dust);
  }

  private floorGeo: THREE.PlaneGeometry;

  /** Soft mirror layer over the concrete: blurred, stronger at grazing angles. Added after the env bake. */
  enableReflections() {
    const shader = {
      name: 'GlossyFloor',
      uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null } },
      vertexShader: /* glsl */ `
        uniform mat4 textureMatrix; varying vec4 vUv; varying vec3 vWP;
        void main() {
          vUv = textureMatrix * vec4(position, 1.0);
          vWP = (modelMatrix * vec4(position, 1.0)).xyz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse; varying vec4 vUv; varying vec3 vWP;
        void main() {
          vec2 uv = vUv.xy / vUv.w;
          float d = 0.0024;
          vec3 c = texture2D(tDiffuse, uv).rgb * 0.36;
          c += (texture2D(tDiffuse, uv + vec2(d, 0.)).rgb + texture2D(tDiffuse, uv - vec2(d, 0.)).rgb
              + texture2D(tDiffuse, uv + vec2(0., d)).rgb + texture2D(tDiffuse, uv - vec2(0., d)).rgb) * 0.16;
          float f = pow(1.0 - clamp(dot(normalize(cameraPosition - vWP), vec3(0., 1., 0.)), 0., 1.), 2.0);
          gl_FragColor = vec4(c, 0.14 + 0.5 * f);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    };
    const refl = new Reflector(this.floorGeo, { shader, textureWidth: 1024, textureHeight: 1024, clipBias: 0.003, color: 0xffffff });
    refl.rotation.x = -Math.PI / 2;
    refl.position.y = 0.004;
    const m = refl.material as THREE.ShaderMaterial;
    m.transparent = true; m.depthWrite = false;
    this.scene.add(refl);
  }

  update(_dt: number, t: number) {
    const a = this.dust.geometry.attributes.position as THREE.BufferAttribute;
    const { halfX, halfZ } = ROOM;
    for (let i = 0; i < a.count; i++) {
      const bx = this.dustBase[i * 3], by = this.dustBase[i * 3 + 1], bz = this.dustBase[i * 3 + 2];
      const s = windStrength(t, bx, bz) * 0.25;
      let x = bx + windDir.x * t * (0.08 + s * 0.1) + Math.sin(t * 0.3 + i) * 0.4;
      let z = bz + windDir.z * t * (0.08 + s * 0.1) + Math.cos(t * 0.27 + i * 1.3) * 0.4;
      const wx = halfX * 2 - 2, wz = halfZ * 2 - 2;
      x = ((x + wx / 2) % wx + wx) % wx - wx / 2;
      z = ((z + wz / 2) % wz + wz) % wz - wz / 2;
      a.setXYZ(i, x, by + Math.sin(t * 0.5 + i * 2.1) * 0.35, z);
    }
    a.needsUpdate = true;
  }
}
