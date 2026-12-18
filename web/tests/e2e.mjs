// Phase 3 acceptance, headless: real Django server serving web/dist + real fake worker, driven by Playwright.
//   npm run build && node tests/e2e.mjs        (needs server/.venv and worker/.venv; screenshots -> $SHOTS or ./tests/shots)
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SERVER = path.join(ROOT, 'server'), WORKER = path.join(ROOT, 'worker');
const PY = (d) => path.join(d, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const SHOTS = process.env.SHOTS ?? path.join(import.meta.dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const PORT = 8791, BASE = `http://127.0.0.1:${PORT}`, TOKEN = 'e2e-token';
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'elton-web-e2e-'));
const env = { ...process.env, DEBUG: '1', DATA_DIR: data, WORKER_TOKEN: TOKEN, WEB_DIST: path.join(ROOT, 'web/dist') };
const manage = (...a) => { const r = spawnSync(PY(SERVER), ['manage.py', ...a], { cwd: SERVER, env }); if (r.status) throw new Error(r.stderr + ''); };

let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

manage('migrate', '-v0');
manage('seed', '8');
let srv = spawn(PY(SERVER), ['-m', 'uvicorn', 'elton.asgi:application', '--port', String(PORT)], { cwd: SERVER, env, stdio: 'ignore' });
for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/api/health')).ok) break; } catch {} await sleep(200); }

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const errors = [];
const boot = async (c, url) => {
  const page = await c.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.__tree, null, { timeout: 30000 });
  return page;
};
// advance the simulation faster than real time; stop early when `until` (run in page) becomes true
const run = (page, seconds, untilSrc = 'false') => page.evaluate(([n, src]) => {
  const T = window.__tree, until = new Function('T', `return (${src});`);
  for (let i = 0; i < n * 30; i++) { T.step(1 / 30); if (until(T)) return i / 30; }
  return -1;
}, [seconds, untilSrc]);
const snap = async (page, name) => { await page.evaluate(() => window.__tree.render()); await page.screenshot({ path: path.join(SHOTS, name) }); };

// ---------- A. server up: presentation loop ----------
console.log('--- A. presentation loop, server up');
let page = await boot(ctx, `${BASE}/?freeze&skipgate&capture`);
await page.evaluate(() => { const d = window.__tree.director, orig = d.onPresent; window.__log = []; d.onPresent = (it) => { window.__log.push(it.id); orig(it); }; });
const n0 = await page.evaluate(() => window.__tree.screens.hangers.length);
check('tree grown from /api/items', n0 === 8, `${n0} screens`);
const nProc = await page.evaluate(() => window.__tree.screens.hangers.filter((h) => h.item.stream).length);
check('processed items carry their stream', nProc === 4, `${nProc}`);

const presented = [];
let sawCrossfade = false, wallText = '';
for (let round = 0; round < 6; round++) {
  const t = await run(page, 400, `T.director.job?.present && T.director.state === 'act' && T.director.timer < 2.2`);
  if (t < 0) break;
  const info = await page.evaluate(() => {
    const T = window.__tree, h = T.director.job.hanger;
    window.__pres = h;
    return { id: h.item.id, busy: T.wall.busy };
  });
  presented.push(info.id);
  if (round === 1) {
    // texture loads in real time; then let the crossfade run to ~50% and take close-ups
    await sleep(800);
    await run(page, 1.6);
    const mid = await page.evaluate(() => window.__pres.mat.uniforms.uMix.value);
    sawCrossfade = mid > 0.1 && mid < 0.95;
    check('crossfade in progress mid-presentation', sawCrossfade, `uMix=${mid.toFixed(2)}`);
    check('wall busy with the stream', info.busy);
    await page.evaluate(() => {
      const T = window.__tree, h = window.__pres, p = h.centerWorld(new h.root.position.constructor());
      T.camera.position.set(p.x + 0.0, p.y + 0.1, p.z + 1.5); T.camera.lookAt(p);
    });
    await snap(page, 'A1_crossfade_closeup.png');
    await run(page, 3);                       // finish crossfade
    await page.evaluate(() => { const T = window.__tree, h = window.__pres, p = h.centerWorld(new h.root.position.constructor());
      T.camera.position.set(p.x, p.y + 0.1, p.z + 1.5); T.camera.lookAt(p); });
    await snap(page, 'A2_after_crossfade_closeup.png');
    await page.evaluate(() => { const T = window.__tree; T.camera.position.set(0, 3, 9); T.camera.lookAt(0, 4, -12); });
    await run(page, 25);
    await snap(page, 'A3_wall_stream.png');
    wallText = await page.evaluate(() => window.__tree.wall.mesh.material.map.image.toDataURL().length);
  }
  await run(page, 20);
}
await run(page, 600);
const log = await page.evaluate(() => window.__log);
check('presented several times', log.length >= 5, log.join(','));
check('rotation: no immediate repeats', log.every((id, i) => i === 0 || id !== log[i - 1]), log.join(','));
check('rotation: every processed item before any repeats', new Set(log.slice(0, 4)).size === 4, log.slice(0, 4).join(','));

