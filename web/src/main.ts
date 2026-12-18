import * as THREE from 'three';
import { Artist } from './artist';
import { Sound } from './audio';
import { AboutPanel, ItemPanel, NowShowing } from './panel';
import { CameraRig } from './cameraRig';
import { Director } from './director';
import { ScreenManager } from './screens';
import { DemoSource, ItemSource, Manipulator } from './source';
import { HttpSource, NoServer } from './httpSource';
import { Tree } from './tree';
import { Incinerator } from './incinerator';
import { northWall } from './wallText';
import { INCINERATOR, ROOM, World } from './world';

const params = new URLSearchParams(location.search);
const coarse = matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 700;
const lowPower = coarse || params.has('low');

const renderer = new THREE.WebGLRenderer({ antialias: !lowPower, powerPreference: 'high-performance', preserveDrawingBuffer: params.has('capture') });
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 0.95;
renderer.shadowMap.enabled = !lowPower;
renderer.setPixelRatio(Math.min(devicePixelRatio, lowPower ? 1.25 : 1.75));
renderer.setSize(innerWidth, innerHeight);
document.body.prepend(renderer.domElement);

const world = new World(lowPower);
// reflections: bake the empty gallery itself into an environment map, so metal and glossy parts reflect the room
const pmrem = new THREE.PMREMGenerator(renderer);
world.scene.environment = pmrem.fromScene(world.scene, 0.02, 0.1, 100, { size: 256, position: new THREE.Vector3(0, 2, 0) } as any).texture;
world.scene.environmentIntensity = 0.5;
if (!lowPower) world.enableReflections();
const camera = new THREE.PerspectiveCamera(58, innerWidth / innerHeight, 0.05, 400);
const rig = new CameraRig(camera, renderer.domElement);

const wall = northWall();
world.scene.add(wall.mesh);
const furnace = new Incinerator(INCINERATOR, ROOM.height, lowPower);
world.scene.add(furnace.group);
const tree = new Tree(30, lowPower);
world.scene.add(tree.group);
const screens = new ScreenManager(world.scene, tree.sockets);
const artist = new Artist();
world.scene.add(artist.group);

// shadows
const blob = (r: number, o: number) => {
  const m = new THREE.Mesh(new THREE.CircleGeometry(r, 20), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: o, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.position.y = 0.03; return m;
};
// real shadows are on for capable devices; low-power devices get a cheap blob under the artist
const artistShadow = blob(0.5, lowPower ? 0.3 : 0);
artistShadow.visible = lowPower;
world.scene.add(artistShadow);

// ?demo = fabricated items; otherwise the Django API (same origin, or ?api=http://host:port). Falls back to demo
// only when the server was never reachable and nothing is cached.
const useDemo = params.has('demo');
let source: ItemSource & { manipulator: Manipulator } = useDemo ? new DemoSource() : new HttpSource(params.get('api') ?? '');
const sound = new Sound(lowPower);
const director = new Director(artist, tree, screens, source.manipulator, furnace);
let speaking = 0;                                       // stories whose audio is still being fetched
director.presentReady = () => !wall.busy && speaking === 0;
director.onPresent = (it) => {
  if (!it.stream) return;
  nowShowing.show(it);
  const rtl = it.lang === 'he' || it.lang === 'ar';
  if (!it.audioUrl || !sound.canSpeak) { wall.push(it.stream, { rtl }); return; }
  speaking++;
  sound.speak(it.audioUrl).then((seconds) => wall.push(it.stream!, { rtl, seconds: seconds ?? undefined }))
    .finally(() => { speaking--; });                    // text types over the length of the whisper; silent if it failed
};

const hud = document.getElementById('hud')!;
const help = document.getElementById('help')!;
const modeBtn = document.getElementById('mode') as HTMLButtonElement;
let hudTimer = 0;
director.log = (msg) => {
  hud.textContent = msg;
  hud.style.opacity = '0.8';
  clearTimeout(hudTimer);
  hudTimer = window.setTimeout(() => (hud.style.opacity = '0.25'), 6000);
};

function setHelp(m: string) {
  help.innerHTML = m === 'first'
    ? (coarse ? 'left: move &nbsp; right: look' : 'WASD move · shift run · mouse look · Q/E turn · I picture')
    : 'I: picture of the current story';
  modeBtn.textContent = m === 'first' ? 'guided view [F]' : 'first person [F]';
}
rig.onModeChange = setHelp;
modeBtn.addEventListener('click', () => { rig.toggle(); modeBtn.blur(); });
setHelp('guided');

let t = 0;
function step(dt: number) {
  t += dt;
  tree.update(t);
  screens.update(dt, t);
  director.update(dt, t);
  world.update(dt, t);
  wall.update(dt);
  furnace.update(dt, t);
  const p = artist.group.position;
  artistShadow.position.set(p.x, 0.03, p.z);
  artistShadow.scale.setScalar(1 + p.y * 0.25);
  (artistShadow.material as THREE.MeshBasicMaterial).opacity = 0.35 / (1 + p.y * 0.6);
  rig.update(dt, t, artist.group.position);
}
function render() { renderer.render(world.scene, camera); }

addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
});

(async () => {
  let initial;
  try {
    initial = await source.initial();
  } catch (e) {
    if (!(e instanceof NoServer)) console.warn(e);
    director.log('server unreachable and nothing cached: showing demo pictures');
    source = new DemoSource();
    director.manipulator = source.manipulator;
    initial = await source.initial();
  }
  initial.forEach((it) => director.placeInstantly(it, 0));
  source.onNew((it) => director.enqueue(it));
  // warm up the simulation so the first frame already has swaying screens
  for (let i = 0; i < 120; i++) step(1 / 60);

  // debug / headless hooks
  (window as any).__tree = { sound, source, step, render, director, rig, camera, furnace, wall, screens };

  if (params.has('freeze')) { render(); return; }

  let last = performance.now();
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    step(dt);
    render();
  });
})();

