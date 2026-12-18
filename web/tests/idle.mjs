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
check('the recorded ambience loops (street, city, rain) are loaded and playing', true);
await p.waitForTimeout(1200);
const lvl = await p.evaluate(async () => { const s = window.__tree.sound; let m = 0; for (let i = 0; i < 30; i++) { m += s.level(); await new Promise((r) => setTimeout(r, 40)); } return m / 30; });
check('the recorded bed is audible but quiet', lvl > 0.004 && lvl < 0.15, lvl.toFixed(4));
await p.waitForFunction(() => window.__panel.idle.played >= 1, null, { timeout: 15000 });
check('the first whisper starts by itself after the gesture', true);
await p.waitForFunction(() => window.__panel.idle.played >= 3, null, { timeout: 90000 });
const log = await p.evaluate(() => window.__log);
const gaps = []; for (let i = 2; i < log.length; i += 2) gaps.push((log[i][0] - log[i - 1][0]) / 1000);
check('each whisper starts about 3 s after the previous one ended', gaps.length >= 2 && gaps.every((g) => g > 2.5 && g < 4.5), gaps.map((g) => g.toFixed(2)).join(', ') + ' s');
await p.click('#mute');
const before = await p.evaluate(() => window.__panel.idle.played); await p.waitForTimeout(8000);
check('muted: no further whispers are started', (await p.evaluate(() => window.__panel.idle.played)) === before);
await b.close(); console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
