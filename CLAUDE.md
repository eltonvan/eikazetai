# eikázetai — project guide for Claude Code

Art project: a game-like 3D gallery website. A half-human/half-machine artist tends a tree whose fruit and leaves are
small screens. Images arrive via Telegram, are hung on the tree, then (in batches, on a home GPU PC) turned into
streams of consciousness by local models and "reflected" by an old image model. The stream is projected as light
on a gallery wall. The owner (Eitan) directs; you build everything. Be direct and practical; tell him honestly when
something is weak or doesn't work.

Read `docs/PIPELINE.md` (the full spec) before changing anything. Kickoff instructions are in `PROMPT.md`.

## Layout
- `web/`     Vite + TypeScript + Three.js frontend (exists, working). Single-file build via vite-plugin-singlefile.
- `server/`  Django (ASGI/uvicorn) API, SQLite, Telegram bot. Runs on the home server (Ubuntu, Docker). (to build)
- `worker/`  Python worker on the Windows PC (RTX 4060, 8 GB VRAM): Ollama + ComfyUI. (to build)
- `deploy/`  docker-compose, cloudflared tunnel config, .env.example. (to build)

## Rules
- Never commit secrets. Everything configurable via `.env`; keep `.env.example` current.
- 8 GB VRAM: models run strictly one at a time. Unload (Ollama `keep_alive: 0`, ComfyUI `/free`) between stages.
- Privacy: webcam frames are held in memory only and never written to disk by the worker. Owner decision 2026-12-19: a source in `worker/sources.yaml` with `publish_frame: true` also uploads its original still (max 768 px, credited) to be shown as "original" next to the reflected image; sources without the flag publish only invented text.
  Only use camera sources listed in `worker/sources.yaml` with their terms noted. No unsecured/private cameras.
  Stories about people are explicitly fiction; never attempt to identify anyone.
- Passwords: server-side only, hashed, rate-limited. The browser bundle must never contain a secret.
- The website must work with the worker/PC switched off (it replays stored content).
- Frontend: keep low-power/mobile mode working (`?low`). Verify visual changes with headless Playwright
  (`?freeze&skipgate&capture`, hooks on `window.__tree`) and look at screenshots; don't assume.
- Work in small phases, commit after each, run typecheck/tests/build before saying "done".
