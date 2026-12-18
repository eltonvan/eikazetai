import * as THREE from 'three';
import { ROOM } from './world';

/** Letter height in metres (the artist is ~1.8 m tall: this is half of him). */
export const TEXT_EM = 0.9;

const SEED = [
  'the tree remembers what the screens forget and the wind keeps asking who planted the light ',
  'i was told that a picture is a promise but nobody said who signs it and the leaves just keep turning their faces ',
  'maybe the fruit is already ripe before it is seen maybe seeing is the rot ',
  'a hand that is half a hand reaches for something that is half a thing and the whole thing hums ',
  'what does the machine dream when nobody feeds it a prompt it dreams the prompt ',
  'concrete holds the light like a held breath and outside the city keeps counting its windows ',
  'i cannot remember if this was a flower or a signal or a mistake that learned to grow ',
  'say it again slower the image says the image says the image says nothing and it is beautiful ',
  'every branch is a sentence that forgot its verb every root is a sentence that forgot its mouth ',
  'burn the ones that fall and keep the ones that watch but who decides which is which ',
  'somebody is typing somewhere and the wall is the only page that is wide enough ',
  'green is just yellow remembering the sky blue is just green forgiving the water ',
];

/** A stream of consciousness projected as light on a wall: no screen, just text made of light. */
export class WallText {
  readonly mesh: THREE.Mesh;
  private cv = document.createElement('canvas');
  private g: CanvasRenderingContext2D;
  private tex: THREE.CanvasTexture;
  private lines: string[] = [''];
  private pending = '';
  private acc = 0;
  private maxLines: number;
  private px: number;
  private rate = 11;        // characters per second (while real text is pending it may be paced to the audio)
  private rtl = false;        // right-to-left script (Hebrew, Arabic): lines are drawn right-aligned
  private r = Math.random;
  private dirty = true;
  private fillerOnly = true;   // pending text is just seed filler
  private realLeft = 0;        // characters of pushed (real) text not yet typed

  constructor(wallZ: number, width: number, height: number) {
    const PXM = 96;                                  // canvas pixels per metre
    this.cv.width = Math.round(width * PXM); this.cv.height = Math.round(height * PXM);
    this.px = TEXT_EM * PXM;
    this.maxLines = Math.floor(this.cv.height / (this.px * 1.08));
    this.g = this.cv.getContext('2d')!;
    this.tex = new THREE.CanvasTexture(this.cv);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 4;
    const m = new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, color: new THREE.Color(1.35, 1.25, 1.05) });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), m);
    this.mesh.position.set(0, 1.4 + height / 2, wallZ + 0.012);
    this.mesh.renderOrder = 5;
    this.refill();
  }

  /**
   * Feed text from outside. `opts.seconds`: type it over about this long (the length of its whispered reading);
   * `opts.rtl`: right-to-left script.
   */
  push(text: string, opts: { seconds?: number; rtl?: boolean } = {}) {
    if (this.fillerOnly) this.pending = '';         // real text starts right away, not after the filler
    this.rate = opts.seconds ? Math.min(40, Math.max(6, text.length / opts.seconds)) : 11;
    this.rtl = !!opts.rtl;    this.pending += text + '   ';
    this.realLeft += text.length + 3;
    this.fillerOnly = false;
  }

  /** True while pushed text is still being typed (the director waits before presenting the next item). */
  get busy() { return this.realLeft > 0; }

  private refill() {
    while (this.pending.length < 400) this.pending += SEED[Math.floor(this.r() * SEED.length)];
    if (this.realLeft <= 0) { this.fillerOnly = true; this.rate = 11; }
  }

  private draw() {
    const g = this.g, W = this.cv.width, H = this.cv.height;
    g.clearRect(0, 0, W, H); g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    g.font = `500 ${this.px}px "Courier New", monospace`;
    g.textBaseline = 'top';
    const lh = this.px * 1.08;
    const y0 = H - this.lines.length * lh;
    this.lines.forEach((ln, i) => {
      const age = this.lines.length - 1 - i;
      const a = 1 - Math.min(0.75, age * 0.12);
      g.fillStyle = `rgba(255,244,222,${a})`;
      g.shadowColor = 'rgba(255,220,170,0.9)'; g.shadowBlur = 10;
      if (this.rtl) { g.direction = 'rtl'; g.textAlign = 'right'; g.fillText(ln, W - 20, y0 + i * lh); }
      else { g.direction = 'ltr'; g.textAlign = 'left'; g.fillText(ln, 20, y0 + i * lh); }
    });
    g.shadowBlur = 0;
    this.tex.needsUpdate = true;
  }

  update(dt: number) {
    this.acc += dt * this.rate;
    const maxChars = Math.floor((this.cv.width - 40) / (this.px * 0.6));
    while (this.acc >= 1) {
      this.acc -= 1;
      if (this.pending.length < 80) this.refill();
      const ch = this.pending[0]; this.pending = this.pending.slice(1);
      if (this.realLeft > 0) this.realLeft--;
      let cur = this.lines[this.lines.length - 1];
      if (cur.length >= maxChars) {
        // wrap at the last space
        const sp = cur.lastIndexOf(' ');
        if (sp > 0 && ch !== ' ') { this.lines[this.lines.length - 1] = cur.slice(0, sp); cur = cur.slice(sp + 1); } else cur = '';
        this.lines.push(cur);
        if (this.lines.length > this.maxLines) this.lines.shift();
      }
      if (ch === ' ' && this.lines[this.lines.length - 1].length === 0) continue;
      this.lines[this.lines.length - 1] += ch;
      this.dirty = true;
    }
    if (this.dirty) { this.dirty = false; this.draw(); }
    const flick = 1 + 0.015 * Math.sin(performance.now() * 0.011);
    (this.mesh.material as THREE.MeshBasicMaterial).opacity = flick;
  }
}

/** Convenience: the full north wall. */
export function northWall() {
  return new WallText(-ROOM.halfZ, ROOM.halfX * 2 - 1.2, 7.4);
}
