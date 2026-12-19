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
- **[D] Webcam item rule** (from the spec): webcam-origin items have no raw image, so `rawUrl` is absent and `source='webcam'`. **Changed 2026-12-19 (owner):** sources with `publish_frame: true` upload their original still (768 px, credited); such items get `rawUrl` + `credit`, and the reflected image is made from the still.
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
- **Phase 5 built; text stages verified on real hardware, image stage NOT.**
  - Real Ollama on Eitan's PC (`eitans-win-pc.tail6d1193.ts.net:11434`, minicpm-v + qwen2.5:7b): 4 jobs (3 owner photos,
    1 webcam-style) → **~27–32 s per item** end to end (describe ≈ 11 s, stream ≈ 17–25 s; first cold load of the vision
    model took 46 s). `/api/ps` was empty after every stage. Streams 950–1500 chars, invented names/backstories.
  - **Quality finding**: first prompts leaked the project's own vocabulary ("PapayaScreens", "Echo", "Gazer") into every
    story and the memory loop amplified it. Fixed by neutral system prompt, abstract-only obsessions (no proper nouns),
    "new names every time", only 4 recent thoughts shown. Remaining: some phrase lock-in ("hums of light") — a 7B model;
    tune prompts in `real.py` or try `qwen2.5-coder`-free larger text models. Judge the prose yourself; it's decent, not great.
  - ComfyUI client + workflow (`workflows/img2img.json`) + chunk/denoise planner are tested against a **fake ComfyUI**
    only (port 8188 on the PC was unreachable and SSH is down). **Unverified on the 4060**: checkpoint availability,
    pass time, VRAM at 640 px, and the workflow's node wiring on the installed ComfyUI version. First real run: `--check`.
  - Defaults chosen from the models actually installed: minicpm-v (5.5 GB) for vision; llama3.2-vision (7.8 GB) is too
    big for 8 GB with context; no Qwen2.5-VL installed.
  - Owner photos are uploaded to ComfyUI's input dir (disk) — fine for owner photos; webcam frames never go there
    (the webcam path starts from generated noise).
  - Worker tests: 14 (fake Ollama + fake ComfyUI incl. VRAM-order assertions); `--check` preflight added.

- **Phase 6 done**: `/admin` page + `/api/admin/{login,logout,status,generate,requeue}`. argon2id hash from env
  (`manage.py hashpassword`; plain password never stored), server-side sessions (random token, only its sha256 stored),
  cookie HttpOnly + SameSite=Strict + path `/api/admin/` (+Secure when not DEBUG), per-session CSRF token header + Origin
  check on every POST, `Cache-Control: no-store`, page renders server strings via `textContent` only. Rate limits are
  evaluated BEFORE hashing (5/min/IP; 10 fails/15 min/IP → 15 min lockout; 40 fails/h globally). 24 new server tests; a
  real-browser test (`web/tests/admin.mjs`) covers wrong password, login, generate, cookie flags, forged cross-site
  requests (blocked), and lockout where even the correct password is refused.
  - **[R] Client IP**: behind cloudflared the socket address is the tunnel, so per-IP limits would lump everyone together.
    `CLIENT_IP_HEADER=CF-Connecting-IP` fixes that, but is only safe if the app is reachable ONLY via the tunnel (Phase 8:
    bind to the Docker network, no published port).
  - **[R] Global lockout is a deliberate trade-off**: a botnet can pause admin login for up to an hour. Telegram stays the fallback.
  - Eitan must still run `hashpassword` and put the hash in `server/.env`; no admin password exists yet.

