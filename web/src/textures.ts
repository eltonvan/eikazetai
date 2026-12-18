import * as THREE from 'three';
import { rng } from './util';

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return { c, g: c.getContext('2d')! };
}

function tex(c: HTMLCanvasElement, srgb = true, repeat = false) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

// ---- periodic value noise (tiles horizontally so textures wrap round tubes) ----------------
function hash(x: number, y: number, s: number) {
  const v = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453;
  return v - Math.floor(v);
}
function vnoise(x: number, y: number, px: number, s: number) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const m = (i: number) => ((i % px) + px) % px;
  const a = hash(m(ix), iy, s), b = hash(m(ix + 1), iy, s), c = hash(m(ix), iy + 1, s), d = hash(m(ix + 1), iy + 1, s);
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** Height field -> tangent-space normal map. */
function normalFromHeight(h: Float32Array, W: number, H: number, strength: number): HTMLCanvasElement {
  const { c, g } = canvas(W, H);
  const img = g.createImageData(W, H);
  const at = (x: number, y: number) => h[((y + H) % H) * W + ((x + W) % W)];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = (at(x + 1, y) - at(x - 1, y)) * strength, dy = (at(x, y + 1) - at(x, y - 1)) * strength;
    const l = Math.hypot(dx, dy, 1);
    const i = (y * W + x) * 4;
    img.data[i] = (-dx / l * 0.5 + 0.5) * 255;
    img.data[i + 1] = (dy / l * 0.5 + 0.5) * 255;   // canvas y is flipped relative to uv v
    img.data[i + 2] = (1 / l * 0.5 + 0.5) * 255;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return c;
}

