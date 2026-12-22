# The home GPU PC: setup, status, known problems (as of 2026-12-19)

Written as a hand-over for the monitoring project. No secrets in this file.

**Update 2026-12-22:** sections 5 and 7 are corrected below; sections 1 to 4 are the state of 2026-12-19 (Ollama has since updated itself to 0.40.25). The whole system is described in [SYSTEM.md](SYSTEM.md).

## 1. What the machine is
- Windows PC, hostname `eitanswinpc`, laptop-class **RTX 4060 Laptop, 8 GB VRAM**, driver 576.40 (CUDA 12.9 max), 47 GB RAM, C: 1.9 TB (842 GB free).
- It is also the owner's personal machine (other models and tools live on it: Wan2GP under `C:\Users\eitan\visual`, many Ollama models). The worker is a guest and may find the GPU busy.
- Reached over **Tailscale**: tailnet `tail6d1193.ts.net`. Windows Tailscale IP `100.86.131.95`, DNS `eitans-win-pc.tail6d1193.ts.net`. There is no Tailscale inside WSL; WSL shares the Windows network (see 2).

## 2. Layers
1. **Windows**: runs Tailscale and **Ollama** (v0.40.21). Ollama listens so that it answers on `localhost:11434` (also from WSL) and on `http://eitans-win-pc.tail6d1193.ts.net:11434`. Models present: minicpm-v (used, vision), qwen2.5:7b (used, text), plus qwen2.5:3b, bge-m3, llava, llama3.2-vision, qwen3-coder:30b, qwen2.5-coder:14b, qwen3:1.7b (not used by us).
2. **WSL2, Ubuntu 24.04**, kernel 6.18 (microsoft-standard-WSL2). `.wslconfig`: `memory=48GB`, `networkingMode=mirrored`, `autoProxy=true`. `/etc/wsl.conf`: `systemd=true`. Mirrored mode means WSL has the same addresses as Windows (eth0 = the Tailscale IP, eth1 = LAN 192.168.5.213) and shares loopback.
   - **sshd listens inside WSL on port 2222** (`0.0.0.0` and `::`). From the Mac: `ssh win-server` (HostName 100.86.131.95, Port 2222, User eitan, key `~/.ssh/id_ed25519`) lands directly in WSL, not in Windows. Windows itself is not reachable by SSH from my side; `powershell.exe` is not on the WSL PATH, and `wsl.exe` printed nothing when called.
   - The user has **no passwordless sudo** in WSL. Only user-level systemd units are possible. `loginctl enable-linger eitan` is set (works without sudo), so user services run from boot without a login.
3. **Services inside WSL (systemd, user units in `~/.config/systemd/user/`)**:
   - `comfyui.service`: `~/ComfyUI/.venv/bin/python main.py --listen 127.0.0.1 --port 8188`. ComfyUI 0.49.0, torch 2.14.1+cu126, checkpoint `models/checkpoints/v1-5-pruned-emaonly.safetensors`. Restart=always, RestartSec=10. **Bound to 127.0.0.1 only**, so it is not reachable over Tailscale: it can only be probed from inside the PC.
   - `elton-worker.service`: `~/elton/worker/.venv/bin/python -m elton_worker`, `Wants/After=comfyui`, a 20 s start delay, Restart=always, RestartSec=30. Config in `~/elton/worker/.env` (chmod 600; holds `WORKER_TOKEN`, `SERVER_URL`, `OLLAMA_URL`, `COMFY_URL`, `IMAGE_STAGE=comfy`, `VOICE_STAGE=piper`, `VOICES_DIR=data/voices`).
   - Logs: `journalctl --user -u elton-worker -f` (and `-u comfyui`). The old `~/comfy_run.log` is from the manual start and is stale.
   - Restart: `systemctl --user restart elton-worker`. Preflight: `cd ~/elton/worker && .venv/bin/python -m elton_worker --check`.

