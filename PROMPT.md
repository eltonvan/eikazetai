# Kickoff prompt for Claude Code (paste this into Claude Code in VS Code, opened on this folder)

You are building "eikázetai", an art-project website and its backend. Read `CLAUDE.md` and `docs/PIPELINE.md` fully first.
Then explore `web/` (a working Vite + TypeScript + Three.js 3D gallery: a tree with screen-fruits, a half-human/half-machine
artist, a wall that projects stream-of-consciousness text, an incinerator where fallen fruit is burned). Do not rewrite
the 3D world; extend it through its existing plug-in points (`ItemSource`, `Manipulator`, `Director`, `WallText.push`).

The goal: Eitan sends images via Telegram → they appear on the tree → a local pipeline on his Windows PC (RTX 4060, 8 GB,
Ollama + ComfyUI) turns each into a stream of consciousness (including invented thoughts and identities of the people in
it) and an image "hallucinated" by an old SD 1.5-class model driven by that stream in chunks → the artist touches the
screen, the image crossfades, the text is projected on the wall → when the PC is off, stored content is replayed on
rotation. New content generation is owner-only (Telegram owner ID, or a password-protected admin page). Everything runs
on his home server (Ubuntu, Docker, Cloudflare tunnel). Webcam sources come from legitimately accessible public
webcams only; frames are never stored or republished, only invented text.

How to work:
1. Start by writing a short plan in `docs/PLAN.md` from the phases in `docs/PIPELINE.md`; flag anything unclear or
   risky (especially security and VRAM) and any decision you made. Then build phase by phase.
2. After each phase: typecheck, tests, build, and for visual work look at headless Playwright screenshots. Commit with
   a clear message. Don't move on with failing checks.
3. Keep secrets in `.env` (provide `.env.example`). Never put secrets in the web bundle.
4. Build `--fake` modes so everything is testable without GPU models; then the real Ollama/ComfyUI stages.
5. Be honest in your summaries: what works, what you couldn't test (e.g. real GPU stages), what needs Eitan's input.
Ask Eitan only when a decision changes the outcome materially; otherwise choose sensibly and note it in `docs/PLAN.md`.

Begin with Phase 0 and Phase 1.
