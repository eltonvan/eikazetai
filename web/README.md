# The Tree (art project)

3D world: a white indoor gallery (very high ceiling, tall windows, daylight). In the middle a mostly organic tree
(a few grafted metal parts) with small screens hanging from its branches, and an artist who is mostly human with a
small machine part (right forearm/hand, lower leg, one eye). Media will arrive via Telegram; the artist hangs it up and sometimes touches
a screen, which changes the picture.

## Run
    npm install
    npm run dev        # http://localhost:5173
    npm run build      # dist/index.html, one self-contained file

URL flags: `?demo` (fabricated items, no server), `?api=http://host:port` (API on another origin), `?low` (force low-power mode), `?skipgate`, `?freeze` (no loop, for headless tests).
Controls: `F` toggles guided / first person. First person: WASD, Shift, mouse (click to capture), Q/E turn.
Touch: left half of the screen moves, right half looks.

## Code map (src/)
- `main.ts`       renderer, loop, UI wiring
- `world.ts`      gallery room (walls with window holes, skylights, floor, planter), sun + shadows, dust motes
- `textures.ts`   procedural bark, leaf, oak floor, plaster, soil textures
- `tree.ts`       procedural organic tree (recursive branches, instanced leaves, wind sway), 30 `Socket`s for screens
- `screens.ts`    `Hanger` (a screen on a spring pendulum, glitch + crossfade shader), `ScreenManager`
- `artist.ts`     procedural character + animation; machine leg extends as a stilt to reach high (replace with a rigged glTF later)
- `director.ts`   artist behaviour state machine: idle -> walk -> rise -> act -> sink
- `cameraRig.ts`  guided + first-person camera
- `source.ts`     `ItemSource` (where media comes from) and `Manipulator` (what touch does). Demo versions only.
- `art.ts`        procedural placeholder images + fake "hallucination"

## Data (Phase 3)
`httpSource.ts` loads items from the Django API (same origin by default; `npm run dev` proxies to :8787) and listens
on SSE. `director.ts` presents processed items on rotation; the stream goes to `WallText.push`.
E2E: `npm run build && node tests/e2e.mjs` (needs `server/.venv` and `worker/.venv`).

## Plug-in points (original notes, now implemented as above)
1. Telegram: implement `ItemSource` against `GET /api/items` + a WebSocket; `director.enqueue(item)` on new media.
2. The hallucinating model: implement `Manipulator.touch(item)` as `POST /api/touch`; the server runs the old
   model with the stream-of-consciousness prompt and returns a new image. `Hanger.setNext(texture)` crossfades to it.