/** Ancient oak bark: deep vertical fissures, ridged plates, moss and lichen. 0.5 m x 1 m per tile. */
export function barkTextures() {
  const W = 512, H = 1024;
  const hf = new Float32Array(W * H);
  const { c, g } = canvas(W, H);
  const img = g.createImageData(W, H);
  const dark = [38, 30, 25], mid = [104, 86, 70], light = [150, 130, 108], moss = [72, 98, 44], lichen = [150, 158, 120];
  for (let y = 0; y < H; y++) {
    const v = y / H;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const wob = (vnoise(u * 4, v * 3, 4, 7) - 0.5) * 0.35;           // fissures meander
      const r1 = 1 - Math.abs(2 * vnoise(u * 6 + wob, v * 1.6, 6, 1) - 1);
      const r2 = 1 - Math.abs(2 * vnoise(u * 13 + wob * 2, v * 3.4, 13, 2) - 1);
      const fine = vnoise(u * 40, v * 14, 40, 3);
      const cross = vnoise(u * 9, v * 38, 9, 4);
      let h = 1 - 0.85 * Math.pow(r1, 4) - 0.3 * Math.pow(r2, 5) + 0.16 * (fine - 0.5) + 0.08 * (cross - 0.5);
      h = Math.min(1, Math.max(0, h));
      hf[y * W + x] = h;
      const t = Math.pow(h, 1.4);
      let rC = dark[0] + (mid[0] - dark[0]) * t, gC = dark[1] + (mid[1] - dark[1]) * t, bC = dark[2] + (mid[2] - dark[2]) * t;
      const hi = Math.max(0, (h - 0.72) / 0.28);
      rC += (light[0] - rC) * hi * 0.6; gC += (light[1] - gC) * hi * 0.6; bC += (light[2] - gC) * 0; bC += (light[2] - bC) * hi * 0.6;
      // moss in the wetter low plates, lichen speckle
      const mm = vnoise(u * 3, v * 2.2, 3, 9) * 0.65 + vnoise(u * 12, v * 9, 12, 10) * 0.35;
      const mossAmt = Math.min(1, Math.max(0, (mm - 0.56) / 0.12)) * (0.4 + 0.6 * h);
      rC += (moss[0] - rC) * mossAmt * 0.85; gC += (moss[1] - gC) * mossAmt * 0.85; bC += (moss[2] - bC) * mossAmt * 0.85;
      const li = vnoise(u * 30, v * 22, 30, 11) > 0.8 ? 0.35 : 0;
      rC += (lichen[0] - rC) * li; gC += (lichen[1] - gC) * li; bC += (lichen[2] - bC) * li;
      const i = (y * W + x) * 4;
      img.data[i] = rC; img.data[i + 1] = gC; img.data[i + 2] = bC; img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const color = tex(c, true, true);
  const normal = tex(normalFromHeight(hf, W, H, 4.5), false, true);
  return { color, normal };
}

/** Leaf: near-neutral light texture with veins; the green comes from per-instance colour. */
export function leafTexture() {
  const W = 128, H = 256, r = rng(3);
  const { c, g } = canvas(W, H);
  g.fillStyle = '#d4d9c4'; g.fillRect(0, 0, W, H);
  const gr = g.createLinearGradient(0, H, 0, 0);
  gr.addColorStop(0, 'rgba(60,70,40,0.35)'); gr.addColorStop(0.5, 'rgba(255,255,255,0)'); gr.addColorStop(1, 'rgba(255,255,230,0.18)');
  g.fillStyle = gr; g.fillRect(0, 0, W, H);
  g.lineCap = 'round';
  g.strokeStyle = 'rgba(255,255,235,0.9)'; g.lineWidth = 5;
  g.beginPath(); g.moveTo(W / 2, H); g.lineTo(W / 2, 4); g.stroke();
  g.lineWidth = 2.2; g.strokeStyle = 'rgba(255,255,235,0.55)';
  for (let y = H - 14; y > 22; y -= 17) {
    for (const s of [-1, 1]) {
      g.beginPath(); g.moveTo(W / 2, y);
      g.quadraticCurveTo(W / 2 + s * 26, y - 14, W / 2 + s * 52, y - 38);
      g.stroke();
    }
  }
  for (let i = 0; i < 900; i++) {
    g.fillStyle = `rgba(${r() > 0.5 ? '255,255,235' : '40,60,20'},${r() * 0.08})`;
    g.fillRect(r() * W, r() * H, 2, 2);
  }
  return tex(c, true, false);
}

/** Polished concrete: soft mottling, faint saw-cut joints every 4 m. Colour + roughness. */
export function concreteTextures() {
  const S = 1024, r = rng(31);
  const { c, g } = canvas(S, S);
  const rough = canvas(S, S);
  g.fillStyle = '#d6d8d9'; g.fillRect(0, 0, S, S);
  rough.g.fillStyle = '#3a3a3a'; rough.g.fillRect(0, 0, S, S);
  for (let i = 0; i < 260; i++) {
    const x = r() * S, y = r() * S, rad = 30 + r() * 140, a = 0.03 + r() * 0.05;
    const light = r() > 0.5;
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, light ? `rgba(255,255,255,${a})` : `rgba(120,125,130,${a})`); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    const gr2 = rough.g.createRadialGradient(x, y, 0, x, y, rad);
    gr2.addColorStop(0, light ? 'rgba(40,40,40,0.18)' : 'rgba(200,200,200,0.2)'); gr2.addColorStop(1, 'rgba(0,0,0,0)');
    rough.g.fillStyle = gr2; rough.g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  for (let i = 0; i < 9000; i++) {
    const v = r() > 0.5 ? 255 : 90;
    g.fillStyle = `rgba(${v},${v},${v},${r() * 0.07})`;
    g.fillRect(r() * S, r() * S, 1 + r() * 2, 1 + r() * 2);
  }
  g.strokeStyle = 'rgba(95,100,105,0.55)'; g.lineWidth = 2;
  g.beginPath(); g.moveTo(0, 1); g.lineTo(S, 1); g.moveTo(1, 0); g.lineTo(1, S); g.stroke();
  return { color: tex(c, true, true), rough: tex(rough.c, false, true) };
}

/** Soft plaster noise for walls (very subtle). */
export function plasterBump() {
  const S = 256, r = rng(8);
  const { c, g } = canvas(S, S);
  g.fillStyle = '#808080'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 6000; i++) {
    const v = 110 + Math.floor(r() * 36);
    g.fillStyle = `rgba(${v},${v},${v},0.35)`;
    g.fillRect(r() * S, r() * S, 2 + r() * 6, 2 + r() * 6);
  }
  return tex(c, false, true);
}

