"""Authenticated front door for ComfyUI (which has no login). Listens on the Tailscale address only.
One bearer token per client in tokens.json ({"name": "token"}); an allowlist of endpoints; ComfyUI itself stays on 127.0.0.1."""
import asyncio, hmac, json, logging, os, sys, time
import aiohttp
from aiohttp import web

UPSTREAM = os.environ.get("UPSTREAM", "http://127.0.0.1:8188")
BIND = os.environ.get("BIND", "100.86.131.95")
PORT = int(os.environ.get("PORT", "8189"))
TOKENS_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "tokens.json")
MAX_BODY = 40 * 1024 * 1024
# (method, path prefix or exact). /free, /interrupt, queue/history deletion, userdata, settings, manager: NOT allowed.
ALLOW = [("GET", "/system_stats"), ("GET", "/object_info"), ("GET", "/queue"), ("GET", "/history"), ("GET", "/view"),
         ("GET", "/ws"), ("GET", "/prompt"), ("POST", "/prompt"), ("POST", "/upload/image"), ("POST", "/upload/mask"),
         ("GET", "/embeddings"), ("GET", "/models")]
log = logging.getLogger("comfy-proxy")
fails: dict[str, list[float]] = {}


def load_tokens() -> dict[str, str]:
    with open(TOKENS_FILE) as f:
        return json.load(f)


def who(request) -> str | None:
    h = request.headers.get("Authorization", "")
    given = h[7:] if h.startswith("Bearer ") else (request.headers.get("X-API-Key") or request.query.get("token", ""))
    found = None
    for name, tok in load_tokens().items():          # compare against every token: constant time per token
        if hmac.compare_digest(given.encode(), tok.encode()):
            found = name
    return found


def allowed(method: str, path: str) -> bool:
    return any(method == m and (path == p or path.startswith(p + "/")) for m, p in ALLOW)


@web.middleware
async def guard(request, handler):
    ip = request.remote or "?"
    now = time.time()
    recent = [t for t in fails.get(ip, []) if now - t < 300]
    if len(recent) >= 10:
        return web.Response(status=429, text="too many failed attempts")
    name = who(request)
    if name is None:
        fails[ip] = recent + [now]
        log.warning("denied %s %s from %s", request.method, request.path, ip)
        await asyncio.sleep(1)
        return web.Response(status=401, text="unauthorized")
    if not allowed(request.method, request.path):
        log.warning("%s: forbidden %s %s", name, request.method, request.path)
        return web.Response(status=403, text="endpoint not available through the proxy")
    request["client"] = name
    return await handler(request)


async def ws_proxy(request):
    ws_c = web.WebSocketResponse(max_msg_size=0)
    await ws_c.prepare(request)
    async with aiohttp.ClientSession() as s:
        async with s.ws_connect(UPSTREAM.replace("http", "ws", 1) + "/ws", params=request.query_string and dict(
                (k, v) for k, v in request.query.items() if k != "token"), max_msg_size=0) as ws_u:
            async def up():
                async for m in ws_c:
                    if m.type == aiohttp.WSMsgType.TEXT: await ws_u.send_str(m.data)
                    elif m.type == aiohttp.WSMsgType.BINARY: await ws_u.send_bytes(m.data)
                    else: break
            async def down():
                async for m in ws_u:
                    if m.type == aiohttp.WSMsgType.TEXT: await ws_c.send_str(m.data)
                    elif m.type == aiohttp.WSMsgType.BINARY: await ws_c.send_bytes(m.data)
                    else: break
            done, pending = await asyncio.wait([asyncio.create_task(up()), asyncio.create_task(down())], return_when=asyncio.FIRST_COMPLETED)
            for t in pending: t.cancel()
    return ws_c


async def proxy(request):
    if request.path == "/ws":
        return await ws_proxy(request)
    q = {k: v for k, v in request.query.items() if k != "token"}
    body = await request.read()
    hdrs = {k: v for k, v in request.headers.items() if k.lower() in ("content-type", "accept")}
    async with aiohttp.ClientSession() as s:
        async with s.request(request.method, UPSTREAM + request.path, params=q, data=body or None, headers=hdrs) as r:
            data = await r.read()
            out = web.Response(status=r.status, body=data)
            if "Content-Type" in r.headers: out.headers["Content-Type"] = r.headers["Content-Type"]
            log.info("%s %s %s -> %s", request["client"], request.method, request.path, r.status)
            return out


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if not load_tokens():
        sys.exit("tokens.json is empty")
    app = web.Application(middlewares=[guard], client_max_size=MAX_BODY)
    app.router.add_route("*", "/{tail:.*}", proxy)
    web.run_app(app, host=BIND, port=PORT, print=None)


main()