// ---------- B. new item arrives live (SSE): webcam job -> fake worker -> grown directly as processed ----------
console.log('--- B. live item over SSE');
manage('generate', '1');
const w = spawnSync(PY(WORKER), ['-m', 'elton_worker', '--fake', '--once'], { cwd: WORKER, env: { ...process.env, SERVER_URL: BASE, WORKER_TOKEN: TOKEN } });
check('fake worker processed the webcam job', (w.stderr + '').includes('processed 1 jobs'), (w.stderr + '').slice(-300));
let grown = false;
for (let i = 0; i < 40 && !grown; i++) {                 // SSE needs real time to deliver
  await sleep(250);
  grown = await page.evaluate(() => window.__tree.screens.hangers.length > 8 || window.__tree.director.queue.length > 0 || window.__tree.director.job?.kind === 'hang');
}
await run(page, 60, `T.screens.hangers.length === 9`);
const n1 = await page.evaluate(() => window.__tree.screens.hangers.length);
check('new item grown on the tree after SSE event', n1 === 9, `${n1} screens`);
const cam = await page.evaluate(() => { const h = window.__tree.screens.hangers.find((x) => x.item.id === 9); return h && { stream: !!h.item.stream }; });
check('webcam-origin item has stream, shown processed (no raw)', !!cam?.stream);
const au = await page.evaluate(async () => {
  const h = window.__tree.screens.hangers.find((x) => x.item.id === 9); const u = h.item.audioUrl;
  if (!u) return null; const r = await fetch(u); const b = new Uint8Array(await r.arrayBuffer());
  return { type: r.headers.get('content-type'), magic: String.fromCharCode(...b.slice(0, 4)), lang: h.item.lang, kb: b.length / 1024 };
});
check('processed item carries a whispered OGG (audioUrl, lang)', au && au.type === 'audio/ogg' && au.magic === 'OggS' && !!au.lang, JSON.stringify(au));
// presenting it with sound unlocked: the voice starts and the wall types the text over the length of the audio
await page.evaluate(() => { window.__tree.sound.unlock(); });
await page.waitForFunction(() => window.__tree.sound.running, null, { timeout: 5000 });
const pres = await page.evaluate(async () => {
  const T = window.__tree, it = T.screens.hangers.find((x) => x.item.id === 9).item;
  while (T.wall.busy) await new Promise((r) => setTimeout(r, 100));
  T.director.onPresent(it);
  for (let i = 0; i < 50 && T.sound.stats.voices === 0; i++) await new Promise((r) => setTimeout(r, 100));
  return { voices: T.sound.stats.voices, busy: T.wall.busy };
});
check('presenting an item with audio starts the whisper and the wall text', pres.voices === 1 && pres.busy, JSON.stringify(pres));
const tw = await page.evaluate(async () => {
  const T = window.__tree; document.getElementById('mixer-btn').click();
  const before = T.sound.stats.voices; document.getElementById('mix-test').click();
  for (let i = 0; i < 60 && T.sound.stats.voices === before; i++) await new Promise((r) => setTimeout(r, 100));
  return { played: T.sound.stats.voices - before, note: document.getElementById('mix-note').textContent, busy: T.wall.busy };
});
check('"play a test whisper" plays a real stored whisper from the server and types it on the wall', tw.played === 1 && /playing /.test(tw.note) && tw.busy, JSON.stringify(tw));
const idle = await page.evaluate(async () => {
  const I = window.__panel.idle; const langs = [];
  for (let k = 0; k < 4; k++) { if (await I.tick(true)) langs.push(I.last.lang + ':' + I.last.file); await new Promise((r) => setTimeout(r, 400)); }
  return { langs, gap: I.gapS };
});
check('ambient whispers: four ticks play four whispers, never the same language twice in a row', idle.langs.length === 4 && idle.langs.every((x, i) => i === 0 || x.split(':')[0] !== idle.langs[i - 1].split(':')[0]), JSON.stringify(idle));
check('ambient whispers: back to back, no pause', idle.gap === 0);
const gated = await page.evaluate(async () => { const I = window.__panel.idle, T = window.__tree; const before = T.sound.voiceRemaining; const ok = await I.tick(false); return { ok, before, after: T.sound.voiceRemaining, speaking: T.sound.speaking }; });
check('the next ambient whisper is queued behind the current one (no overlap, no gap)', gated.ok && gated.after > gated.before + 8 && gated.speaking, JSON.stringify(gated));
await page.evaluate(() => { window.__tree.camera.position.set(0, 3, 9); window.__tree.camera.lookAt(0, 3.5, 0); });
await snap(page, 'B_tree_with_new_item.png');

