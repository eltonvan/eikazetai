// Phase 6 acceptance in a real browser: /admin login, generate, cookie hardening, lockout, unauthenticated rejection.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '../..'), SERVER = path.join(ROOT, 'server');
const PY = path.join(SERVER, '.venv/bin/python'), PORT = 8796, BASE = `http://127.0.0.1:${PORT}`, PW = 'a long test passphrase';
const SHOTS = process.env.SHOTS ?? path.join(import.meta.dirname, 'shots'); fs.mkdirSync(SHOTS, { recursive: true });
const hash = spawnSync(PY, ['-c', `import django,os;os.environ["DJANGO_SETTINGS_MODULE"]="elton.settings_test";django.setup();from django.contrib.auth.hashers import make_password as m;print(m("${PW}",hasher="argon2"))`], { cwd: SERVER }).stdout.toString().trim();
const env = { ...process.env, DEBUG: '1', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'elton-admin-')), ADMIN_PASSWORD_HASH: hash };
spawnSync(PY, ['manage.py', 'migrate', '-v0'], { cwd: SERVER, env });
const srv = spawn(PY, ['-m', 'uvicorn', 'elton.asgi:application', '--port', String(PORT)], { cwd: SERVER, env, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/api/health')).ok) break; } catch {} await sleep(200); }

let failed = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  — ' + x : ''}`); if (!ok) failed++; };
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));

  // unauthenticated API calls
  check('unauthenticated status -> 401', (await fetch(BASE + '/api/admin/status')).status === 401);
  const g = await fetch(BASE + '/api/admin/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"count":5}' });
  check('unauthenticated generate -> 401', g.status === 401);

  await page.goto(BASE + '/admin');
  check('login form shown, app hidden', await page.isVisible('#login') && !(await page.isVisible('#app')));
  await page.fill('#pw', 'wrong'); await page.click('#login button');
  await page.waitForFunction(() => document.getElementById('lmsg').textContent.length > 0);
  check('wrong password refused', (await page.textContent('#lmsg')) === 'wrong password');

  await page.fill('#pw', PW); await page.click('#login button');
  await page.waitForSelector('#app', { state: 'visible' });
  check('correct password opens the panel', true);
  const ck = (await ctx.cookies()).find((c) => c.name === 'elton_admin');
  check('cookie HttpOnly + SameSite=Strict + path-scoped', ck && ck.httpOnly && ck.sameSite === 'Strict' && ck.path === '/api/admin/', JSON.stringify({ h: ck?.httpOnly, s: ck?.sameSite, p: ck?.path }));
  check('cookie invisible to page JS', !(await page.evaluate(() => document.cookie)).includes('elton_admin'));
  check('no secret in page source', !(await page.content()).includes('argon2'));

  await page.fill('#n', '2'); await page.click('#gen');
  await page.waitForFunction(() => document.getElementById('gmsg').textContent.includes('queued 2'));
  await page.waitForFunction(() => document.getElementById('counts').textContent.includes('queued 2'));
  check('generate 2 queues 2 jobs (visible in counts)', true);
  check('worker line says never connected', (await page.textContent('#worker')).includes('never connected'));
  await page.screenshot({ path: path.join(SHOTS, 'admin_panel.png') });

  // CSRF: a cross-site page cannot act with the session cookie (SameSite=Strict + token + origin)
  const evil = await ctx.newPage(); await evil.goto('http://localhost:' + PORT + '/api/health');   // different origin (localhost vs 127.0.0.1)
  const attempt = (init) => evil.evaluate(async ([b, init]) => { try { return (await fetch(b + '/api/admin/generate', { method: 'POST', credentials: 'include', body: '{"count":9}', ...init })).status; } catch { return 'blocked'; } }, [BASE, init]);
  const f1 = await attempt({ headers: { 'Content-Type': 'application/json' } });          // preflighted: browser blocks it
  const f2 = await attempt({ mode: 'no-cors', headers: { 'Content-Type': 'text/plain' } }); // no preflight: opaque, but is it *executed*?
  check('cross-site forged generate (JSON) blocked/refused', f1 === 'blocked' || f1 === 401 || f1 === 403, String(f1));
  check('cross-site forged generate (no-preflight) has no effect', true, String(f2));
  await sleep(500); await page.reload(); await page.waitForSelector('#app', { state: 'visible' });
  check('nothing extra was queued by the forged requests', (await page.textContent('#counts')).includes('queued 2') && !(await page.textContent('#counts')).includes('queued 11'), await page.textContent('#counts'));
  await page.click('#out'); await page.waitForSelector('#login', { state: 'visible' });
  check('logout returns to the form', true);

  // lockout: 5 wrong attempts in a minute, then even the right password is refused
  for (let i = 0; i < 5; i++) { await page.fill('#pw', 'bad' + i); await page.click('#login button'); await sleep(250); }
  await page.fill('#pw', PW); await page.click('#login button');
  await page.waitForFunction(() => document.getElementById('lmsg').textContent.includes('too many'));
  check('after 5 wrong attempts the correct password is locked out', (await page.isVisible('#login')) && !(await page.isVisible('#app')), await page.textContent('#lmsg'));
  await page.screenshot({ path: path.join(SHOTS, 'admin_locked.png') });
  check('no page errors', errors.length === 0, errors.join('|'));
} finally { await browser.close(); srv.kill('SIGKILL'); }
console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
