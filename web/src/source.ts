import * as THREE from 'three';
import { generateArt, hallucinate } from './art';
import { rng } from './util';

/** One piece of media on the tree. */
export interface Item {
  id: number;
  texture: THREE.Texture;
  aspect: number;      // width / height
  caption: string;
  /** Invented stream of consciousness; present once the item is processed. Projected on the wall when presented. */
  stream?: string;
  /** English rendering of the stream, when it is in another language. */
  translation?: string;
  /** Attribution for the original still of a webcam item (shown with the original picture). */
  credit?: string;
  /** Whispered reading of the stream (OGG), and its language code; present when the worker produced one. */
  audioUrl?: string;
  lang?: string;
  /** Full URLs of the original and hallucinated pictures (for the detail panel); absent for demo items. */
  rawUrl?: string;
  processedUrl?: string;
  source?: string;
  /** Client-side rotation bookkeeping (ms epoch), used by the director to pick what to present next. */
  lastPresentedAt?: number;
}

/**
 * Where media comes from. The demo source fabricates images; the real one will
 * fetch /api/items and listen on a WebSocket for new Telegram uploads.
 */
export interface ItemSource {
  initial(): Promise<Item[]>;
  onNew(cb: (item: Item) => void): void;
}

/**
 * The "manipulator" is what the artist's touch calls.
 * Real implementation (later): POST /api/touch {itemId, stream} -> new image URL from the old model,
 * driven by the long stream-of-consciousness prompt. Returns null if nothing changed.
 */
export interface Manipulator {
  touch(item: Item): Promise<THREE.Texture | null>;
  /** true = only call touch() when the artist is *presenting* an item, not on idle whim touches. */
  presentOnly?: boolean;
}

const ASPECTS = [9 / 16, 9 / 16, 3 / 4, 1, 1, 4 / 3, 16 / 9, 2 / 3];

function toTexture(c: HTMLCanvasElement): THREE.Texture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 2;
  return t;
}

export class DemoSource implements ItemSource {
  private nextId = 1;
  private cb: ((i: Item) => void) | null = null;
  private canvases = new Map<number, HTMLCanvasElement>();
  private r = rng(42);

  private make(): Item {
    const id = this.nextId++;
    const aspect = ASPECTS[Math.floor(this.r() * ASPECTS.length)];
    const h = 384;
    const c = generateArt(id, Math.round(h * aspect), h);
    this.canvases.set(id, c);
    return { id, texture: toTexture(c), aspect, caption: `demo #${id}` };
  }

  async initial() {
    return Array.from({ length: 24 }, () => this.make());
  }

  onNew(cb: (i: Item) => void) {
    this.cb = cb;
    // Simulates "you sent something via Telegram" every so often.
    setInterval(() => this.cb?.(this.make()), 28000);
  }

  /** Demo manipulator: client-side fake hallucination. */
  manipulator: Manipulator = {
    touch: async (item) => {
      if (this.r() > 0.75) return null;
      const src = this.canvases.get(item.id);
      if (!src) return null;
      const next = hallucinate(src, item.id * 100 + Math.floor(this.r() * 1000), 0.6 + this.r() * 0.8);
      this.canvases.set(item.id, next);
      return toTexture(next);
    },
  };
}
