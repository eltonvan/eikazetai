# Plan

Derived from `docs/PIPELINE.md` §7. Updated as we go; decisions are marked **[D]**, risks **[R]**, open questions **[?]**.

## Findings before starting
- `docs/GRAPHICS_CONTRACT.md` was listed in the kickoff but **does not exist** in the repo. Proceeding without it; if it
  holds frontend constraints, send it before Phase 3. **[?]**
- Not a git repo at start; `web/` builds cleanly (`npm ci && npm run build` → single 1.8 MB `dist/index.html`).
- `media/` (4.3 MB of reference images/GLBs) is committed as-is; nothing moved.
- Node 26 / npm 11 locally. The home server runs Docker, so Node version is pinned by the Dockerfile, not the host.

## Phases
| # | Scope | Acceptance |
|---|-------|-----------|
| 0 | git init, `.gitignore`, verify `web/` builds | build passes, first commit |
| 1 | `server/`: Fastify + TS, SQLite (better-sqlite3), media storage under `DATA_DIR`, public API (`/api/items`, SSE `/api/events`, `/media`), seed script, tests | `curl /api/items` returns seeded items; tests pass |
| 2 | Worker API (claim/heartbeat/complete/fail, leases, max 3 attempts) + `worker/` Python `--fake` | fake job runs end to end → item `processed` |
| 3 | `web/` `HttpSource`, presentation loop in `director.ts`, wall text | Playwright: crossfade + wall text; works with server stopped |
| 4 | Telegram bot (grammY, owner-only), `/status`, `/generate`, `/requeue` | photo → `new` item on tree |
| 5 | Real worker: Ollama describe + stream + `mind.md`; ComfyUI chunked img2img | one real item on the 4060, timings logged |
| 6 | Admin page, password login, rate limit + lockout, CSRF | wrong password locked out; unauth generate rejected |
| 7 | Webcam sources, frame→text, discard | test proving no frame touches disk |
| 8 | docker-compose, cloudflared, README, backups | deploy on Ubuntu box |

Each phase: typecheck + tests + build, then a commit.

