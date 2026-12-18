"""The /admin page. Static HTML + a little JS; contains no secrets. All server-provided strings go through textContent."""
from django.http import HttpResponse

PAGE = r"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex,nofollow">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>eikázetai admin</title>
<style>
body{margin:0;background:#0b0a14;color:#cfd3e6;font:14px ui-monospace,Menlo,Consolas,monospace;padding:24px;max-width:860px}
h1{font-weight:400;letter-spacing:.3em;font-size:14px;text-transform:uppercase}
input,button{font:inherit;color:inherit;background:#15132a;border:1px solid #444a70;padding:8px 12px}
button{cursor:pointer}button:hover{border-color:#fff}.row{display:flex;gap:10px;align-items:center;margin:14px 0;flex-wrap:wrap}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #26294a;padding:4px 8px;text-align:left;font-size:12px}
.err{color:#ff8a8a}.ok{color:#8affb0}.dim{opacity:.6}#app{display:none}
</style></head><body>
<h1>eikázetai · admin</h1>
<form id="login" class="row"><input id="pw" type="password" autocomplete="current-password" placeholder="password" required maxlength="256">
<button>log in</button><span id="lmsg" class="err"></span></form>
<div id="app">
 <div id="counts" class="row"></div><div id="worker" class="dim"></div>
 <div class="row"><label>generate <input id="n" type="number" min="1" max="10" value="1" style="width:4em"> webcam jobs</label>
 <button id="gen">generate</button><span id="gmsg"></span></div>
 <table><thead><tr><th>id</th><th>source</th><th>state</th><th>tries</th><th>error</th><th></th></tr></thead><tbody id="rows"></tbody></table>
 <div class="row"><button id="out">log out</button></div>
</div>
<script>
let csrf = null;
const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = String(text); if (cls) e.className = cls; return e; };
async function api(path, method, body) {
  const r = await fetch('/api/admin/' + path, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let data = {}; try { data = await r.json(); } catch {}
  return { ok: r.ok, status: r.status, data, retry: r.headers.get('Retry-After') };
}
function show(on) { $('app').style.display = on ? 'block' : 'none'; $('login').style.display = on ? 'none' : 'flex'; }
async function refresh() {
  const r = await api('status', 'GET');
  if (!r.ok) { csrf = null; show(false); return; }
  csrf = r.data.csrf; show(true);
  const c = $('counts'); c.replaceChildren(...Object.entries(r.data.counts).map(([k, v]) => el('span', k + ' ' + v)));
  const w = r.data.worker; $('worker').textContent = w.lastSeen ? 'worker last seen ' + w.secondsAgo + 's ago' + (w.info ? ' (' + w.info + ')' : '') : 'worker has never connected';
  $('rows').replaceChildren(...r.data.items.map((i) => {
    const tr = el('tr'); [i.id, i.source, i.state, i.attempts, i.error || ''].forEach((v) => tr.append(el('td', v)));
    const td = el('td');
    if (i.state === 'failed' || i.state === 'processed' || i.state === 'new') { const b = el('button', 'requeue'); b.onclick = async () => { await api('requeue', 'POST', { id: i.id }); refresh(); }; td.append(b); }
    tr.append(td); return tr;
  }));
}
$('login').onsubmit = async (e) => {
  e.preventDefault(); $('lmsg').textContent = '';
  const r = await api('login', 'POST', { password: $('pw').value }); $('pw').value = '';
  if (r.ok) { csrf = r.data.csrf; refresh(); }
  else $('lmsg').textContent = r.status === 429 ? 'too many attempts, wait ' + (r.retry || '?') + 's' : r.status === 503 ? 'admin is not configured' : 'wrong password';
};
$('gen').onclick = async () => {
  const r = await api('generate', 'POST', { count: Number($('n').value) });
  const m = $('gmsg'); m.className = r.ok ? 'ok' : 'err'; m.textContent = r.ok ? ' queued ' + r.data.queued : ' ' + (r.data.error || 'failed'); refresh();
};
$('out').onclick = async () => { await api('logout', 'POST'); csrf = null; show(false); };
refresh(); setInterval(() => { if (csrf) refresh(); }, 10000);
</script></body></html>"""


def admin_page(request):
    r = HttpResponse(PAGE, content_type="text/html; charset=utf-8")
    r["Cache-Control"] = "no-store"
    r["X-Robots-Tag"] = "noindex, nofollow"
    return r
