// Ambient whispers start by themselves after the first user gesture and keep rotating (period shortened via ?whisperms).
import { chromium } from 'playwright';
const URL_ = process.env.URL_ ?? 'http://localhost:8793/index.html';
let failed = 0; const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  — ' + x : ''}`); if (!ok) failed++; };
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
const p = await (await b.newContext({ viewport: { width: 900, height: 600 } })).newPage();
await p.goto(URL_ + '?demo&skipgate&capture&whisperms=3000'); await p.waitForFunction(() => window.__panel, null, { timeout: 30000 });
check('nothing plays before the first gesture', (await p.evaluate(() => window.__panel.idle.played)) === 0);
await p.click('#about-btn'); await p.keyboard.press('Escape');            // any gesture unlocks audio
await p.waitForFunction(() => window.__panel.idle.played >= 1, null, { timeout: 15000 });
check('the first whisper starts by itself after the gesture', true);
await p.waitForFunction(() => window.__panel.idle.played >= 2, null, { timeout: 45000 });
const seen = await p.evaluate(() => window.__panel.idle.last.file);
check('whispers keep coming on their own (a second one after the first ends)', true, seen);
await p.click('#mute');
const before = await p.evaluate(() => window.__panel.idle.played); await p.waitForTimeout(7000);
check('muted: no further whispers are started', (await p.evaluate(() => window.__panel.idle.played)) === before);
await b.close(); console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