- **Phase 7 done (real-hardware text path verified; image path still not)**: `worker/sources.yaml` (every source must
  carry terms + terms_url, `allowed` must be a real boolean, a malformed file is an error) and `elton_worker/webcam.py`.
  - **Sources**: `digitraffic-fi` is ENABLED (verified 2026-12-18: CC BY 4.0, reuse incl. commercial with credit, no key,
    809 stations / 2268 camera presets, rate limit 6000 per 5 min per IP; ~240 KB 1280×720 frames). `sg-lta-traffic`
    (Singapore, Open Data Licence per its listing, API open without key today but a key waitlist was announced; licence
    text not read) is DISABLED, proposed. Hong Kong TD snapshots: not proposed (terms unverified). USGS volcano cams are
    public domain per the multimedia gallery but need hand-picked per-camera URLs (a `url_list` adapter exists; none configured).
  - **Selection**: random allowed source/camera; skips cameras whose image is >3 h old, undecodable, or night-dark (falls
    back to a dark one after 6 tries); ≥2 s between requests to a source; generic UA + `Digitraffic-User` header.
  - **Privacy boundary** is `RealPipeline.run`: the frame is one local variable, goes only to the vision model, then `del`.
    The camera label is appended to the description AFTER the story stage (audit trail, stored server-side only, not public).
    **Test** (`worker/tests/test_webcam.py::test_frame_is_never_written_to_disk_or_given_to_the_image_model`): runs a job
    in a subprocess with isolated TMPDIR/HOME/cwd, records every write-mode `open`/`os.open`, scans the sandbox for the
    frame bytes and a marker planted in its JPEG comment, and checks everything uploaded to ComfyUI is noise, not the
    frame. I broke the code on purpose twice (write the frame to a temp file; feed it to ComfyUI) and both were caught.
    Caveat: the frame does travel over HTTP to the Ollama server (your PC over Tailscale) and Ollama holds it in memory.
  - **Real run** (live Digitraffic frame → minicpm-v + qwen2.5:7b on the PC, placeholder image): 33 s, VRAM empty after;
    description correctly saw snow/road/white car; story fiction built on it.
  - Output now carries credit data only in `sources.yaml`; **[?] the public site shows no attribution yet**. CC BY wants the
    source credited; since we publish invented text + generated images (not the frames), the obligation is arguable, but a
    one-line footer ("Camera data: Fintraffic / Digitraffic, CC BY 4.0 · stories are invented fiction") would settle it and
    also be the fiction disclaimer. Awaiting Eitan's OK to add it to the page.
  - Webcam job without any allowed source now FAILS (3 attempts) instead of inventing a scene silently.

- **Phase 8 built and tested on a local Docker (OrbStack, aarch64); NOT deployed to Eitan's server** (I don't have it, and
  no Cloudflare tunnel exists yet). `deploy/`: multi-stage Dockerfile (node builds the web bundle → python:3.12-slim,
  non-root, one uvicorn worker, `--timeout-graceful-shutdown 5`), `docker-compose.yml` (server, bot, backup, cloudflared
  pinned to 2026.12.2 — the tag I first wrote from memory was a year old; checked on Docker Hub), `.env.example`, `README.md`.
  - Tested locally with a placeholder `.env`: image builds; server healthy; frontend + `/api/items` served; security headers;
    unknown Host → 400; worker API 204 direct / **404 with Cloudflare headers** (new `tunnel_guard` middleware, 4 header
    variants tested); fake worker drained jobs through the container; admin login worked with an argon2 hash containing `$`
    via `env_file`; read-only rootfs, uid 10001, no capabilities, only 127.0.0.1:8787 published; bot container starts and
    reaches Telegram (dummy token → InvalidToken as expected); cloudflared image runs.
  - **Backups**: `manage.py backup` (SQLite online-backup of the live connection + media, 0600, prunes to KEEP, no secrets) and
    `restore` (refuses to overwrite without `--force`, rejects path-traversal entries). **Disaster test passed**: volume
    destroyed → restored → 6 items, 6 images, 4 streams. Archives sit on the same disk: offsite copy is on Eitan.
  - Not tested: the real cloudflared tunnel, Tailscale bind, Ubuntu host, Windows worker → server over Tailscale, ComfyUI.
  - Local test env was torn down; Docker images/volumes I created were removed; I started OrbStack (it was stopped).
- **Phases 0–8 are all built.** Remaining for Eitan: run the first real ComfyUI item on the 4060, approve camera sources,
  create the Cloudflare tunnel + deploy, set the admin password hash, Telegram `runbot` against the real bot.

- **Deployment targets set (Eitan)**: public site `https://elton.duoplay.ing` (Cloudflare tunnel), home server
  `mac-server.tail6d1193.ts.net` (Tailscale IP 100.126.41.46), worker → `http://mac-server.tail6d1193.ts.net:8787`.
- **Footer disclaimer removed at Eitan's request** ("it's art, people should understand it"); replaced by a **cookie/storage
  notice** (first visit only, dismissible, remembered in localStorage). Its text is deliberately literal: the public site sets
  NO cookies and has no tracking/ads; it only caches the gallery in local storage. (The only cookie anywhere is the owner's
  admin session cookie after logging in at /admin.) The earlier open item about a fiction disclaimer is closed by decision.

---
# Phase 9 — Sound (requested by Eitan, 2026-12-18)
Ask: a soft whisper of each stream's text in different voices (masculine, feminine, childish) and different languages; under it a
small hum of street / subway with a little reverb; a mute button.

## Design (decisions **[D]**, risks **[R]**)
- **[D] Voices are rendered offline on the PC, not in the browser.** Browser `speechSynthesis` can't whisper, can't be routed through
  reverb/effects, sounds different on every device, and has patchy Hebrew/Arabic. Pre-rendering gives everybody the same sound,
  and the site keeps replaying with the PC switched off (audio is stored next to the stream like the image).
- **[D] TTS = Piper (ONNX, runs on CPU)** so it never competes with Ollama/ComfyUI for the 8 GB of VRAM. 193 voices / 64 languages
  incl. Hebrew (`he_IL saspeech`), Arabic, Russian, Spanish, French… (verified from the live voice catalogue).