## Decisions
- **[D] Server stack (changed at owner's request: Django, not Node)**: Django 6 on ASGI (uvicorn), SQLite (WAL) via the
  Django ORM + migrations, Pillow for images, WhiteNoise for the built frontend, argon2 via Django hashers,
  pytest-django. Plain Django views (no DRF — the API is tiny). Telegram: python-telegram-bot, run inside the ASGI
  process (see event-bus note). Dev venv with `uv`; Docker image pins Python 3.12+.
- **[D] Webcam item rule** (from the spec): webcam-origin items have no raw image, so `rawUrl` is absent and `source='webcam'`.
- **[D] Item ids** are integers (the frontend `Item.id` is a number).
- **[D] Public API contract** adds `source` (`telegram|webcam|seed`) to the spec's fields; harmless extra.
- **[D] Media filenames** are random (`crypto.randomUUID`), never user-supplied; `/media` served by a path-safe static handler.
- **[D] Item state machine** is enforced in one module (`server/src/items.ts`) so bot, worker API and admin cannot
  bypass it. Lease expiry is evaluated lazily on claim (no timer needed) plus a periodic sweep.
- **[D] Auth**: worker bearer token compared in constant time; admin uses argon2id (Django's `Argon2PasswordHasher`) hashes. Decided in Phase 6.

## Risks / things to watch
- **[R] VRAM (8 GB)**: Qwen2.5-VL 7B (~6 GB q4) and SD1.5 (~4 GB with fp16) must never co-reside. Worker runs stages
  strictly sequentially, sends `keep_alive: 0` to Ollama, calls ComfyUI `/free` (unload_models + free_memory) between stages.
  Verified only on real hardware in Phase 5 — cannot be tested on this Mac.
- **[R] Webcam frames / privacy**: frames live only in a Python `bytes` object; no temp files, no ComfyUI input upload
  of the frame (the image model only ever sees text-derived/neutral base). Phase 7 includes a test that watches the
  filesystem. Terms of each cam must be recorded in `sources.yaml`; I will not pick cameras without noting terms,
  and some "public" webcams forbid automated use — Eitan should approve the list.
- **[R] Public write surface**: server exposes worker + admin endpoints through the Cloudflare tunnel. Mitigation:
  worker token is long random; consider a Cloudflare Access rule / path restriction so `/api/worker/*` is reachable only
  by the PC's service token (Phase 8). Telegram uses long polling → no inbound webhook needed.
- **[R] Uploads**: image uploads are size-capped, content-sniffed (magic bytes), re-encoded with Pillow to strip EXIF
  (owner photos can contain GPS). **[D]**
- **[R] Single-file frontend** is already 1.8 MB (mostly the GLB). Item images are fetched separately, not inlined.
- **[?] Language of streams**: English default per spec; Hebrew may be wanted. Configurable later, no work now.
- **[?] Cloud-visible stream text about real people** in owner photos: spec says explicitly fiction; the UI should
  probably carry a short disclaimer. Raise with Eitan in Phase 3.

## Out of scope for now
Second Mint head, bark/fruit polish (PIPELINE §8), shared rotation clock.

## Status
- **Phase 0 done.** **Phase 1 done (Django)**: `/api/items`, `/api/events` (SSE, async view), `/media/<uuid>.jpg`,
  `/api/health`; `manage.py seed N`; 9 pytest tests; verified with curl against uvicorn.
  - Images re-encoded to JPEG on ingest (strips EXIF/GPS, rejects non-images), stored downscaled to 768 px max side. **[D]**
  - Failed owner items stay visible as raw; failed/queued webcam items stay hidden.
  - A first Node/Fastify version was built and then discarded when Django was requested (git history keeps it).
- **Phase 2 done**: worker API (`claim`/`heartbeat`/`complete`/`fail`) with bearer token (constant-time compare, 503 if
  unset, 401 otherwise, POST-only, no CSRF/CORS surface) and per-claim lease tokens so a stale worker can't overwrite a
  re-leased job. `worker/` has the client, loop (`--fake`, `--once`), heartbeat thread, `FakePipeline`. Server+worker E2E
  test spawns real uvicorn and drains 2 raw + 2 webcam jobs → all `processed`. Server: 17 tests; worker: 2.
  Added `manage.py generate N` (queue webcam jobs; same service the bot/admin will call) and `seed --queue`.
  - Webcam items fire `item.new` (first time visible) when completed; raw items fire `item.processed`. **[D]**
  - Attempts are counted at claim time, so a crash-looping job fails after 3 claims. **[D]**
- **Phase 3 done**: `web/src/httpSource.ts` (`HttpSource`: `/api/items`, SSE `item.new`/`item.processed`, reconcile after
  reconnect, localStorage metadata cache), presentation loop in `director.ts` (picks the processed item presented least
  recently, never the same one twice running, waits until the wall has finished typing the previous stream), `WallText.push`
  now starts real text immediately (drops filler) and exposes `busy`. `?demo` keeps the old fabricated items. Vite dev proxy
  for `/api` and `/media`. Verified by `web/tests/e2e.mjs` (Playwright + real Django + real fake-worker): crossfade
  mid-way (uMix 0.5), rotation cycles all 4 processed items before repeating, live SSE item (webcam-origin → grown
  directly as processed, no raw), server killed mid-session keeps running, cold start with dead API uses cache, cross-origin
  CORS works, demo fallback with no server and no cache, no page errors; `?low` still boots.
  - **[D] Raw ↔ processed toggle**: each presentation crossfades to the *other* image, so a second presentation of the
    same item melts back to the raw photo. Say so if it should always end on processed.
  - **[D] Presentation rotation is per-visitor, in-memory**: server `present_count` is never written by the public site
    (visitors can't write). A shared clock is the "later" item in the spec.
  - **[D] Fallback to demo pictures** only when the API was never reachable and nothing is cached.
  - Limits: offline *cold start* needs the HTML from somewhere other than the dead server (CDN/static host), and images
    are not cached (stand-in pictures are shown, stories still replay). A service worker/Cache API would fix that; not built.
  - **[R] uvicorn does not exit on SIGTERM while SSE clients are connected** (found when the test could not stop it).
    Phase 8: run with `--timeout-graceful-shutdown 5`.
  - Open: the spec says stories about people are fiction; the page shows no disclaimer yet. Suggest a one-line footer. **[?]**
- **Phase 4 done**: owner-only Telegram bot (`manage.py runbot`, python-telegram-bot, long polling: no webhook, nothing
  exposed). Photo (largest size, or image document) → EXIF-stripped item → auto-queued; `/status`, `/generate N`
  (max 10), `/requeue ID`. Every handler sits behind `filters.User(owner) & ChatType.PRIVATE`: strangers and group
  chats get no reply at all (tested). Token never logged (httpx INFO logging, which prints URLs, is silenced).
  Tested against a fake Telegram Bot API with the real PTB stack (photo→item→public list, commands, stranger ignored);
  **not tested against real Telegram** (no token here): needs Eitan's BotFather token + his numeric id.
  - **SSE rewritten**: the in-process bus is gone; every SSE connection watches the DB once a second, so items added by the
    bot, `manage.py`, or the worker API all reach browsers (≤ ~1 s latency). Verified in a real browser (item inserted by
    a separate process appears on the tree). Cost: one small query/s per open visitor; fine for SQLite at this scale.
  - `/generate` queues webcam jobs; they sit queued until a worker can do webcam (fake now, real in Phase 7).
  - Server 25 tests, worker 2, web e2e all green.
