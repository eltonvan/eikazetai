# Pipeline spec

## 1. Concept
Content flows: **source → tree (raw) → queue → batch processing on PC → presented (replayed on rotation)**.
The PC is a workshop that is only sometimes on; the website never depends on it.

## 2. Item states
`new` (raw image visible on tree immediately) → `queued` → `processing` → `processed` (has stream text +
manipulated image) → presented by the director in rotation (`last_presented_at`, `present_count`).
Failed jobs go back to `queued` after a timeout (lease expiry), max 3 attempts, then `failed`.

## 3. Sources
1. **Telegram** (owner images). Bot accepts messages only from `TELEGRAM_OWNER_ID`. Photo → download largest size →
   store → item `new` → auto-`queued`. Commands: `/status`, `/generate N` (queue N webcam jobs), `/requeue <id>`.
2. **Public webcams** (worker-side). `worker/sources.yaml` lists cameras: name, country, url/api, terms note,
   `allowed: true`. A webcam job grabs ONE frame, holds it in memory (the worker never writes it to disk) and runs
   captioning. Owner decision 2026-12-19: for sources with `publish_frame: true` the still (max 768 px) is uploaded with
   the source's attribution and shown as the "original" next to the "reflected" image, and the image model starts
   from that still (img2img), like a Telegram photo. Sources without the flag keep the old behaviour: no original,
   image generated from noise + the text.
   Never use unsecured/private cams (Insecam/Shodan-style). Respect each source's terms; YouTube frame-grabbing is off.

## 3b. Generation gate
Owner photos are auto-queued. Generating NEW content from webcams, or re-processing, requires the owner:
Telegram `/generate` (owner-ID gated) or the web admin page `/admin` (password). Visitors cannot trigger anything.

## 4. Worker stages (Windows PC, sequential, VRAM-safe)
1. **Describe**: vision model via Ollama (e.g. Qwen2.5-VL 7B or Gemma 3 4B — check `ollama list`; make model names
   env-configurable). Output: plain description, who/what/where, mood. Hallucination tolerated.
2. **Stream of consciousness**: text model via Ollama (7–8B q4 default; 12–14B optional, slower). Input: description +
   `mind.md` (rolling memory: last ~30 thoughts, 3–5 recurring obsessions, current "mood"). High temperature.
   Must include: what is seen, invented inner thoughts of the people, invented identities/backstories, drift and
   free association, fragments, recurring images. 600–1500 characters. Append a 1-line summary back into `mind.md`
   and prune it. English default; language configurable.
3. **Manipulate**: ComfyUI (SD 1.5-class, img2img) via its HTTP API with a workflow JSON in `worker/workflows/`.
   The long stream is the prompt "overwhelm": split into chunks (~60 words), run N passes (3–6), each pass uses the next
   chunk as prompt with increasing denoise (0.35→0.6), low steps, high CFG — drifting, melting, "reflected" look.
   Output 768 px max side, JPEG q85.
4. Upload result to server. Free VRAM between stages.
`--fake` mode: no models; deterministic placeholder caption/stream/image so server+web can be tested end to end.

## 5. Server (home server, Docker, behind a Cloudflare tunnel)
Django 5/6 (ASGI via uvicorn), SQLite, python-telegram-bot (or aiogram) for Telegram. Files on disk under `DATA_DIR`.
Public API (read-only, cacheable):
- `GET /api/items` → `[{id,state,aspect,rawUrl?,processedUrl?,stream?,createdAt,presentCount}]` (only `new+` items).
- `GET /api/events` → SSE: `item.new`, `item.processed`.
- `GET /media/...` static files.
Worker API (header `Authorization: Bearer WORKER_TOKEN`): `POST /api/worker/claim` (lease 15 min, returns job + raw
image URL or webcam-job marker), `POST /api/worker/heartbeat`, `POST /api/worker/complete` (multipart: stream text,
processed image, description), `POST /api/worker/fail`.
Admin: `POST /api/admin/login` (password → httpOnly, SameSite=Strict session cookie; bcrypt/argon2 hash in env;
rate limit 5/min/IP + lockout), `POST /api/admin/generate {count}`, `GET /api/admin/status` (queue, last worker
heartbeat), simple `/admin` page. CSRF-safe. Security headers. CORS limited to the site origin.
Also serves the built `web/dist` statically.

## 6. Frontend integration (web/)
- Implement `HttpSource implements ItemSource` (fetch `/api/items`, subscribe SSE). Keep `DemoSource` behind `?demo`.
- New `new`-state item: artist grows it on the tree (existing flow). Items arriving as `processed` already: grown
  with the processed image directly.
- **Presentation loop** (`director.ts`): when idle, pick a `processed` item (least recently presented, avoid repeats),
  artist walks to it and touches it: crossfade raw→processed (existing `uMix` crossfade; webcam-origin items just
  show processed), and push the item's stream into `WallText.push()` in chunks. Webcam-origin items without a raw image
  grow directly as their processed image.
- Offline-safe: if the server is down, keep running with what's loaded.
- Shared rotation clock (optional, later): seed the choice by `floor(now/period)` so visitors see roughly the same.
- Add the new GLB head (see `docs/ARTIST_HEAD.md`) when the owner provides the second Mint model.

## 7. Phases & acceptance
0. Repo hygiene: git init, `.gitignore`, move nothing destructively; verify `web/` builds.
1. `server/` skeleton + DB + media storage + public API + tests; seed script. *Accept:* curl shows items.
2. Worker API + `worker/` in `--fake` mode. *Accept:* fake job runs end to end, item becomes `processed`.
3. `web/` HttpSource + presentation loop + wall text. *Accept:* headless Playwright run shows a processed item
   crossfading and the wall stream updating; works with server stopped (replays cached).
4. Telegram bot (owner-only) + `/generate`, `/status`. *Accept:* sending a photo creates a `new` item that appears on the tree.
5. Real worker: Ollama describe + stream + `mind.md`; then ComfyUI chunked img2img. *Accept:* one real item on the 4060, timings logged.
6. Admin page + password gate + rate limiting. *Accept:* wrong password locked out; unauthenticated generate rejected.
7. Webcam sources (`sources.yaml`, frame→text, discard). *Accept:* no frame ever written to disk (test it).
8. Deploy: docker-compose on the Ubuntu home server + cloudflared tunnel + README. Backups of `DATA_DIR`.

## 8. Open items
- Second Mint 3D head (built from the owner's reference image) to replace `web/src/artistHead.glb`.
- Polish: papaya-like fruit skin, metal-face edge, silver hair, chimney elbow.
