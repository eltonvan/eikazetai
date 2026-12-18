// The artist must never walk through the tree: simulate ~25 minutes of the director's life and record how close to the trunk he gets.
import path from 'node:path';
import { chromium } from 'playwright';
const FILE = 'file://' + path.resolve(import.meta.dirname, '../dist/index.html') + '?demo&freeze&skipgate&capture';
let failed = 0; const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  — ' + x : ''}`); if (!ok) failed++; };
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const p = await (await b.newContext({ viewport: { width: 640, height: 400 } })).newPage();
await p.goto(FILE); await p.waitForFunction(() => window.__tree, null, { timeout: 30000 });
const r = await p.evaluate(() => {
  const T = window.__tree, a = T.director.artist.group.position;
  let min = 1e9, minAtGround = 1e9, samples = 0, walkRun = 0, longestWalk = 0, transitions = 0, prev = ''; const jobs = {};
  for (let i = 0; i < 25 * 60 * 30; i++) {                    // 25 min at 30 fps
    T.step(1 / 30);
    const rad = Math.hypot(a.x, a.z); samples++;
    min = Math.min(min, rad);
    const st = T.director.state; if (st !== prev) { transitions++; prev = st; }
    if (st === 'walk') { minAtGround = Math.min(minAtGround, rad); walkRun++; longestWalk = Math.max(longestWalk, walkRun); } else walkRun = 0;
    if (T.director.job) jobs[T.director.job.kind] = (jobs[T.director.job.kind] || 0) + 1;
  }
  return { min, minAtGround, samples, jobs, hung: T.screens.hangers.length, longestWalkS: longestWalk / 30, transitions };
});
console.log('   ', JSON.stringify(r));
check('while walking he stays out of the trunk and its root flare (>= 1.0 m from the axis)', r.minAtGround >= 1.0, r.minAtGround.toFixed(2) + ' m');
check('at his work spots he is never inside the trunk either (>= 0.9 m)', r.min >= 0.9, r.min.toFixed(2) + ' m');
check('he never gets stuck going round the tree (longest single walk < 40 s) and keeps working', r.longestWalkS < 40 && r.transitions > 100, `${r.longestWalkS.toFixed(1)} s, ${r.transitions} state changes`);
await b.close(); console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
