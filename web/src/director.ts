import * as THREE from 'three';
import { Artist } from './artist';
import { Hanger, ScreenManager } from './screens';
import { Item, Manipulator } from './source';
import { Incinerator } from './incinerator';
import { Socket, Tree } from './tree';
import { clamp, rng } from './util';

/** How far from the tree's axis the artist keeps while walking: trunk (0.7 m at the base) + root flare + his body. */
export const TREE_CLEAR = 1.2;

export type State = 'idle' | 'walk' | 'rise' | 'act' | 'sink';

interface Job {
  kind: 'hang' | 'touch' | 'burn';
  stage?: number;        // burn: 0 = pick up, 1 = deliver
  item?: Item;
  socket?: Socket;       // hang: where it goes
  replace?: Hanger;      // hang: what gets plucked off first
  hanger?: Hanger;       // touch: the target
  present?: boolean;     // touch: a presentation (crossfade + wall stream), not an idle whim
  stand: THREE.Vector3;  // where the artist stands (world)
  face: number;          // yaw to face
  done: boolean;         // action already performed during 'act'
}

/**
 * The artist's behaviour. A small state machine:
 *   idle -> (walk -> rise -> act -> sink) -> idle
 * Jobs come from two places: new media (hang it) and the artist's own whim (touch something).
 */
export class Director {
  state: State = 'idle';
  timer = 2;
  job: Job | null = null;
  private queue: Item[] = [];
  private walkTo = new THREE.Vector3();
  private r = rng(2024);
  private speed = 0;
  private lastTouch = 0;
  private ripen = 12;
  private carried: Hanger | null = null;
  private tmp = new THREE.Vector3();
  private tmp2 = new THREE.Vector3();
  private reachPt = new THREE.Vector3();
  log: (msg: string) => void = () => {};
  /** Presentation hooks (set by main): is the wall free for the next stream, and what to do on presenting. */
  presentReady: () => boolean = () => true;
  onPresent: (item: Item) => void = () => {};
  lastPresented: Hanger | null = null;

  constructor(
    readonly artist: Artist,
    private tree: Tree,
    readonly screens: ScreenManager,
    public manipulator: Manipulator,
    private furnace: Incinerator,
  ) {
    artist.group.position.set(5, 0, 3);
  }

  enqueue(item: Item) { this.queue.push(item); }
  get position() { return this.artist.group.position; }

  /** Placing items without the artist (used for the initial state at load). */
  placeInstantly(item: Item, t: number) {
    const s = this.screens.freeSocket(this.r);
    if (!s) return;
    const h = this.screens.attach(item, s, t - 100 + item.id);
    h.finishGrowth();
  }

  private outward(p: THREE.Vector3) {
    const o = this.tmp2.set(p.x, 0, p.z);
    if (o.lengthSq() < 0.01) o.set(0, 0, 1);
    return o.normalize().clone();
  }

  /** Where to stand to reach `target`. Low targets are reached from the floor, high ones from the stilt. */
  private planStand(target: THREE.Vector3, reachUp: number): { stand: THREE.Vector3; face: number } {
    const out = this.outward(target);
    const stand = new THREE.Vector3(target.x + out.x * 0.7, 0, target.z + out.z * 0.7);
    const y = target.y - reachUp;
    stand.y = y < 0.5 ? 0 : Math.min(y, 3.6);
    return { stand, face: Math.atan2(-out.x, -out.z) };
  }

  private startHang(item: Item, t: number) {
    let socket = this.screens.freeSocket(this.r);
    let replace: Hanger | undefined;
    if (!socket) {
      replace = this.screens.oldest() ?? undefined;
      socket = replace?.socket ?? null;
    }
    if (!socket) return false;
    socket.obj.updateWorldMatrix(true, false);
    const sp = socket.obj.getWorldPosition(new THREE.Vector3());
    const { stand, face } = this.planStand(sp, 1.95);
    this.job = { kind: 'hang', item, socket, replace, stand, face, done: false };
    this.artist.setCarry(item.texture, item.aspect);
    this.log(replace ? `#${replace.item.id} ripens and falls to make room for #${item.id}` : `the artist carries a seed (#${item.id}) to the tree`);
    this.beginWalk(stand);
    return true;
  }

