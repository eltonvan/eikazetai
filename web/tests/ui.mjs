// Top bar, volume slider, about panel, click-to-open detail panel (against the real server + fake worker items).
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { chromium } from 'playwright';
const FILE = 'file://' + path.resolve(import.meta.dirname, '../dist/index.html');
const SHOTS = process.env.SHOTS ?? path.join(import.meta.dirname, 'shots');
let failed = 0; const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  — ' + x : ''}`); if (!ok) failed++; };
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
for (const [w, h] of [[1280, 720], [390, 800]]) {
  const p = await (await b.newContext({ viewport: { width: w, height: h } })).newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(FILE + '?demo&freeze&skipgate&capture'); await p.waitForFunction(() => window.__tree, null, { timeout: 30000 });
  await p.evaluate(() => { localStorage.setItem('elton.notice.v1', '1'); document.getElementById('cookie')?.remove(); });
  const bar = await p.locator('#bar').boundingBox();
  check(`${w}: top bar spans the width, says eikázetai`, bar.width === w && Math.abs(bar.height - 156) < 1 && /eik[aá]zetai/i.test(await p.textContent('#bar h1')));
  const bg = await p.$eval('#bar', (e) => getComputedStyle(e).backgroundColor);
  check(`${w}: bar background is half transparent`, /rgba\(.*0\.\d+\)/.test(bg), bg);
  const bb = await Promise.all(['#bar h1', '#mixer-btn', '#mute', '#about-btn'].map((s) => p.locator(s).boundingBox()));
  check(`${w}: title, slider, mute, about all fit inside the bar`, bb.every((x) => x && x.x >= 0 && x.x + x.width <= w + 0.5 && x.y >= 0 && x.y + x.height <= 157), JSON.stringify(bb.map((x) => [Math.round(x.x), Math.round(x.width)])));
  // mixer: master + background + voices
  await p.click('#mixer-btn');
  check(`${w}: mixer opens with three sliders`, (await p.isVisible('#mixer')) && (await p.locator('#mixer input').count()) === 3);
  const mb = await p.locator('#mixer').boundingBox(); check(`${w}: mixer fits on screen`, mb.x >= 0 && mb.x + mb.width <= w && mb.y + mb.height <= h);
  await p.fill('#vol', '0.3');
  check(`${w}: slider sets volume and persists`, (await p.evaluate(() => window.__tree.sound.volume)) === 0.3 && (await p.evaluate(() => localStorage.getItem('elton.volume.v1'))) === '0.3');
  await p.waitForTimeout(300);
  const lvl = async () => p.evaluate(async () => { const s = window.__tree.sound; let m = 0; for (let i = 0; i < 25; i++) { m += s.level(); await new Promise((r) => setTimeout(r, 40)); } return m / 25; });
  await p.fill('#vol', '0.8'); await p.waitForTimeout(500); const loud = await lvl();
  await p.fill('#vol', '0.2'); await p.waitForTimeout(500); const quiet = await lvl();
  check(`${w}: lower slider = quieter output`, quiet < loud * 0.5 && quiet > 0, `${loud.toFixed(4)} -> ${quiet.toFixed(4)}`);
  await p.fill('#vol', '0'); await p.waitForTimeout(500);
  check(`${w}: slider at 0 is silent`, (await lvl()) < 0.0005);
  await p.fill('#vol', '0.8');
  // background and voices are separate channels: background down must not change the voice level and vice versa
  const url = await p.evaluate(() => { const sr = 16000, n = sr * 2, v = new DataView(new ArrayBuffer(44 + n * 2)); const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, (Math.random() * 2 - 1) * 3000, true); return URL.createObjectURL(new Blob([v.buffer], { type: 'audio/wav' })); });
  await p.fill('#mix-voice', '0'); await p.fill('#mix-bed', '0.8'); await p.waitForTimeout(500);
  const bedOnly = await lvl();
  await p.evaluate((u) => window.__tree.sound.speak(u), url); await p.waitForTimeout(300);
  const voiceMuted = await lvl();
  check(`${w}: voices slider at 0 silences whispers but keeps the background`, bedOnly > 0.005 && voiceMuted < bedOnly * 1.4, `${bedOnly.toFixed(4)} / ${voiceMuted.toFixed(4)}`);
  await p.fill('#mix-voice', '0.8'); await p.evaluate((u) => window.__tree.sound.speak(u), url); await p.waitForTimeout(400);
  const voiceOn = await lvl();
  await p.fill('#mix-bed', '0'); await p.waitForTimeout(500);
  const voiceOnly = await lvl();
  check(`${w}: background slider at 0 removes the hum but keeps whispers`, voiceOn > bedOnly * 1.5 && voiceOnly > 0.01 && voiceOnly < voiceOn, `${voiceOn.toFixed(4)} -> ${voiceOnly.toFixed(4)}`);
  await p.fill('#mix-bed', '0.5');
  await p.reload(); await p.waitForFunction(() => window.__tree, null, { timeout: 30000 });
  check(`${w}: mixer settings remembered after reload`, (await p.evaluate(() => JSON.stringify(window.__tree.sound.mix))) === '{"bed":0.5,"voice":0.8}' && (await p.evaluate(() => window.__tree.sound.volume)) === 0.8);
  await p.click('#mixer-btn'); await p.fill('#mix-bed', '0.8');
  await p.mouse.click(w / 2, h - 5); check(`${w}: clicking elsewhere closes the mixer`, !(await p.isVisible('#mixer')));
  // about
  await p.click('#about-btn');
  check(`${w}: about opens with the project text`, (await p.isVisible('#about')) && /We never see the world; we guess it/.test(await p.textContent('#about')) && /anything but the fruit/.test(await p.textContent('#about')));
  await p.evaluate(() => window.__tree.render()); await p.screenshot({ path: path.join(SHOTS, `about_${w}.png`) });
  await p.keyboard.press('Escape'); check(`${w}: Esc closes about`, !(await p.isVisible('#about')));
  // click a screen
  await p.evaluate(() => { const T = window.__tree; const h = T.screens.hangers.find((x) => x.item.stream) ?? T.screens.hangers[0]; T.camera.position.set(0, 3, 9); T.camera.lookAt(0, 3.5, 0); T.camera.updateMatrixWorld(); T.screens.hangers.forEach((q) => q.root.updateMatrixWorld(true)); window.__t = h.item.id; });
  const xy = await p.evaluate(() => { const T = window.__tree; const hs = T.screens.hangers.filter((h) => !h.fallen); for (const h of hs) { const v = h.face.getWorldPosition(new (T.camera.position.constructor)()).project(T.camera); const x = (v.x + 1) / 2 * innerWidth, y = (1 - v.y) / 2 * innerHeight; if (x > 20 && x < innerWidth - 20 && y > 70 && y < innerHeight - 20) { const hit = window.__panel.pick(x, y); if (hit === h) return { x, y, id: h.item.id }; } } return null; });
  check(`${w}: found a screen under the pointer`, !!xy, JSON.stringify(xy));
  if (xy) {
    await p.mouse.move(xy.x, xy.y); await p.mouse.down(); await p.mouse.move(xy.x + 40, xy.y + 5, { steps: 3 }); await p.mouse.up();
    check(`${w}: dragging does not open the panel`, !(await p.isVisible('#panel')));
    await p.mouse.click(xy.x, xy.y);
    check(`${w}: clicking a screen opens the panel for that item`, (await p.isVisible('#panel')) && (await p.textContent('#panel-title')) === `#${xy.id}`);
    const imgOk = await p.evaluate(() => { const i = document.getElementById('panel-img'); return i.src.startsWith('data:') && i.naturalWidth > 50; });
    check(`${w}: panel shows the picture`, imgOk);
    check(`${w}: an item without a generated story shows no text and no sender`, !(await p.isVisible('#panel .txt')) && !/owner|telegram|camera|not been told/i.test(await p.textContent('#panel')));
    await p.screenshot({ path: path.join(SHOTS, `panel_${w}.png`) });
    await p.click('#panel .x'); check(`${w}: panel closes`, !(await p.isVisible('#panel')));
  }
  // docked "last story" preview
  check(`${w}: preview hidden before any story`, !(await p.isVisible('#now')));
  await p.evaluate(() => { const T = window.__tree; T.director.onPresent(T.screens.hangers.find((x) => x.item.stream)?.item ?? Object.assign(T.screens.hangers[1].item, { stream: 'a test story about a window' })); });
  check(`${w}: preview appears with the item`, (await p.isVisible('#now')) && /#\d+/.test(await p.textContent('#now-id')));
  check(`${w}: preview shows a picture`, await p.evaluate(() => document.getElementById('now-img').naturalWidth > 20));
  const nb = await p.locator('#now').boundingBox(); const bar2 = await p.locator('#bar').boundingBox();
  check(`${w}: preview sits below the bar, on screen`, nb.y >= bar2.height && nb.x >= 0 && nb.x + nb.width <= w && nb.y + nb.height < h);
  await p.screenshot({ path: path.join(SHOTS, `now_${w}.png`) });
  await p.click('#now'); check(`${w}: clicking the preview opens the full panel`, await p.isVisible('#panel')); await p.keyboard.press('Escape');
  // keyboard shortcut I: opens the picture of the story being told, closes again
  await p.evaluate(() => { const T = window.__tree; T.director.lastPresented = T.screens.hangers[2]; });
  await p.keyboard.press('i');
  check(`${w}: I opens the panel for the presented item`, (await p.isVisible('#panel')) && (await p.textContent('#panel-title')) === `#${await p.evaluate(() => window.__tree.screens.hangers[2].item.id)}`);
  await p.keyboard.press('i'); check(`${w}: I closes it again`, !(await p.isVisible('#panel')));
  await p.keyboard.press('i'); await p.keyboard.press('Escape'); check(`${w}: Esc closes it too`, !(await p.isVisible('#panel')));
  check(`${w}: no page errors`, errs.length === 0, errs.join('|'));
}
await b.close(); console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