/** Dark soil with moss and fine gravel for the planter. */
export function soilTexture() {
  const S = 256, r = rng(4);
  const { c, g } = canvas(S, S);
  g.fillStyle = '#35291f'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 3200; i++) {
    const t = r();
    g.fillStyle = t < 0.45 ? `rgba(20,14,10,${r() * 0.5})` : t < 0.8 ? `rgba(90,70,52,${r() * 0.5})` : `rgba(70,105,45,${r() * 0.55})`;
    g.fillRect(r() * S, r() * S, 1 + r() * 4, 1 + r() * 4);
  }
  return tex(c, true, true);
}

/** Warm oak planks for the benches. */
export function woodTexture() {
  const W = 512, H = 128, r = rng(77);
  const { c, g } = canvas(W, H);
  g.fillStyle = '#b8793f'; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 90; i++) {
    g.strokeStyle = `rgba(${r() > 0.5 ? '110,60,25' : '230,170,110'},${0.1 + r() * 0.2})`;
    g.lineWidth = 0.6 + r() * 2;
    const y = r() * H;
    g.beginPath(); g.moveTo(0, y);
    g.bezierCurveTo(W * 0.3, y + (r() - 0.5) * 8, W * 0.6, y + (r() - 0.5) * 8, W, y + (r() - 0.5) * 6);
    g.stroke();
  }
  return tex(c, true, true);
}

/** Skin: warm weathered tone with variation, faint pores and stubble on the lower face. */
export function skinTexture() {
  const S = 512, r = rng(55);
  const { c, g } = canvas(S, S);
  const gr = g.createLinearGradient(0, 0, 0, S);
  gr.addColorStop(0, '#c4906f'); gr.addColorStop(0.55, '#bb8566'); gr.addColorStop(1, '#a8765a');
  g.fillStyle = gr; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 220; i++) {
    const x = r() * S, y = r() * S, rad = 12 + r() * 50;
    const gg = g.createRadialGradient(x, y, 0, x, y, rad);
    const red = r() > 0.5;
    gg.addColorStop(0, red ? 'rgba(190,100,85,0.09)' : 'rgba(120,85,55,0.07)'); gg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gg; g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  for (let i = 0; i < 7000; i++) {
    g.fillStyle = `rgba(60,40,30,${r() * 0.12})`;
    g.fillRect(r() * S, r() * S, 1, 1);
  }
  // stubble toward the bottom (v small is the bottom of the sphere)
  for (let i = 0; i < 4500; i++) {
    g.fillStyle = `rgba(40,30,28,${0.1 + r() * 0.25})`;
    g.fillRect(r() * S, S * (0.6 + r() * 0.4), 1, 1 + r() * 1.5);
  }
  // forehead creases
  g.strokeStyle = 'rgba(95,60,45,0.25)'; g.lineWidth = 1.2;
  for (let k = 0; k < 4; k++) {
    const y = S * (0.2 + k * 0.03);
    g.beginPath(); g.moveTo(S * 0.15, y); g.bezierCurveTo(S * 0.25, y - 3, S * 0.35, y + 3, S * 0.4, y); g.stroke();
    g.beginPath(); g.moveTo(S * 0.6, y); g.bezierCurveTo(S * 0.65, y + 3, S * 0.75, y - 3, S * 0.85, y); g.stroke();
  }
  return tex(c, true, true);
}

