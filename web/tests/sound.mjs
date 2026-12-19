// Sound: bed + voice are audible when unmuted, silent when muted, mute persists, voice pacing, ?low graph.
import path from 'node:path';
import { chromium } from 'playwright';
const FILE = 'file://' + path.resolve(import.meta.dirname, '../dist/index.html');
let failed = 0; const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  — ' + x : ''}`); if (!ok) failed++; };
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
const wait = (p, ms) => p.waitForTimeout(ms);
const meter = async (p, ms = 1500) => p.evaluate(async (ms) => {      // peak of RMS readings over a window
  const s = window.__tree.sound; let mx = 0, sum = 0, n = 0; const end = performance.now() + ms;
  while (performance.now() < end) { const v = s.level(); mx = Math.max(mx, v); sum += v; n++; await new Promise((r) => setTimeout(r, 40)); }
  return { max: mx, mean: sum / n };
}, ms);
// a 3 s test "whisper" (noise) as a blob URL, so no server is needed
const makeVoice = (p) => p.evaluate(() => {
  const sr = 16000, n = sr * 3, v = new DataView(new ArrayBuffer(44 + n * 2));
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, (Math.random() * 2 - 1) * 0.06 * 32767 * 1.7, true);
  return URL.createObjectURL(new Blob([v.buffer], { type: 'audio/wav' }));
});

for (const low of [false, true]) {
  const tag = low ? 'low' : 'full';
  const ctx = await b.newContext({ viewport: { width: 900, height: 600 } }); const p = await ctx.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(`${FILE}?demo&skipgate&capture${low ? '&low' : ''}`); await p.waitForFunction(() => window.__tree, null, { timeout: 30000 });
  check(`${tag}: no audio context before a gesture`, await p.evaluate(() => !window.__tree.sound.ctx));
  check(`${tag}: mute button visible, says sound on`, (await p.getAttribute('#mute', 'title')) === 'sound on');
  await p.click('#mute'); await p.click('#mute');                 // unlock via gesture, toggle off and on again
  check(`${tag}: context running after click`, await p.evaluate(() => window.__tree.sound.running));
  check(`${tag}: unmuted again`, (await p.getAttribute('#mute', 'title')) === 'sound on' && !(await p.evaluate(() => window.__tree.sound.muted)));
  await wait(p, 800);
  const bed = await meter(p); console.log(`      bed level (${tag}): mean ${bed.mean.toFixed(4)} max ${bed.max.toFixed(4)}`);
  check(`${tag}: street/subway bed is audible but quiet`, bed.mean > 0.004 && bed.max < 0.3, JSON.stringify(bed));
  const url = await makeVoice(p);
  const dur = await p.evaluate((u) => window.__tree.sound.speak(u), url);
  check(`${tag}: voice plays and reports its duration`, Math.abs(dur - 3) < 0.05, String(dur));
  const withVoice = await meter(p, 1200);
  check(`${tag}: voice makes it louder than the bed alone`, withVoice.mean > bed.mean * 1.5, `${withVoice.mean.toFixed(4)} vs ${bed.mean.toFixed(4)}`);
  await p.evaluate(() => window.__tree.sound.train(6)); await wait(p, 2500);
  const train = await meter(p, 1000); console.log(`      train level (${tag}): mean ${train.mean.toFixed(4)}`);
  check(`${tag}: a passing train is audible`, train.mean > bed.mean * 1.3 && (await p.evaluate(() => window.__tree.sound.stats.trains)) === 1);
  // mute
  await p.click('#mute'); await wait(p, 900);
  const muted = await meter(p, 800);
  check(`${tag}: muted output is silent`, muted.max < 0.0005, JSON.stringify(muted));
  check(`${tag}: button says sound off`, (await p.getAttribute('#mute', 'title')) === 'sound off' && (await p.getAttribute('#mute', 'aria-pressed')) === 'true');
  check(`${tag}: muted => stories are not fetched/played`, (await p.evaluate((u) => window.__tree.sound.speak(u), url)) === null);
  // persistence
  await p.reload(); await p.waitForFunction(() => window.__tree, null, { timeout: 30000 });
  check(`${tag}: mute survives a reload`, (await p.getAttribute('#mute', 'title')) === 'sound off' && await p.evaluate(() => window.__tree.sound.muted));
  await p.click('#mute'); await wait(p, 700);
  check(`${tag}: unmute works after reload`, (await meter(p, 800)).mean > 0.004);
  check(`${tag}: no page errors`, errs.length === 0, errs.join('|'));
  await ctx.close();
}
await b.close(); console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
