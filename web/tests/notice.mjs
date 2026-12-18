// Cookie/storage notice: shown on first visit, dismissible, remembered; and the old art-project footer is gone.
import path from 'node:path';
import { chromium } from 'playwright';
const FILE = 'file://' + path.resolve(import.meta.dirname, '../dist/index.html') + '?demo&freeze&skipgate&capture';
const SHOTS = process.env.SHOTS ?? path.join(import.meta.dirname, 'shots');
let failed = 0; const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  — ' + x : ''}`); if (!ok) failed++; };
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
for (const [w, h] of [[1280, 720], [390, 800]]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h } }); const p = await ctx.newPage();
  await p.goto(FILE); await p.waitForFunction(() => window.__tree, null, { timeout: 30000 });
  check(`${w}px: notice visible on first visit`, await p.isVisible('#cookie'));
  const t = await p.textContent('#cookie'); check(`${w}px: says no cookies are set`, /sets no cookies/.test(t) && /local storage/.test(t));
  const box = await p.locator('#cookie').boundingBox();
  check(`${w}px: fits the screen`, box.x >= 0 && box.x + box.width <= w, JSON.stringify(box));
  check(`${w}px: old art-project footer is gone`, !(await p.content()).includes('only the artist'));
  await p.evaluate(() => window.__tree.render()); await p.screenshot({ path: path.join(SHOTS, `notice_${w}.png`) });
  await p.click('#cookie-ok'); check(`${w}px: dismisses`, !(await p.isVisible('#cookie').catch(() => false)));
  await p.reload(); await p.waitForFunction(() => window.__tree, null, { timeout: 30000 });
  check(`${w}px: stays dismissed after reload`, (await p.locator('#cookie').count()) === 0 || !(await p.isVisible('#cookie')));
  await ctx.close();
}
await b.close(); console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