- **[D] The whisper is made by signal processing, not by a "whisper voice"**: speech → STFT → smoothed spectral envelope → re-excited with
  noise (what a whisper physically is: no vocal-fold pitch, shaped noise). Because pitch disappears, "masculine / feminine / child"
  come from the voice model + a **formant scale** (child ≈ ×1.25, adult male ≈ ×0.92) applied to the envelope. Stored as small mono OGG Vorbis.
- **[D] One persona per item** (voice + language); the story is *written in that persona's language* (`STREAM_LANGUAGES`),
  so Hebrew voice reads a Hebrew story. Variety comes from rotation across items; in the browser a faint delayed "ghost" copy adds a murmur.
- **[D] Ambience is procedural WebAudio** (brown/pink noise rumble, distant traffic hiss, an occasional subway pass-by, synthetic
  convolution reverb): no audio files, ~0 bytes of bundle, loops without clicks, and low-power mode gets a lighter graph.
- **[D] Mute button** top-right, remembered in localStorage. Audio starts on the first user gesture
  (browsers forbid autoplay), which on a normal visit is the "enter" click.
- **[D] Wall typing is paced to the audio length** so text and whisper end together (RTL scripts are drawn right-to-left).
- **[R] I cannot hear.** I can verify structure and numbers (levels, spectra, loop seams, mute = silence, intelligibility via a
  speech-recognition round-trip on the whispers), not taste. Every level/filter is a named constant in `web/src/audio.ts` and
  `worker/elton_worker/voice.py`; Eitan must listen and tell me what to change.
- **[R] Licences differ per voice** (some Piper voices are research/non-commercial). Each persona in `worker/voices.yaml` records
  its licence; I only enable ones I could read. The `piper-tts` package itself is GPL-3 from v1.3 (the worker is not distributed
  as a product; noted anyway).
- **[R] Hebrew quality**: Piper's Hebrew voice phonemizes undiacritised text; I'll measure intelligibility by round-trip, not assume.
- **[R] Size/bandwidth**: ~1000 chars ≈ 60–90 s of audio ≈ 150–350 KB OGG per item, fetched only when presented and unmuted.

## Steps
1. Server: `audio_file`, `lang` on items; worker `complete` accepts optional OGG (magic-checked, size-capped); `/media/*.ogg`; public `audioUrl`, `lang`; tests.
2. Worker: `voices.yaml` personas, Piper engine (lazy, voice download cached), whisper DSP, OGG encode, pipeline stage (non-fatal), persona-driven story language, fake engine for `--fake`; tests.
3. Verify on real Piper voices here: generate whispers for en/he/es/…, check intelligibility with an ASR round-trip.
4. Web: `audio.ts` (ambience, reverb, voice chain, mute), button, gesture unlock, wall pacing + RTL; Playwright checks via an analyser meter.
5. Docs, commit, push.

## Status (2026-12-18): built, verified by numbers, NOT yet heard by a human
- Server: audio fields, `/media/*.ogg`, `audioUrl`/`lang` in the API (63 tests).
- Worker: `voice.py` + `voices.yaml`; the stage is non-fatal; story language follows the persona (33 tests).
  Real Piper (es/fr/en) -> whisper -> OGG, transcribed back by faster-whisper `small`: words came back correctly
  (one letter off); residual pitch autocorrelation 0.04. Voices enabled: northern-man (CC-BY-SA), spanish-man (CC0),
  french-woman + french-child (CC-BY), german-man (CC0). English female and Hebrew are NOT enabled (no clean licence found / NC).
  The Piper voice models are not in the repo: download into `worker/data/voices/` (see worker/README.md).
- Web: `audio.ts` (bed + train + reverb + voice + ghost), mute button, gesture unlock, wall paced to audio, RTL,
  `?low` lighter graph. `tests/sound.mjs`: bed RMS ~0.023 (quiet), voice ~0.115, train ~2x bed, muted = exact silence, mute persists.
- Open: tune by ear (constants named atop `audio.ts` / `voice.py`); child voice is a pitched-up adult (no native child model);
  Hebrew story/voice untested.

## UI round (2026-12-18, Eitan's requests)
- Top bar "Elton's world" (half-transparent, scan-line lettering made with a CSS mask to echo the reference image; no font file,
  so nothing is downloaded), volume slider (squared curve, remembered) next to mute, About panel.
- Click a screen (a drag is not a click) -> detail panel: picture (original / reflected tabs), stream, listen button. Videos do not
  exist in the pipeline yet, so the panel shows pictures only.
- Webcams: added Caltrans CCTV (California, ~3000 cameras, no key) next to Digitraffic (Finland, ~2200). Worker stage only; the site shows
  webcam-derived items once the worker has processed them. Tests: web `tests/ui.mjs`, worker caltrans tests.