### ComfyUI access for other apps (added 2026-12-20)
ComfyUI itself stays on `127.0.0.1:8188` (no login). Other apps go through `comfy-proxy.service` (script in `deploy/pc/comfy-proxy.py`, installed at `~/comfy-proxy/proxy.py`):
- Listens on **`http://100.86.131.95:8189`** (Tailscale address only; also `http://eitans-win-pc.tail6d1193.ts.net:8189`). A Windows firewall rule for 8189 may be needed for non-Tailscale paths; the tailnet path was tested from the Mac.
- Auth: one bearer token per client in `~/comfy-proxy/tokens.json` (chmod 600, never in git): `Authorization: Bearer <token>` (or `X-API-Key`, or `?token=` for browser/websocket URLs). Tokens `app-1` and `app-2` exist; edit the file to add, rename or revoke (read on every request, no restart). Wrong token: 401 after 1 s; 10 failures in 5 min from one IP: 429.
- Allowlist: `GET /system_stats /object_info /queue /history /view /ws /prompt /embeddings /models`, `POST /prompt /upload/image /upload/mask`. Everything else (`/free`, `/interrupt`, deleting queue/history, `/userdata`, settings) returns 403, so a client cannot unload the worker's models or cancel its jobs.
- Tested end to end through the proxy: websocket progress, `POST /prompt`, `GET /history`, `GET /view` (PNG returned).
- The worker still uses `127.0.0.1:8188` directly and needs no token. ComfyUI runs one job at a time: all clients share one queue and the one GPU.

## 3. What the worker does (so you know what "healthy" means)
- Polls `http://mac-server.tail6d1193.ts.net:8787/api/worker/claim` (mac-server Tailscale IP `100.126.41.46`; bearer token). If nothing is queued it asks for an automatic webcam story at most every 20 minutes (`WEBCAM_AUTO_MINUTES`, server side).
- One job at a time, models strictly one after another on the 8 GB GPU: describe (Ollama minicpm-v, unloaded) -> stream of consciousness (Ollama qwen2.5:7b, plus an English translation when the story is not English, unloaded) -> ComfyUI img2img passes (about 4 s each, 3-6 passes; ComfyUI `/free` afterwards) -> voice (Piper on CPU) -> `POST /api/worker/complete`.
- Measured on 2026-12-19 (6 jobs, 0 failures): 50-120 s per job (first one slowest, models loading); describe 11-50 s, stream about 17 s, manipulate 23-28 s, voice 8-10 s. GPU memory: 182 MiB idle, about 2.5 GB peak. Idle usage: GPU 0 %, 40 C, RAM 2.9 GB, load 0.3.
- Leases: a claimed job has a 15 minute lease, heartbeats extend it, a job is retried up to 3 times then marked failed. The server records `WorkerStatus.last_seen` and `last_info` on every worker call.
- Worker state on disk: `~/elton/worker/data/mind.md` (the "mind" memory between stories) and `data/voices/` (Piper models). Not backed up.

## 4. Status today
- Everything above is running and was verified: preflight all OK, 6 jobs completed and published, then services installed; job 7 (an automatic webcam story) started right after the service start and was progressing normally.
- Worker code on the PC is synced from git (`git archive HEAD worker | ssh win-server 'tar -x -C ~/elton'`; there is no git checkout on the PC, so every code change needs this manual sync, then a service restart).