  private startBurn(h: Hanger) {
    h.claimed = true;
    const c = h.centerWorld(new THREE.Vector3());
    const { stand, face } = this.planStand(c, 0);
    stand.y = 0;
    this.job = { kind: 'burn', hanger: h, stand, face, done: false, stage: 0 };
    this.log(`the artist goes to the fallen #${h.item.id}`);
    this.beginWalk(stand);
    return true;
  }

  /** Every so often a ripe fruit lets go by itself. */
  private ripenOne(t: number) {
    const cand = this.screens.hangers.filter((h) => h.isGrown && t - h.born > 20 && h !== this.job?.hanger && h !== this.job?.replace);
    if (this.screens.hangers.length < 12 || !cand.length) return;
    const h = cand[Math.floor(this.r() * cand.length)];
    this.log(`#${h.item.id} is ripe and falls`);
    this.screens.drop(h);
  }

  private actDur(j: Job) { return j.kind === 'hang' ? 2.0 : j.kind === 'touch' ? 3.2 : 1.8; }

  /** Rotation: the processed item on the tree that was presented least recently (never > oldest), not the last one. */
  private pickPresentation(t: number): Hanger | null {
    if (!this.presentReady()) return null;
    const c = this.screens.hangers.filter((h) => h.item.stream && h.isGrown && t - h.born > 4 && h !== this.lastPresented
      && h !== this.job?.hanger);
    const pool = c.length ? c : this.screens.hangers.filter((h) => h.item.stream && h.isGrown);
    if (!pool.length) return null;
    const low = Math.min(...pool.map((h) => h.item.lastPresentedAt ?? 0));
    const ties = pool.filter((h) => (h.item.lastPresentedAt ?? 0) === low);
    return ties[Math.floor(this.r() * ties.length)];
  }

  private startTouch(t: number, present?: Hanger) {
    const hs = this.screens.hangers.filter((h) => t - h.born > 4);
    if (!hs.length) return false;
    const h = present ?? hs[Math.floor(this.r() * hs.length)];
    const c = h.centerWorld(new THREE.Vector3());
    const { stand, face } = this.planStand(c, 1.7);
    this.job = { kind: 'touch', hanger: h, stand, face, done: false, present: !!present };
    this.log(present ? `the artist goes to #${h.item.id} to tell its story` : `the artist walks to #${h.item.id}`);
    this.beginWalk(stand);
    return true;
  }

  private beginWalk(stand: THREE.Vector3) {
    this.walkTo.set(stand.x, 0, stand.z);
    this.state = 'walk';
  }

  /**
   * Where to walk next on the way to `to`: straight there, unless the straight line would cut through the trunk and its
   * root flare, in which case he goes round it (the shorter way), staying on a ring just outside.
   */
  private steer(p: THREE.Vector3, to: THREE.Vector3): { x: number; z: number } {
    const R = TREE_CLEAR, pr = Math.hypot(p.x, p.z), tr = Math.hypot(to.x, to.z);
    const dx = to.x - p.x, dz = to.z - p.z, L2 = dx * dx + dz * dz;
    const u = L2 > 1e-6 ? clamp(-(p.x * dx + p.z * dz) / L2, 0, 1) : 0;
    const closest = Math.hypot(p.x + dx * u, p.z + dz * u);
    const need = Math.min(R, Math.max(tr - 0.05, 0.3));          // a work spot hugging the trunk is allowed to be close
    if (closest >= need && pr >= R * 0.9) return to;
    const ap = Math.atan2(p.z, p.x), at = Math.atan2(to.z, to.x);
    const da = Math.atan2(Math.sin(at - ap), Math.cos(at - ap));
    if (pr < R * 0.9 && tr >= R * 0.9) {                          // inside the clearance (e.g. leaving a work spot): step out first
      return { x: Math.cos(ap) * (R + 0.25), z: Math.sin(ap) * (R + 0.25) };
    }
    const side = da >= 0 ? 1 : -1, step = Math.min(Math.abs(da), 0.6), ring = R + 0.25;
    return { x: Math.cos(ap + side * step) * ring, z: Math.sin(ap + side * step) * ring };
  }

