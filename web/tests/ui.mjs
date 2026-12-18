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
  check(`${w}: top bar spans the width, says Elton's world`, bar.width === w && bar.height < 70 && /elton.s world/i.test(await p.textContent('#bar h1')));
  const bg = await p.$eval('#bar', (e) => getComputedStyle(e).backgroundColor);
  check(`${w}: bar background is half transparent`, /rgba\(.*0\.\d+\)/.test(bg), bg);
  const bb = await Promise.all(['#bar h1', '#vol', '#mute', '#about-btn'].map((s) => p.locator(s).boundingBox()));
  check(`${w}: title, slider, mute, about all fit inside the bar`, bb.every((x) => x && x.x >= 0 && x.x + x.width <= w + 0.5 && x.y >= 0 && x.y + x.height <= 53), JSON.stringify(bb.map((x) => [Math.round(x.x), Math.round(x.width)])));
  // volume slider
  await p.fill('#vol', '0.3');
  check(`${w}: slider sets volume and persists`, (await p.evaluate(() => window.__tree.sound.volume)) === 0.3 && (await p.evaluate(() => localStorage.getItem('elton.volume.v1'))) === '0.3');
  await p.waitForTimeout(300);
  const lvl = async () => p.evaluate(async () => { const s = window.__tree.sound; let m = 0; for (let i = 0; i < 25; i++) { m += s.level(); await new Promise((r) => setTimeout(r, 40)); } return m / 25; });
  await p.fill('#vol', '0.8'); await p.waitForTimeout(500); const loud = await lvl();
  await p.fill('#vol', '0.2'); await p.waitForTimeout(500); const quiet = await lvl();
  check(`${w}: lower slider = quieter output`, quiet < loud * 0.5 && quiet > 0, `${loud.toFixed(4)} -> ${quiet.toFixed(4)}`);
  await p.fill('#vol', '0'); await p.waitForTimeout(500);
  check(`${w}: slider at 0 is silent`, (await lvl()) < 0.0005);
  await p.reload(); await p.waitForFunction(() => window.__tree, null, { timeout: 30000 });
  check(`${w}: volume remembered after reload`, (await p.inputValue('#vol')) === '0');
  await p.fill('#vol', '0.8');
  // about
  await p.click('#about-btn');
  check(`${w}: about opens with the project text`, (await p.isVisible('#about')) && /art project/.test(await p.textContent('#about')) && /invented/.test(await p.textContent('#about')));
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
    await p.screenshot({ path: path.join(SHOTS, `panel_${w}.png`) });
    await p.click('#panel .x'); check(`${w}: panel closes`, !(await p.isVisible('#panel')));
  }
  // keyboard shortcut I: opens the picture of the story being told, closes again
  await p.evaluate(() => { const T = window.__tree; T.director.lastPresented = T.screens.hangers[2]; });
  await p.keyboard.press('i');
  check(`${w}: I opens the panel for the presented item`, (await p.isVisible('#panel')) && (await p.textContent('#panel-title')) === `#${await p.evaluate(() => window.__tree.screens.hangers[2].item.id)}`);
  await p.keyboard.press('i'); check(`${w}: I closes it again`, !(await p.isVisible('#panel')));
  await p.keyboard.press('i'); await p.keyboard.press('Escape'); check(`${w}: Esc closes it too`, !(await p.isVisible('#panel')));
  check(`${w}: no page errors`, errs.length === 0, errs.join('|'));
}
await b.close(); console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
