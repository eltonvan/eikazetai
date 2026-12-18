import * as THREE from 'three';
import { glowSprite, metalBump } from './textures';
import { rng } from './util';

/** A small industrial furnace with a chimney through the ceiling. The artist drops spent fruit into its mouth. */
export class Incinerator {
  readonly group = new THREE.Group();
  /** Where the fruit goes in (world). */
  readonly mouth = new THREE.Vector3();
  /** Where the artist stands to drop (world, floor level). */
  readonly stand = new THREE.Vector3();
  private light: THREE.PointLight;
  private glow: THREE.Mesh;
  private halo: THREE.Sprite;
  private sparks: THREE.Points;
  private sv: Float32Array;
  private flareT = 0;
  count = 0;

  constructor(at: THREE.Vector3, height: number, lowPower: boolean) {
    const r = rng(404);
    this.group.position.copy(at);
    const mb = metalBump(); mb.repeat.set(2, 2);
    const steel = new THREE.MeshStandardMaterial({ color: 0x2c3036, metalness: 0.85, roughness: 0.5, bumpMap: mb, bumpScale: 1.2 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x141517, metalness: 0.6, roughness: 0.55 });
    const brass = new THREE.MeshStandardMaterial({ color: 0xa07a3c, metalness: 0.9, roughness: 0.35 });
    const add = (m: THREE.Mesh) => { m.castShadow = true; m.receiveShadow = true; this.group.add(m); return m; };

    // drum, base, bands
    add(new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.68, 1.5, 24), steel)).position.y = 0.95;
    add(new THREE.Mesh(new THREE.CylinderGeometry(0.74, 0.78, 0.2, 24), dark)).position.y = 0.1;
    for (const y of [0.5, 1.0, 1.45]) { const b = add(new THREE.Mesh(new THREE.TorusGeometry(0.66, 0.025, 6, 28), dark)); b.rotation.x = Math.PI / 2; b.position.y = y; }
    // hopper: a funnel on top
    const funnel = add(new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.38, 0.28, 24, 1, true), steel));
    funnel.position.y = 1.84; (funnel.material as THREE.Material) = new THREE.MeshStandardMaterial({ color: 0x2c3036, metalness: 0.85, roughness: 0.5, side: THREE.DoubleSide });
    const lip = add(new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.03, 8, 28), brass)); lip.rotation.x = Math.PI / 2; lip.position.y = 1.98;
    // glowing interior
    this.glow = new THREE.Mesh(new THREE.CircleGeometry(0.4, 24), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 0.9, 0.2), toneMapped: false }));
    this.glow.rotation.x = -Math.PI / 2; this.glow.position.y = 1.72; this.group.add(this.glow);
    // front door with a glowing slit, towards the room
    const door = add(new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.45, 0.05), dark)); door.position.set(0, 0.75, 0.66); door.rotation.x = 0;
    const slit = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.05, 0.02), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 0.8, 0.15), toneMapped: false }));
    slit.position.set(0, 0.8, 0.69); this.group.add(slit);
    const hnd = add(new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.2, 6), brass)); hnd.rotation.z = Math.PI / 2; hnd.position.set(0.16, 0.62, 0.72);
    // gauge and pipes
    const gauge = add(new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.04, 16), brass)); gauge.rotation.x = Math.PI / 2; gauge.position.set(-0.3, 1.25, 0.66);
    const needle = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.05, 0.004), new THREE.MeshBasicMaterial({ color: 0xff3a20 })); needle.position.set(-0.3, 1.27, 0.69); this.group.add(needle);
    for (const x of [-0.4, 0.4]) add(new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.1, 8), dark)).position.set(x, 0.75, -0.7);
    // chimney straight up through the ceiling
    const ch = add(new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, height, 14), steel)); ch.position.set(0, height / 2 + 0.9, -0.3);
    for (let y = 2.5; y < height; y += 2.5) { const b = add(new THREE.Mesh(new THREE.TorusGeometry(0.21, 0.03, 6, 18), dark)); b.rotation.x = Math.PI / 2; b.position.set(0, y, -0.3); }
    const elbow = add(new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.7, 14), steel)); elbow.rotation.x = 0.9; elbow.position.set(0, 2.25, -0.2);

    this.light = new THREE.PointLight(0xff7a2a, 3, 7, 1.6);
    this.light.position.set(0, 2.1, 0); this.group.add(this.light);
    this.halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowSprite(), color: 0xff8a3a, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.halo.scale.setScalar(1.6); this.halo.position.set(0, 2.0, 0); this.group.add(this.halo);

    // embers
    const n = lowPower ? 20 : 60;
    this.sv = new Float32Array(n * 4);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    for (let i = 0; i < n; i++) { this.sv[i * 4] = (r() - 0.5) * 0.7; this.sv[i * 4 + 1] = r() * 3; this.sv[i * 4 + 2] = (r() - 0.5) * 0.7; this.sv[i * 4 + 3] = 0.4 + r() * 0.8; }
    this.sparks = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffa040, size: 0.04, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.sparks.frustumCulled = false;
    this.group.add(this.sparks);

    this.mouth.set(at.x, 1.85, at.z);
    // the artist stands on the room side of the furnace, towards the tree
    const toTree = new THREE.Vector3(-at.x, 0, -at.z).normalize();
    this.stand.set(at.x + toTree.x * 1.05, 0, at.z + toTree.z * 1.05);
    this.group.rotation.y = Math.atan2(toTree.x, toTree.z);
  }

  /** Fruit just went in: burst of flame and sparks. */
  flare() { this.flareT = 1.6; this.count++; }

  update(dt: number, t: number) {
    this.flareT = Math.max(0, this.flareT - dt);
    const f = 1 + 0.2 * Math.sin(t * 9) * Math.sin(t * 5.3) + this.flareT * 1.4;
    this.light.intensity = 3 * f;
    this.halo.material.opacity = Math.min(1, 0.4 * f);
    this.halo.scale.setScalar(1.4 + 0.4 * f);
    (this.glow.material as THREE.MeshBasicMaterial).color.setRGB(2.4 * f * 0.8, 0.85 * f * 0.8, 0.2);
    const p = this.sparks.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      let y = this.sv[i * 4 + 1] + dt * this.sv[i * 4 + 3] * (1 + this.flareT * 2.5);
      if (y > 3) y = 0;
      this.sv[i * 4 + 1] = y;
      p.setXYZ(i, this.sv[i * 4] * (0.4 + y * 0.4) + Math.sin(t * 2 + i) * 0.05, 1.75 + y, this.sv[i * 4 + 2] * (0.4 + y * 0.4));
    }
    p.needsUpdate = true;
  }
}