## 5. Problems, risks and unknowns (honest list)
1. **Boot behaviour: fixed and tested on 2026-12-22.** WSL did start after each reboot, but shut down about 30 seconds later because nothing held it open. `start_wsl.bat` in the Windows Startup folder now keeps a hidden `wsl.exe ... sleep infinity` running. After a real reboot the worker came back by itself and completed jobs.
2. **Sleep: fixed on 2026-12-22.** The PC used to sleep after 10 minutes on battery; that is off now (not tested with a real power cut). Windows Update still restarts it at about 01:30, and the worker returns by itself.
3. **Windows-side processes.** Tailscale is a Windows service and starts at boot. Ollama starts at login (automatic login is on) and may update itself first, which kept it offline for about 6 minutes on 2026-12-22. If Windows Tailscale is down, the worker cannot reach the server and the PC is unreachable for SSH too. Ollama going down shows as the worker failing jobs (3 attempts each).
4. **The GPU is shared with the owner's other work.** The worker expects an empty GPU (`wait_unloaded`) and raises if another Ollama model is resident; a game or Wan2GP using VRAM will make jobs fail or crawl. Failures are retried, then marked failed on the server.
5. **ComfyUI is reachable remotely only through the token proxy** on port 8189 (see above); port 8188 stays localhost-only. A monitor can probe `GET :8189/system_stats` with a token.
6. **System metrics are WSL's view.** CPU and RAM inside WSL are capped by `.wslconfig` (48 GB) and don't show Windows-wide load. For true host metrics you'd need a Windows agent (e.g. windows_exporter or a Beszel Windows agent). GPU metrics do work in WSL: `/usr/lib/wsl/lib/nvidia-smi` (it is not on PATH).
7. **PyTorch is cu126 with a CUDA 12.9 driver.** ComfyUI prints "Performance will be terrible with PyTorch CUDA versions below 13.0". Measured speed is fine (about 4 s per pass); it is only a warning. A newer build needs a driver update.
8. **No sudo, so no system-wide services and no package installs** from my side. An `apt` install or a Windows-level change needs the owner at the keyboard.
9. **No server-side visibility yet.** `/api/health` returns only `{"ok": true}`. The server knows `WorkerStatus` (last_seen, last_info) and the queue, but doesn't expose them. Proposed: extend health with queue depth, oldest queued item age, worker last-seen, last failure. The admin page (not usable yet: `ADMIN_PASSWORD_HASH` is empty) shows some of this.
10. **Deploys are manual** (git archive + ssh) for both the PC and mac-server. A version mismatch between them is possible; there is no version endpoint.
11. **No second copy** of the elton server data (daily archives on mac-server's own disk, working since 2026-12-22) and no backup at all of the PC's `mind.md`.

## 6. Useful probes for monitoring
| What | How | From where |
|---|---|---|
| Public site | `GET https://elton.duoplay.ing/api/health` -> `{"ok": true}` | anywhere |
| Server (internal) | `GET http://mac-server.tail6d1193.ts.net:8787/api/health` | tailnet |
| Ollama up / version | `GET http://eitans-win-pc.tail6d1193.ts.net:11434/api/version` | tailnet |
| Ollama loaded models (VRAM held) | `GET .../api/ps` (empty between jobs) | tailnet |
| ComfyUI | `GET http://100.86.131.95:8189/system_stats` with a bearer token (or `127.0.0.1:8188` on the PC) | tailnet |
| GPU | `/usr/lib/wsl/lib/nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader` | on the PC |
| Worker alive | `systemctl --user is-active elton-worker comfyui`; or the server's `WorkerStatus.last_seen` | PC / server |
| Worker heartbeat (proposed) | the worker pings a monitoring push URL after each poll cycle; alert if silent for N minutes | PC -> monitor |

## 7. The other host: mac-server (for context)
- Ubuntu home server with Docker, Tailscale IP `100.126.41.46`. eikázetai runs from `~/elton/deploy` as three compose services: `server` (Django/uvicorn, port 8787 bound to the Tailscale IP, SQLite in a volume), `bot` (Telegram long polling), `backup`. The public URL goes through the separate `edge-cloudflared` container, which reaches `server` as `elton-server:8787` over the Docker network `edge_elton`.
- Other containers there belong to other projects and must not be touched: shifteroo, streak, obsidian-couchdb, lodge, szk-form, waha, sandbox, edge-cloudflared, rapidocr, n8n.
