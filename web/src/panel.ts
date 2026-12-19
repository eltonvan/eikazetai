import type { Item } from './source';
import type { Sound } from './audio';

/** Demo items have no URL: copy what the texture currently shows. */
export function textureDataUrl(it: Item): string {
  const src = it.texture.image as CanvasImageSource & { width: number; height: number };
  const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
  c.getContext('2d')!.drawImage(src, 0, 0);
  return c.toDataURL('image/jpeg', 0.9);
}

/** Always-visible small preview of the story being told now (or last told). Click / Enter opens the full panel. */
export class NowShowing {
  private root = document.getElementById('now')!;
  private img = document.getElementById('now-img') as HTMLImageElement;
  private id = document.getElementById('now-id')!;
  private text = document.getElementById('now-text')!;
  current: Item | null = null;
  constructor(private panel: ItemPanel) {
    const open = () => { if (this.current) panel.open(this.current); };
    this.root.addEventListener('click', open);
    this.root.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  }
  show(item: Item) {
    this.current = item;
    this.img.src = item.processedUrl ?? item.rawUrl ?? textureDataUrl(item);
    this.id.textContent = `#${item.id} \u00b7 telling now`;
    this.text.textContent = item.stream ?? '';
    this.root.classList.add('on');
  }
}

/** The detail panel: click a screen on the tree to see its picture(s) and its stream in a separate panel. */
export class ItemPanel {
  private root = document.getElementById('panel')!;
  private img = document.getElementById('panel-img') as HTMLImageElement;
  private title = document.getElementById('panel-title')!;
  private meta = document.getElementById('panel-meta')!;
  private stream = document.getElementById('panel-stream')!;
  private translation = document.getElementById('panel-translation') as HTMLElement;
  private credit = document.getElementById('panel-credit') as HTMLElement;
  private tabs = [...this.root.querySelectorAll<HTMLButtonElement>('.tabs button[data-k]')];
  private listen = document.getElementById('panel-listen') as HTMLButtonElement;
  private item: Item | null = null;
  onOpen: () => void = () => {};

  constructor(private sound: Sound) {
    this.root.querySelector('.x')!.addEventListener('click', () => this.close());
    this.root.addEventListener('pointerdown', (e) => { if (e.target === this.root) this.close(); });
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.isOpen) this.close(); });
    for (const t of this.tabs) t.addEventListener('click', () => this.show(t.dataset.k as 'raw' | 'processed'));
    this.listen.addEventListener('click', () => {
      const it = this.item; if (!it?.audioUrl) return;
      this.sound.unlock(); if (this.sound.muted) this.sound.setMuted(false);
      const go = () => void this.sound.speak(it.audioUrl!);
      if (this.sound.running) go(); else setTimeout(go, 150);
    });
  }

  get isOpen() { return this.root.classList.contains('open'); }
  get current() { return this.item; }

  open(item: Item) {
    this.item = item;
    this.title.textContent = `#${item.id}`;
    this.meta.textContent = '';                       // never say who or what sent it
    this.stream.textContent = item.stream ?? '';      // no model-generated text yet: show nothing
    this.translation.textContent = item.translation ?? '';
    this.translation.style.display = item.translation ? '' : 'none';
    (this.stream as HTMLElement).dir = item.lang === 'he' || item.lang === 'ar' ? 'rtl' : 'auto';
    const has = { raw: !!item.rawUrl, processed: !!item.processedUrl };
    for (const t of this.tabs) t.style.display = has.raw && has.processed ? '' : 'none';
    this.listen.style.display = item.audioUrl ? '' : 'none';
    (this.stream.parentElement as HTMLElement).style.display = item.stream ? '' : 'none';
    this.show(has.processed ? 'processed' : 'raw');
    this.root.classList.add('open');
    this.onOpen();
  }

  private show(k: 'raw' | 'processed') {
    const it = this.item!;
    this.tabs.forEach((t) => t.classList.toggle('on', t.dataset.k === k));
    this.credit.textContent = k === 'raw' ? (it.credit ?? '') : '';
    this.img.alt = `${k === 'raw' ? 'original' : 'reflected'} picture #${it.id}`;
    this.img.src = (k === 'raw' ? it.rawUrl : it.processedUrl) ?? it.rawUrl ?? it.processedUrl ?? this.fromTexture(it);
  }

  private fromTexture(it: Item): string { return textureDataUrl(it); }

  close() { this.root.classList.remove('open'); this.sound.stopVoice(); this.item = null; }
}

export class AboutPanel {
  private root = document.getElementById('about')!;
  constructor() {
    document.getElementById('about-btn')!.addEventListener('click', () => this.toggle());
    this.root.querySelector('.x')!.addEventListener('click', () => this.toggle(false));
    this.root.addEventListener('pointerdown', (e) => { if (e.target === this.root) this.toggle(false); });
    addEventListener('keydown', (e) => { if (e.key === 'Escape') this.toggle(false); });
  }
  get isOpen() { return this.root.classList.contains('open'); }
  toggle(open = !this.isOpen) { this.root.classList.toggle('open', open); }
}