// an item created by a *different process* (what the Telegram bot does) must reach the open page via SSE
manage('seed', '1');
for (let i = 0; i < 40; i++) { await sleep(250); if (await page.evaluate(() => window.__tree.director.queue.some((q) => q.id === 10) || window.__tree.screens.hangers.length > 9 || window.__tree.director.job?.item?.id === 10)) break; }
await run(page, 90, `T.screens.hangers.length === 10`);
check('item inserted by another process appears via SSE', (await page.evaluate(() => window.__tree.screens.hangers.length)) === 10);

// ---------- C. server dies mid-session ----------
console.log('--- C. server dies');
srv.kill('SIGKILL'); await sleep(500);
await page.evaluate(() => { for (let i = 0; i < 30 * 200; i++) window.__tree.step(1 / 30); });
check('open page keeps running with server dead', await page.evaluate(() => window.__tree.screens.hangers.length >= 8));
await browser.close();

// html served by a separate static origin (e.g. a CDN), API on :PORT with CORS for that origin
console.log('--- D. cross-origin page, cached metadata');
const env2 = { ...env, SITE_ORIGIN: 'http://127.0.0.1:8792' };
srv = spawn(PY(SERVER), ['-m', 'uvicorn', 'elton.asgi:application', '--port', String(PORT)], { cwd: SERVER, env: env2, stdio: 'ignore' });
for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/api/health')).ok) break; } catch {} await sleep(200); }
const st = spawn('python3', ['-m', 'http.server', '8792', '-d', path.join(ROOT, 'web/dist')], { stdio: 'ignore' });
await sleep(800);
const b2 = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const c2 = await b2.newContext({ viewport: { width: 1280, height: 720 } });
const URL2 = `http://127.0.0.1:8792/?freeze&skipgate&capture&api=${encodeURIComponent(BASE)}`;
const p1 = await boot(c2, URL2);
check('CORS: cross-origin page loads items from API', (await p1.evaluate(() => window.__tree.screens.hangers.length)) === 10);
srv.kill('SIGKILL'); await sleep(500);
const p4 = await boot(c2, URL2);                         // same origin => localStorage cache
const cached = await p4.evaluate(() => ({ n: window.__tree.screens.hangers.length, streams: window.__tree.screens.hangers.filter((h) => h.item.stream).length }));
check('cold start with dead API uses cached metadata', cached.n === 10 && cached.streams === 6, JSON.stringify(cached));
await run(p4, 300, `T.wall.busy`);
check('replays stored streams on the wall without a server', await p4.evaluate(() => window.__tree.wall.busy));
await run(p4, 40);
await snap(p4, 'D_offline_cached.png');
// never reachable, nothing cached -> demo fallback
const c3 = await b2.newContext({ viewport: { width: 1280, height: 720 } });
const p5 = await boot(c3, URL2);
check('no server + no cache falls back to demo items', (await p5.evaluate(() => window.__tree.screens.hangers.length)) === 24);
st.kill(); await b2.close();

check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
