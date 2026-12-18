import { rng } from './util';

/** Procedural placeholder "photos" so the tree is alive before Telegram is wired in. */
export function generateArt(seed: number, w: number, h: number): HTMLCanvasElement {
  const r = rng(seed * 7919 + 13);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d')!;
  const hue = r() * 360;
  const grad = g.createLinearGradient(0, 0, w * r(), h);
  grad.addColorStop(0, `hsl(${hue}, ${50 + r() * 40}%, ${15 + r() * 25}%)`);
  grad.addColorStop(1, `hsl(${(hue + 40 + r() * 120) % 360}, ${50 + r() * 40}%, ${35 + r() * 35}%)`);
  g.fillStyle = grad; g.fillRect(0, 0, w, h);

  const style = Math.floor(r() * 4);
  const n = 6 + Math.floor(r() * 10);
  for (let i = 0; i < n; i++) {
    g.globalAlpha = 0.25 + r() * 0.6;
    g.fillStyle = `hsl(${(hue + r() * 200) % 360}, ${60 + r() * 40}%, ${30 + r() * 50}%)`;
    g.strokeStyle = g.fillStyle;
    g.lineWidth = 2 + r() * 14;
    const x = r() * w, y = r() * h, s = (0.06 + r() * 0.3) * Math.min(w, h);
    g.beginPath();
    if (style === 0) { g.arc(x, y, s, 0, 7); g.fill(); }
    else if (style === 1) { g.arc(x, y, s, 0, 7); g.stroke(); }
    else if (style === 2) { g.rect(x - s, y - s * 0.4, s * 2, s * 0.8); g.fill(); }
    else { g.moveTo(x, y); g.bezierCurveTo(r() * w, r() * h, r() * w, r() * h, r() * w, r() * h); g.stroke(); }
  }
  g.globalAlpha = 0.07;
  for (let i = 0; i < 1400; i++) {
    g.fillStyle = r() > 0.5 ? '#fff' : '#000';
    g.fillRect(r() * w, r() * h, 2, 2);
  }
  g.globalAlpha = 1;
  return c;
}

/**
 * Stand-in for the future "old, hallucination-prone visual model".
 * Takes an image and returns a drifted version of it: sliced, smeared, with faces-in-things.
 * The real one will live on the server; this just proves the client-side crossfade works.
 */
export function hallucinate(src: HTMLCanvasElement, seed: number, strength = 1): HTMLCanvasElement {
  const r = rng(seed * 31 + 7);
  const w = src.width, h = src.height;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d')!;
  g.drawImage(src, 0, 0);
  const slices = Math.floor(10 + 14 * strength);
  for (let i = 0; i < slices; i++) {
    const y = r() * h, sh = 4 + r() * h * 0.12;
    const dx = (r() - 0.5) * w * 0.25 * strength;
    g.drawImage(src, 0, y, w, sh, dx, y, w * (0.95 + r() * 0.1), sh);
  }
  g.globalAlpha = 0.35; g.globalCompositeOperation = 'overlay';
  g.fillStyle = `hsl(${r() * 360}, 90%, 55%)`; g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = 'source-over'; g.globalAlpha = 0.85;
  const eyes = 1 + Math.floor(r() * 3);
  for (let i = 0; i < eyes; i++) {
    const x = r() * w, y = r() * h, s = (0.04 + r() * 0.08) * Math.min(w, h);
    g.fillStyle = '#f4efe6'; g.beginPath(); g.ellipse(x, y, s * 1.5, s, 0, 0, 7); g.fill();
    g.fillStyle = '#10121a'; g.beginPath(); g.arc(x + (r() - 0.5) * s, y, s * 0.55, 0, 7); g.fill();
  }
  g.globalAlpha = 1;
  return c;
}
