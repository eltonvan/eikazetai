import * as THREE from 'three';
import { clamp, smooth } from './util';

export type CamMode = 'guided' | 'first';

/**
 * Two ways to look at the world:
 *  - guided: a slow, filmed drift around the tree that sometimes drifts over to the artist
 *  - first: walk around yourself (WASD + mouse, or touch: left side moves, right side looks)
 */
export class CameraRig {
  mode: CamMode = 'guided';
  private yaw = 0; private pitch = 0;
  private keys = new Set<string>();
  private guidedAngle = 0.6;
  private smoothTarget = new THREE.Vector3(0, 4.5, 0);
  private desired = new THREE.Vector3();
  private look = new THREE.Vector3();
  private joy = new THREE.Vector2();
  private dragging = false;
  private touchMove: { id: number; sx: number; sy: number } | null = null;
  private touchLook: { id: number; x: number; y: number } | null = null;
  onModeChange: (m: CamMode) => void = () => {};

  constructor(private cam: THREE.PerspectiveCamera, private dom: HTMLElement) {
    cam.position.set(8, 2.6, 6);
    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyF') this.toggle();
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());

    dom.addEventListener('pointerdown', (e) => {
      if (this.mode !== 'first') return;
      if (e.pointerType === 'touch') {
        const left = e.clientX < window.innerWidth / 2;
        if (left && !this.touchMove) this.touchMove = { id: e.pointerId, sx: e.clientX, sy: e.clientY };
        else if (!left && !this.touchLook) this.touchLook = { id: e.pointerId, x: e.clientX, y: e.clientY };
      } else {
        this.dragging = true;
        dom.requestPointerLock?.()?.catch?.(() => {});
      }
    });
    window.addEventListener('pointerup', (e) => {
      this.dragging = false;
      if (this.touchMove?.id === e.pointerId) { this.touchMove = null; this.joy.set(0, 0); }
      if (this.touchLook?.id === e.pointerId) this.touchLook = null;
    });
    window.addEventListener('pointermove', (e) => {
      if (this.mode !== 'first') return;
      if (e.pointerType === 'touch') {
        if (this.touchMove?.id === e.pointerId) {
          this.joy.set(clamp((e.clientX - this.touchMove.sx) / 60, -1, 1), clamp((e.clientY - this.touchMove.sy) / 60, -1, 1));
        } else if (this.touchLook?.id === e.pointerId) {
          this.yaw -= (e.clientX - this.touchLook.x) * 0.006;
          this.pitch = clamp(this.pitch - (e.clientY - this.touchLook.y) * 0.006, -1.3, 1.3);
          this.touchLook.x = e.clientX; this.touchLook.y = e.clientY;
        }
      } else if (document.pointerLockElement === dom || this.dragging) {
        this.yaw -= e.movementX * 0.0022;
        this.pitch = clamp(this.pitch - e.movementY * 0.0022, -1.3, 1.3);
      }
    });
  }

  toggle() { this.set(this.mode === 'guided' ? 'first' : 'guided'); }

  set(m: CamMode) {
    if (m === this.mode) return;
    this.mode = m;
    if (m === 'first') {
      const e = new THREE.Euler().setFromQuaternion(this.cam.quaternion, 'YXZ');
      this.yaw = e.y; this.pitch = clamp(e.x, -1.3, 1.3);
    } else {
      document.exitPointerLock?.();
      this.touchMove = null; this.touchLook = null; this.joy.set(0, 0);
    }
    this.onModeChange(m);
  }

  update(dt: number, t: number, artistPos: THREE.Vector3) {
    const cam = this.cam;
    if (this.mode === 'guided') {
      this.guidedAngle += dt * 0.045;
      const r = 8.5 + 1.2 * Math.sin(t * 0.07);
      const orbit = this.desired.set(Math.cos(this.guidedAngle) * r, 2.6 + 0.9 * Math.sin(t * 0.11), Math.sin(this.guidedAngle) * r);
      // every so often, drift over to watch the artist work
      const follow = smooth(0.15, 0.7, Math.sin(t * 0.06 + 1.0));
      const fp = new THREE.Vector3(artistPos.x, 0, artistPos.z);
      const out = fp.lengthSq() > 0.01 ? fp.clone().normalize() : new THREE.Vector3(0, 0, 1);
      const side = new THREE.Vector3(-out.z, 0, out.x);
      const followPos = new THREE.Vector3(artistPos.x, 0, artistPos.z)
        .addScaledVector(out, 3.4).addScaledVector(side, 1.6);
      followPos.y = artistPos.y + 1.8;
      orbit.lerp(followPos, follow);
      const lookAt = new THREE.Vector3(0, 2.4, 0).lerp(new THREE.Vector3(artistPos.x, artistPos.y + 1.4, artistPos.z), follow * 0.85);
      cam.position.lerp(orbit, 1 - Math.exp(-dt * 0.9));
      this.smoothTarget.lerp(lookAt, 1 - Math.exp(-dt * 1.4));
      cam.lookAt(this.smoothTarget);
      return;
    }

    // first person
    const k = this.keys;
    const run = k.has('ShiftLeft') || k.has('ShiftRight') ? 2.2 : 1;
    let f = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0) - this.joy.y;
    let s = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0) + this.joy.x;
    if (k.has('KeyQ')) this.yaw += dt * 1.6;
    if (k.has('KeyE')) this.yaw -= dt * 1.6;
    f = clamp(f, -1, 1); s = clamp(s, -1, 1);
    const sp = 3.6 * run;
    cam.position.x += (-Math.sin(this.yaw) * f + Math.cos(this.yaw) * s) * sp * dt;
    cam.position.z += (-Math.cos(this.yaw) * f - Math.sin(this.yaw) * s) * sp * dt;
    cam.position.y += (1.65 - cam.position.y) * clamp(dt * 3, 0, 1);
    // stay out of the trunk, stay in the world
    const d = Math.hypot(cam.position.x, cam.position.z);
    if (d < 1.1) { cam.position.x *= 1.1 / Math.max(d, 0.001); cam.position.z *= 1.1 / Math.max(d, 0.001); }
    cam.position.x = clamp(cam.position.x, -11.2, 11.2);
    cam.position.z = clamp(cam.position.z, -15.2, 15.2);
    cam.quaternion.setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
  }
}
