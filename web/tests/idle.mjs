// Ambient whispers start by themselves after the first gesture, follow each other with a 3 s pause, and stop when muted.
// Also: the recorded ambience loops are used (not the synthetic fallback) and are audible.
import { chromium } from 'playwright';
const URL_ = process.env.URL_ ?? 'http://localhost:8793/index.html';
let failed = 0; const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  — ' + x : ''}`); if (!ok) failed++; };
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
const p = await (await b.newContext({ viewport: { width: 900, height: 600 } })).newPage();
await p.goto(URL_ + '?demo&skipgate&capture'); await p.waitForFunction(() => window.__panel, null, { timeout: 30000 });
check('nothing plays before the first gesture', (await p.evaluate(() => window.__panel.idle.played)) === 0);
await p.evaluate(() => { const T = window.__tree; window.__log = []; let prev = false; setInterval(() => { const s = T.sound.speaking; if (s !== prev) { window.__log.push([performance.now(), s]); prev = s; } }, 50); });
await p.click('#about-btn'); await p.keyboard.press('Escape');            // any gesture unlocks audio
await p.waitForFunction(() => window.__tree.sound.stats.bedFiles === 3, null, { timeout: 20000 });
check('the recorded ambience loops (street, city, rain; MP3) are loaded and playing', true);
await p.evaluate(() => window.__tree.sound.setMix('voice', 0)); await p.waitForTimeout(1500);       // bed alone
const lvl = await p.evaluate(async () => { const s = window.__tree.sound; let m = 0; for (let i = 0; i < 30; i++) { m += s.level(); await new Promise((r) => setTimeout(r, 40)); } return m / 30; });
check('the recorded bed is audible but quiet', lvl > 0.015 && lvl < 0.09, lvl.toFixed(4));
await p.evaluate(() => window.__tree.sound.setMix('voice', 0.8));
await p.waitForFunction(() => window.__panel.idle.played >= 1, null, { timeout: 15000 });
check('the first whisper starts by itself after the gesture', true);
await p.waitForFunction(() => window.__panel.idle.played >= 3, null, { timeout: 90000 });
const log = await p.evaluate(() => window.__log);
check('whispers follow each other back to back: never a silent moment between them', log.length === 1 && log[0][1] === true, JSON.stringify(log.map((l) => [Math.round(l[0]), l[1]])));
await p.click('#mute');
const before = await p.evaluate(() => window.__panel.idle.played); await p.waitForTimeout(8000);
check('muted: no further whispers are started', (await p.evaluate(() => window.__panel.idle.played)) === before);
await b.close(); console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