  private moveHoriz(dt: number, to: THREE.Vector3, maxSpeed: number): number {
    const p = this.artist.group.position;
    const d = Math.hypot(to.x - p.x, to.z - p.z);                 // distance to the real destination (arrival test)
    if (d < 0.05) { this.speed *= 0.8; return d; }
    const w = this.steer(p, to);
    const dx = w.x - p.x, dz = w.z - p.z, dw = Math.hypot(dx, dz) || 1e-6;
    // ease in/out
    const want = Math.min(maxSpeed, d * 1.6 + 0.3);
    this.speed += (want - this.speed) * clamp(dt * 4, 0, 1);
    const step = Math.min(dw, this.speed * dt);
    p.x += (dx / dw) * step; p.z += (dz / dw) * step;
    const yaw = Math.atan2(dx, dz);
    this.turn(yaw, dt, 7);
    return d;
  }

  private turn(yaw: number, dt: number, rate: number) {
    const g = this.artist.group;
    let d = yaw - g.rotation.y;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    g.rotation.y += d * clamp(dt * rate, 0, 1);
  }

  update(dt: number, t: number) {
    const a = this.artist;
    const p = a.group.position;
    this.timer -= dt;
    this.ripen -= dt;
    if (this.ripen <= 0) { this.ripen = 18 + this.r() * 22; this.ripenOne(t); }

    switch (this.state) {
      case 'idle': {
        this.speed *= 0.85;
        a.reach += (0 - a.reach) * clamp(dt * 5, 0, 1);
        a.wiggle = 0;
        a.look = null;
        // slow glance around
        this.turn(a.group.rotation.y + Math.sin(t * 0.3) * 0.2, dt, 1);
        if (this.timer <= 0) {
          const next = this.queue.shift();
          if (next && this.startHang(next, t)) break;
          const fallen = this.screens.nextFallen();
          if (fallen && this.startBurn(fallen)) break;
          const pres = t - this.lastTouch > 6 ? this.pickPresentation(t) : null;
          if (pres && this.startTouch(t, pres)) break;
          if (t - this.lastTouch > 14 && this.screens.hangers.length && this.r() < 0.7 && this.startTouch(t)) break;
          // wander near the tree
          const ang = this.r() * Math.PI * 2, rad = 3.5 + this.r() * 4.5;
          this.walkTo.set(Math.cos(ang) * rad, 0, Math.sin(ang) * rad);
          this.job = null;
          this.state = 'walk';
        }
        break;
      }
      case 'walk': {
        const d = this.moveHoriz(dt, this.walkTo, 1.7);
        a.reach += (0 - a.reach) * clamp(dt * 5, 0, 1);
        if (d < 0.08) {
          if (this.job) { this.state = 'rise'; } else { this.state = 'idle'; this.timer = 2 + this.r() * 4; }
        }
        break;
      }
      case 'rise': {
        const j = this.job!;
        this.speed *= 0.8;
        this.turn(j.face, dt, 6);
        const dy = j.stand.y - p.y;
        p.y += clamp(dy, -1, 1) * Math.min(1, dt * 1.6) * Math.max(1, Math.abs(dy)) * 0.9 + Math.sign(dy) * Math.min(Math.abs(dy), dt * 0.3);
        a.hover += (j.stand.y > 0.45 ? 1 - a.hover : -a.hover) * clamp(dt * 4, 0, 1);
        // aim at the work point as soon as we leave the ground
        this.aimAtJob(j);
        a.reach += (1 - a.reach) * clamp(dt * 3, 0, 1);
        if (Math.abs(j.stand.y - p.y) < 0.06) { p.y = j.stand.y; this.state = 'act'; this.timer = this.actDur(j); }
        break;
      }
      case 'act': {
        const j = this.job!;
        this.turn(j.face, dt, 6);
        this.aimAtJob(j);
        a.reach += (1 - a.reach) * clamp(dt * 3, 0, 1);
        p.y += Math.sin(t * 2.0) * 0.0015;
        const elapsed = this.actDur(j) - this.timer;
        if (j.kind === 'burn') {
          const h = j.hanger!;
          a.wiggle = 0;
          if (!j.done && elapsed > 0.9) {
            j.done = true;
            if (j.stage === 0) {
              h.grab(a.fruitAnchor); a.carryingFruit = true; this.carried = h;
              this.log(`the artist carries #${h.item.id} to the furnace`);
            } else {
              a.carryingFruit = false; this.carried = null;
              h.onBurned = () => this.furnace.flare();
              h.incinerate(this.furnace.mouth);
              this.log(`#${h.item.id} goes into the fire`);
            }
          }
        } else if (j.kind === 'hang') {
          if (!j.done && elapsed > 1.0) {
            j.done = true;
            if (j.replace) this.screens.drop(j.replace);
            const h = this.screens.attach(j.item!, j.socket!, t);
            a.setCarry(null);
            this.log(`#${h.item.id} is growing on the tree`);
          }
          a.wiggle = 0.25;
        } else {
          const h = j.hanger!;
          a.wiggle = elapsed > 0.8 ? 1 : 0.1;
          if (!j.done && elapsed > 0.8) {
            j.done = true;
            this.lastTouch = t;
            h.pulse(1);
            this.log(`the artist touches #${h.item.id}`);
            if (j.present) {
              this.lastPresented = h;
              h.item.lastPresentedAt = Date.now();
              this.onPresent(h.item);
            }
            if (j.present || !this.manipulator.presentOnly) {
              this.manipulator.touch(h.item).then((tex) => {
                if (tex && !h.fallen) { h.setNext(tex); this.log(`#${h.item.id} is changing`); }
              }).catch(() => { /* image failed to load: keep what is shown */ });
            }
          }
        }
        if (this.timer <= 0) { a.wiggle = 0; this.state = 'sink'; }
        break;
      }
      case 'sink': {
        a.reach += (0 - a.reach) * clamp(dt * 3, 0, 1);
        a.look = null;
        p.y += (0 - p.y) * clamp(dt * 1.6, 0, 1) - Math.min(p.y, dt * 0.25);
        if (p.y < 0.02) p.y = 0;
        a.hover += (0 - a.hover) * clamp(dt * 3, 0, 1);
        if (p.y <= 0.02) {
          const j = this.job;
          if (j && j.kind === 'burn' && j.stage === 0) {
            // picked up: now walk to the furnace
            j.stage = 1; j.done = false; j.stand = this.furnace.stand.clone();
            j.face = Math.atan2(this.furnace.mouth.x - j.stand.x, this.furnace.mouth.z - j.stand.z);
            this.beginWalk(j.stand);
          } else { this.job = null; this.state = 'idle'; this.timer = 2.5 + this.r() * 3; }
        }
        break;
      }
    }

    a.walk = clamp(this.speed / 1.7, 0, 1);
    if (this.state !== 'rise' && this.state !== 'act' && this.state !== 'sink') a.hover += (0 - a.hover) * clamp(dt * 4, 0, 1);
    a.update(dt, t);
  }

  private aimAtJob(j: Job) {
    const a = this.artist;
    if (j.kind === 'burn') {
      if (j.stage === 0) j.hanger!.centerWorld(this.reachPt);
      else this.reachPt.copy(this.furnace.mouth);
      this.artist.reachTarget = this.reachPt;
      this.artist.look = this.reachPt;
      return;
    }
    if (j.kind === 'hang') {
      j.socket!.obj.getWorldPosition(this.reachPt);
      this.reachPt.y -= 0.15;
    } else {
      j.hanger!.centerWorld(this.reachPt);
    }
    a.reachTarget = this.reachPt;
    a.look = this.reachPt;
  }
}