// ---- volume slider, about, and the detail panel (click a screen) ----
const vol = document.getElementById('vol') as HTMLInputElement;
vol.value = String(sound.volume);
vol.addEventListener('input', () => { sound.unlock(); sound.setVolume(parseFloat(vol.value)); if (sound.muted && sound.volume > 0) sound.setMuted(false); });
for (const [id, bus] of [['mix-bed', 'bed'], ['mix-voice', 'voice']] as const) {
  const el = document.getElementById(id) as HTMLInputElement;
  el.value = String(sound.mix[bus]);
  el.addEventListener('input', () => { sound.unlock(); sound.setMix(bus, parseFloat(el.value)); });
}
const TESTS = [
  { file: 'es-man.ogg', text: 'la ventana respira despacio y nadie sabe contar las escaleras. alguien dej\u00f3 la lluvia encendida en la cocina, y el \u00e1rbol escucha c\u00f3mo cada pantalla recuerda lo que olvidamos.' },
  { file: 'fr-woman.ogg', text: "la rivi\u00e8re se souvient de la lumi\u00e8re orange derri\u00e8re la fen\u00eatre. quelqu'un compte les pas dans le couloir, deux fois, parce que le premier appartient \u00e0 un autre." },
  { file: 'fr-child.ogg', text: "est-ce que les arbres r\u00eavent des images que nous leur donnons? moi je crois que oui, et que le matin ils les oublient doucement, comme les nuages." },
];
let testNo = 0;
const mixNote = document.getElementById('mix-note')!;
document.getElementById('mix-test')!.addEventListener('click', async () => {
  sound.unlock(); if (sound.muted) sound.setMuted(false);
  for (let i = 0; i < 20 && !sound.running; i++) await new Promise((r) => setTimeout(r, 100));
  const t = TESTS[testNo++ % TESTS.length];
  const secs = await sound.speak(new URL('whispers/' + t.file, location.href).href);
  mixNote.textContent = secs ? `playing ${t.file.replace('.ogg', '')} (${secs.toFixed(0)} s)` : 'could not play: is the sound blocked by the browser, or the volume at 0?';
  if (secs) wall.push(t.text, { seconds: secs });
});
const mixer = document.getElementById('mixer')!, mixerBtn = document.getElementById('mixer-btn')!;
mixerBtn.addEventListener('click', () => { const o = mixer.classList.toggle('open'); mixerBtn.setAttribute('aria-expanded', String(o)); mixerBtn.blur(); });
addEventListener('pointerdown', (e) => { if (mixer.classList.contains('open') && !mixer.contains(e.target as Node) && e.target !== mixerBtn) { mixer.classList.remove('open'); mixerBtn.setAttribute('aria-expanded', 'false'); } });
new AboutPanel();
const panel = new ItemPanel(sound);
const nowShowing = new NowShowing(panel);
panel.onOpen = () => { if (document.pointerLockElement) document.exitPointerLock(); };
const ray = new THREE.Raycaster();
function pick(cx: number, cy: number) {
  const locked = !!document.pointerLockElement;
  const ndc = locked ? new THREE.Vector2(0, 0) : new THREE.Vector2((cx / innerWidth) * 2 - 1, -(cy / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const groups = screens.hangers.filter((h) => !h.disposed && !h.fallen).map((h) => h.screenGroup);
  const hit = ray.intersectObjects(groups, true)[0];
  if (!hit) return null;
  return screens.hangers.find((h) => { let o: THREE.Object3D | null = hit.object; while (o) { if (o === h.screenGroup) return true; o = o.parent; } return false; }) ?? null;
}
let down: { x: number; y: number; t: number } | null = null;
renderer.domElement.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
renderer.domElement.addEventListener('pointerup', (e) => {
  const d = down; down = null;
  if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6 || performance.now() - d.t > 600) return;    // a drag/look, not a click
  const h = pick(e.clientX, e.clientY);
  if (h) panel.open(h.item);
});
renderer.domElement.addEventListener('pointermove', (e) => { if (!coarse && e.buttons === 0 && !document.pointerLockElement) renderer.domElement.style.cursor = pick(e.clientX, e.clientY) ? 'pointer' : ''; });
// keyboard: I = open/close the picture panel for what you are looking at (first person: the crosshair), else the item being told now
addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() !== 'i' || e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement)?.tagName === 'INPUT') return;
  if (panel.isOpen) { panel.close(); return; }
  const h = (rig.mode === 'first' ? pick(innerWidth / 2, innerHeight / 2) : null) ?? director.lastPresented;
  if (h && !h.disposed) panel.open(h.item);
});
(window as any).__panel = { panel, pick, nowShowing };

// Enter gate (the click is also the user gesture that lets audio start)
const gate = document.getElementById('gate')!;
const muteBtn = document.getElementById('mute') as HTMLButtonElement;
const showMute = (m: boolean) => { muteBtn.textContent = m ? 'sound off' : 'sound on'; muteBtn.setAttribute('aria-pressed', String(m)); muteBtn.style.opacity = m ? '0.7' : '1'; };
showMute(sound.muted); sound.onChange = showMute;
muteBtn.addEventListener('click', () => { sound.unlock(); sound.setMuted(!sound.muted); muteBtn.blur(); });
for (const ev of ['keydown', 'pointerdown'] as const) addEventListener(ev, () => { if (!sound.ctx) sound.unlock(); }, { once: false, passive: true });
const enter = () => { sound.unlock(); gate.style.opacity = '0'; setTimeout(() => gate.remove(), 1300); };
gate.addEventListener('click', enter);
if (params.has('skipgate')) gate.remove();