/** Black leather (or dark denim) splattered with bright paint, with drips. */
export function paintedTexture(base: string, seed: number, splats = 120) {
  const S = 512, r = rng(seed);
  const { c, g } = canvas(S, S);
  g.fillStyle = base; g.fillRect(0, 0, S, S);
  // leather grain
  for (let i = 0; i < 9000; i++) {
    g.fillStyle = `rgba(255,255,255,${r() * 0.05})`;
    g.fillRect(r() * S, r() * S, 1 + r() * 2, 1 + r() * 2);
  }
  const cols = ['#f2c500', '#ff4f8b', '#1fd1c9', '#ff7a1a', '#6fd16a', '#e8e8e8', '#4a7bff', '#d93a3a'];
  for (let i = 0; i < splats; i++) {
    const x = r() * S, y = r() * S, col = cols[Math.floor(r() * cols.length)];
    g.fillStyle = col; g.globalAlpha = 0.55 + r() * 0.4;
    const rad = 1 + r() * (r() > 0.9 ? 12 : 4);
    g.beginPath(); g.arc(x, y, rad, 0, 7); g.fill();
    for (let k = 0; k < 6; k++) { // spray droplets
      g.beginPath(); g.arc(x + (r() - 0.5) * rad * 6, y + (r() - 0.5) * rad * 6, r() * 1.4, 0, 7); g.fill();
    }
    if (r() > 0.78) { g.fillRect(x - 0.8, y, 1.6 + r(), 6 + r() * 38); }  // drip
  }
  g.globalAlpha = 1;
  const t = tex(c, true, true);
  return t;
}

/** Scratched, panelled metal used as bump/roughness detail. */
export function metalBump() {
  const S = 256, r = rng(66);
  const { c, g } = canvas(S, S);
  g.fillStyle = '#808080'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 400; i++) {
    g.strokeStyle = `rgba(${r() > 0.5 ? 200 : 60},${r() > 0.5 ? 200 : 60},${r() > 0.5 ? 200 : 60},${0.1 + r() * 0.25})`;
    g.lineWidth = 0.5 + r();
    const x = r() * S, y = r() * S, l = 6 + r() * 60;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + l, y + (r() - 0.5) * 3); g.stroke();
  }
  g.strokeStyle = 'rgba(30,30,30,0.9)'; g.lineWidth = 2;
  g.strokeRect(2, 2, S - 4, S - 4); g.beginPath(); g.moveTo(S / 2, 0); g.lineTo(S / 2, S); g.stroke();
  for (const [x, y] of [[14, 14], [S - 14, 14], [14, S - 14], [S - 14, S - 14]]) { g.fillStyle = '#bbb'; g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill(); }
  return tex(c, false, true);
}

/** Rope-like stripes for dreadlocks (u along the strand, v around). */
export function dreadBump() {
  const S = 128;
  const { c, g } = canvas(S, S);
  g.fillStyle = '#808080'; g.fillRect(0, 0, S, S);
  for (let i = -S; i < S * 2; i += 9) {
    g.strokeStyle = 'rgba(255,255,255,0.6)'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(i, 0); g.lineTo(i + S * 0.4, S); g.stroke();
    g.strokeStyle = 'rgba(0,0,0,0.5)'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(i + 4.5, 0); g.lineTo(i + 4.5 + S * 0.4, S); g.stroke();
  }
  return tex(c, false, true);
}

/** Soft round glow for halos around lights. */
export function glowSprite() {
  const S = 128;
  const { c, g } = canvas(S, S);
  const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, S, S);
  return tex(c, true, false);
}

/** Eye: white with iris and pupil, front facing at u = 0.25 on a three.js sphere. */
export function eyeTexture() {
  const W = 256, H = 128;
  const { c, g } = canvas(W, H);
  g.fillStyle = '#e9e2d6'; g.fillRect(0, 0, W, H);
  g.strokeStyle = 'rgba(190,90,80,0.25)'; g.lineWidth = 1;
  for (let i = 0; i < 12; i++) { g.beginPath(); g.moveTo(W * 0.25 + (i - 6) * 9, 20); g.lineTo(W * 0.25 + (i - 6) * 4, H / 2); g.stroke(); }
  const cx = W * 0.25, cy = H / 2;
  const iris = g.createRadialGradient(cx, cy, 2, cx, cy, 22);
  iris.addColorStop(0, '#0b0807'); iris.addColorStop(0.3, '#2a1a10'); iris.addColorStop(0.75, '#5a3a1f'); iris.addColorStop(1, '#2a1a10');
  g.fillStyle = iris; g.beginPath(); g.arc(cx, cy, 22, 0, 7); g.fill();
  g.fillStyle = '#050403'; g.beginPath(); g.arc(cx, cy, 8, 0, 7); g.fill();
  return tex(c, true, false);
}
