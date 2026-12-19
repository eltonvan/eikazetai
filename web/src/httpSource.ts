import * as THREE from 'three';
import { generateArt } from './art';
import { Item, ItemSource, Manipulator } from './source';

/** What GET /api/items returns (see docs/PIPELINE.md §5). */
export interface ApiItem {
  id: number;
  state: 'new' | 'queued' | 'processing' | 'processed' | 'failed';
  source: 'telegram' | 'webcam' | 'seed';
  aspect: number;
  rawUrl?: string;
  processedUrl?: string;
  stream?: string;
  translation?: string;
  credit?: string;
  audioUrl?: string;
  lang?: string;
  createdAt: number;
  presentCount: number;
}

interface Entry { api: ApiItem; item: Item; showing: 'raw' | 'processed'; }

const CACHE_KEY = 'elton.items.v1';
export class NoServer extends Error {}

/**
 * Items from the Django server. The tree shows each item's raw picture; when the artist presents a processed
 * item, the screen crossfades raw -> processed (and the stream goes to the wall). Webcam-origin items also have
 * their original still when the source allows it (otherwise they are grown directly as the processed image).
 * Offline-safe: metadata is cached in localStorage; if the server dies mid-session everything already loaded
 * keeps working and SSE reconnects by itself.
 */
export class HttpSource implements ItemSource {
  private entries = new Map<number, Entry>();
  private textures = new Map<string, Promise<THREE.Texture>>();
  private cb: ((i: Item) => void) | null = null;
  private loader = new THREE.TextureLoader();
  private es: EventSource | null = null;
  private wasDown = false;

  constructor(private base = '', private maxInitial = 26) {}

  private async fetchItems(): Promise<ApiItem[]> {
    const r = await fetch(`${this.base}/api/items`, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`items ${r.status}`);
    const list = (await r.json()) as ApiItem[];
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(list)); } catch { /* quota / private mode */ }
    return list;
  }

  private tex(url: string, aspect: number, id: number): Promise<THREE.Texture> {
    let p = this.textures.get(url);
    if (!p) {
      p = new Promise<THREE.Texture>((resolve) => {
        this.loader.load(this.base + url, (t) => {
          t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 2; resolve(t);
        }, undefined, () => {
          // server unreachable (cached metadata, no image): stand-in picture so the tree is not empty
          const h = 256, c = generateArt(id, Math.round(h * aspect), h);
          const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; resolve(t);
        });
      });
      this.textures.set(url, p);
    }
    return p;
  }

  private urls(a: ApiItem) {
    return { rawUrl: a.rawUrl ? this.base + a.rawUrl : undefined, processedUrl: a.processedUrl ? this.base + a.processedUrl : undefined, audioUrl: a.audioUrl ? this.base + a.audioUrl : undefined };
  }

  private async build(a: ApiItem): Promise<Item> {
    const showing = a.rawUrl ? 'raw' : 'processed';
    const url = (showing === 'raw' ? a.rawUrl : a.processedUrl)!;
    const texture = await this.tex(url, a.aspect, a.id);
    const item: Item = { id: a.id, texture, aspect: a.aspect, caption: `#${a.id}`, stream: a.stream, translation: a.translation, credit: a.credit, lang: a.lang, ...this.urls(a), source: a.source };
    this.entries.set(a.id, { api: a, item, showing });
    return item;
  }

  async initial(): Promise<Item[]> {
    let list: ApiItem[];
    try {
      list = await this.fetchItems();
    } catch {
      const cached = localStorage.getItem(CACHE_KEY);
      if (!cached) throw new NoServer();
      list = JSON.parse(cached) as ApiItem[];
      this.wasDown = true;
    }
    const items = await Promise.all(list.slice(-this.maxInitial).map((a) => this.build(a)));
    this.connect();
    return items;
  }

  onNew(cb: (item: Item) => void) { this.cb = cb; }

  private connect() {
    if (this.es) return;
    const es = new EventSource(`${this.base}/api/events`);
    this.es = es;
    es.addEventListener('item.new', (e) => void this.ingest(JSON.parse((e as MessageEvent).data) as ApiItem));
    es.addEventListener('item.processed', (e) => void this.ingest(JSON.parse((e as MessageEvent).data) as ApiItem));
    es.onerror = () => { this.wasDown = true; };           // EventSource retries on its own
    es.onopen = () => { if (this.wasDown) { this.wasDown = false; void this.reconcile(); } };
  }

  /** After a reconnect: catch up on anything missed while the server was away. */
  private async reconcile() {
    try { for (const a of await this.fetchItems()) await this.ingest(a); } catch { /* still down */ }
  }

  private async ingest(a: ApiItem) {
    const known = this.entries.get(a.id);
    if (known) {                       // existing item got processed: remember it for its next presentation
      known.api = a; known.item.stream = a.stream; known.item.translation = a.translation; known.item.credit = a.credit; known.item.lang = a.lang; Object.assign(known.item, this.urls(a));
      return;
    }
    const item = await this.build(a);
    this.cb?.(item);
  }

  /** Called when the artist presents an item: toggle raw <-> processed. Returns the texture to crossfade to. */
  manipulator: Manipulator = {
    presentOnly: true,
    touch: async (item) => {
      const e = this.entries.get(item.id);
      if (!e || e.api.state !== 'processed' || !e.api.processedUrl) return null;
      const wantProcessed = e.showing === 'raw' || !e.api.rawUrl;
      if (!e.api.rawUrl) return null;                          // webcam item: already showing processed
      const url = wantProcessed ? e.api.processedUrl : e.api.rawUrl;
      const tex = await this.tex(url, e.api.aspect, e.api.id);
      e.showing = wantProcessed ? 'processed' : 'raw';
      return tex;
    },
  };
}
