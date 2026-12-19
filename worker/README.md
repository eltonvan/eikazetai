# elton worker (Windows PC; also runs anywhere in --fake mode)
    py -3 -m venv .venv && .venv\Scripts\pip install -r requirements.txt     # macOS/Linux: .venv/bin/pip
    copy .env.example .env      # set SERVER_URL and WORKER_TOKEN (same value as the server's)
    python -m elton_worker --fake --once     # drain the queue with placeholder output, then exit
    python -m elton_worker --fake            # keep polling every POLL_SECONDS
Tests (needs `server/.venv` set up too — spawns a real server): `.venv/bin/pytest`

Protocol: `claim` (lease 15 min, returns a per-claim token) → heartbeat every 60 s → `complete` (multipart) or `fail`.
A worker whose lease expired and was re-leased gets 409 and abandons the job. Owner photos are fetched from `/media`;
webcam jobs have no image at all. Nothing is written to disk by the worker.

## Real mode (Ollama + ComfyUI)
    python -m elton_worker --check        # preflight: server token, Ollama models, VRAM empty, ComfyUI + checkpoint
    python -m elton_worker --once         # real pipeline, drain queue
    python -m elton_worker                # real pipeline, keep polling
Stages, strictly one model in VRAM at a time: **describe** (`VISION_MODEL`, then `keep_alive: 0` unload, verified with
`/api/ps`) → **stream** (`TEXT_MODEL`, uses/updates `mind.md`, unload) → **manipulate** (ComfyUI chunked img2img: the
stream is split into ~60-word chunks, 3–6 passes, denoise 0.35→0.6, 12 steps, CFG 9, each pass feeds the next;
`/free` afterwards) → upload 768 px JPEG. Per-stage timings are logged. Prompts are constants at the top of
`elton_worker/real.py` — tune them there. `mind.md` is plain markdown (mood, obsessions, last 30 thoughts) and can be edited by hand.
Webcam jobs (Phase 7) grab ONE frame from a source in `sources.yaml` (only `allowed: true` ones, each with its terms
noted), keep it in memory (never on the worker's disk) and have the vision model describe it. For a source with `publish_frame: true`
(owner decision 2026-12-19) the still is also uploaded (768 px, with its attribution) as the item's "original", and the image
model starts from it; otherwise only the invented text is stored and the init image is generated noise. With no allowed source the job fails loudly rather than
pretending (`WEBCAM_FALLBACK_INVENT=1` opts into invented scenes). `--check` lists enabled/disabled sources.
ComfyUI needs a SD1.5-class checkpoint installed and `--listen` if it's not on the same machine.

## Voices (Phase 9)
Each item gets one persona from `voices.yaml` (masculine / feminine / child, several languages). The story is written in
the persona's language, spoken by **Piper** (neural TTS, CPU only, no VRAM), then turned into a whisper by a noise
vocoder (`elton_worker/voice.py`: keeps the spectral envelope, drops the pitch, shifts formants per persona) and stored
as a small OGG. A failed voice stage never fails the item; it is just silent.

    pip install -r requirements-voice.txt          # piper-tts is GPL-3, hence a separate file
    # put <model>.onnx + <model>.onnx.json from huggingface.co/rhasspy/piper-voices into data/voices/
    python -m elton_worker --check                 # lists which personas have their model

Personas without a model file are skipped. Licences are recorded per voice in `voices.yaml`; the Hebrew voice is
disabled because its dataset licence is non-commercial. `VOICE_STAGE=fake` uses a test buzz, `off` disables the stage.
Verified here: Piper → whisper → OGG, transcribed back by faster-whisper (small): English/Spanish/French sentences came
back word for word (one letter off); residual pitch (autocorrelation 70–400 Hz) is 0.04, i.e. noise-like. What it
actually *sounds* like (airy? eerie? too quiet?) can only be judged by ear — tune the constants atop `voice.py`.
