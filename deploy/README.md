# Deploying elton on the home server (Ubuntu + Docker + Cloudflare tunnel)

```
 visitors ──▶ Cloudflare ──▶ cloudflared (container) ──▶ server:8787  (Django, ONE process, SQLite on a volume)
 your PC  ──▶ Tailscale ───────────────────────────────▶ <tailscale-ip>:8787   (worker API only reachable this way)
                                   bot (Telegram long polling, outbound only)    backup (daily archive)
```
Nothing is published to the internet except through the tunnel. The worker API (`/api/worker/*`) answers **404** to anything that
came through Cloudflare, even with a valid token; the PC connects over Tailscale instead.

**On mac-server (since 2026-12-22)** the tunnel is a separate project shared by all sites, so this compose file does not start its own.
`server` joins the external Docker network `edge_elton` under the name `elton-server`, and the Cloudflare route is
`http://elton-server:8787`. The folder there is a plain copy, not a git checkout. See [docs/SYSTEM.md](../docs/SYSTEM.md).

## 1. One-time setup on the server
0. `docker network create edge_elton` (once per machine; without it `docker compose up` stops with "network not found").
1. Install Docker Engine + the compose plugin, and Tailscale (`tailscale up`). Note the server's Tailscale IP (`tailscale ip -4`).
2. `git clone https://github.com/eltonvan/elton && cd elton/deploy && cp .env.example .env && chmod 600 .env`
3. Fill `.env` (comments in the file). Generate secrets:
   - `python3 -c "import secrets; print(secrets.token_urlsafe(50))"` → `DJANGO_SECRET_KEY`
   - `python3 -c "import secrets; print(secrets.token_urlsafe(48))"` → `WORKER_TOKEN` (same value goes in the PC's `worker/.env`)
   - `docker compose run --rm --no-deps server python manage.py hashpassword` → `ADMIN_PASSWORD_HASH='...'` (keep the single quotes)
   - `TELEGRAM_BOT_TOKEN` from @BotFather, `TELEGRAM_OWNER_ID` from @userinfobot.
   - `ALLOWED_HOSTS=elton.duoplay.ing,mac-server.tail6d1193.ts.net,localhost,127.0.0.1`; `SITE_ORIGIN=https://elton.duoplay.ing`;
     `WORKER_BIND=100.126.41.46` (mac-server's Tailscale IP; confirm with `tailscale ip -4`). These are already the defaults in `.env.example`.

## 2. Cloudflare tunnel (token mode)
Only for a server without the shared tunnel. Start it with `docker compose --profile own-tunnel up -d`.
Zero Trust dashboard → Networks → Tunnels → **Create a tunnel** (Cloudflared) → copy the token into `TUNNEL_TOKEN`.
Add a **Public hostname**: `elton.duoplay.ing` → service type **HTTP**, URL **`server:8787`** (cloudflared runs in the same compose network).
Recommended in Cloudflare (Security → WAF → Rate limiting): rate-limit `POST /api/admin/login` (e.g. 10/min/IP) as a second layer;
the app already limits to 5/min/IP and locks out. Don't cache `/api/*` or `/admin` (the app already sends `no-store`).
(Locally-managed tunnels with a credentials file: see `cloudflared/config.example.yml`.)

## 3. Start
```
docker compose up -d --build
docker compose ps            # server should become (healthy); bot, backup Up (cloudflared only with --profile own-tunnel)
docker compose logs -f bot   # "bot running (owner …)"
```
Open `https://elton.duoplay.ing/` (the 3D gallery) and `/admin` (log in, generate jobs). Send the bot a photo.

## 4. The worker PC (Windows)
In `worker/.env`: `SERVER_URL=http://mac-server.tail6d1193.ts.net:8787`, same `WORKER_TOKEN`, Ollama/ComfyUI settings.
`python -m elton_worker --check` must say OK for the server before you run it. Not through the tunnel: that returns 404 by design.

## 5. Backups and restore
The `backup` container writes `elton-YYYYmmdd-HHMMSS.tar.gz` (consistent SQLite snapshot + all media, mode 600, **no secrets**) to
`BACKUP_DIR` daily and keeps the newest `BACKUP_KEEP`. They sit on the same disk as the data, so also copy them elsewhere
(e.g. a nightly `rsync`/`rclone` of `BACKUP_DIR`). `BACKUP_DIR` must be writable for user 10001, otherwise every backup fails:
`sudo chown 10001 backups`. Also keep a copy of `deploy/.env` somewhere safe (it is not in the archives)
and of the worker's `data/mind.md` (the artist's memory lives on the PC).

Optional monitoring: set `BACKUP_PING_URL` in `.env` and the `backup` container calls it after every *successful* backup. A watcher that expects one
ping per day (e.g. Healthchecks.io) then alerts when a backup fails or stops running. Apply with `docker compose up -d backup` (only that container restarts).

Optional metrics: set `METRICS_TOKEN` in `.env` and the server answers `GET /metrics` (Prometheus format: items per state, worker last-seen age, last-processed age,
overdue leases) to `Authorization: Bearer <token>`. Empty token = endpoint off (503). It is hidden (404) from anything arriving through the Cloudflare tunnel, so only
the monitoring stack on the `edge_elton` network can read it. Needs `elton-server` in `ALLOWED_HOSTS`. Changing `.env` needs `docker compose up -d server` (restarts the server).

Restore (disaster): 
```
docker compose stop server bot
docker compose run --rm --no-deps backup python manage.py restore /backups/<archive>.tar.gz --force
docker compose up -d
```
Without `--force` it refuses to touch an existing database. This restore path was tested: volume destroyed → restored → all items, images and streams back.

## 6. Updating / operating
- Update: `git pull && docker compose up -d --build` (migrations run on start).
- Logs: `docker compose logs -f server|bot|cloudflared`. Status: `/admin`, or `/status` in Telegram.
- If a bot token is ever wrong, `docker compose logs bot` prints it in the error; treat logs as sensitive.
- Containers run as a non-root user, read-only root filesystem, all capabilities dropped, no-new-privileges.

## 7. Things that bite
- `DisallowedHost` / HTTP 400 → add that host to `ALLOWED_HOSTS` (the Tailscale name the worker uses must be there too).
- Admin lockouts hitting everybody → `CLIENT_IP_HEADER=CF-Connecting-IP` missing; without it all visitors share the tunnel's IP.
  Only set it because the app has no public port (do not publish 8787 on a public interface).
- `WORKER_BIND` must be an address that exists when Docker starts (the Tailscale IP); if Tailscale is down at that moment, `server` fails to
  start and may need `docker compose up -d` afterwards.
- The server, bot and backup containers share one SQLite file on a local volume. That is fine on a single host (WAL mode); don't
  put the volume on NFS/SMB.
- Run exactly one `server` container (the schedule of SSE and the SQLite file assume it).

## CI/CD (GitHub Actions)
- `.github/workflows/ci.yml` runs on every push and pull request (GitHub-hosted runners, no secrets): server tests (+ a check that no migration is missing), worker tests, web typecheck/build and browser tests, and the end-to-end run (real server + fake worker + browser).
- `.github/workflows/deploy.yml` runs after CI passes on `main` (or by hand: Actions tab, "Deploy", optionally "everything"). It runs on a **self-hosted runner on mac-server** (label `eikazetai-home`, user service `eikazetai-runner`, folder `~/actions-runner-eikazetai`), so no Tailscale key or server credential lives in GitHub.
  - changed `server/`, `web/` or `deploy/` -> copies the commit to `~/elton`, `docker compose up -d --build server bot backup`, waits for the public health check.
  - changed `worker/` -> streams `worker/` to the PC over ssh (`Host eikazetai-pc` alias in the runner user's `~/.ssh/config`). The CI deploy key is locked to `deploy/pc/deploy-worker.sh` (installed as `~/deploy-worker.sh` on the PC; forced command, `restrict`): it unpacks `worker/`, restarts `elton-worker` and runs `--check`. A job being processed at that moment is retried after its lease expires.
  - the last deployed commit is kept in `~/.eikazetai_deployed_sha` on mac-server.
- Keep the repository private: a self-hosted runner must never run code from forks or untrusted pull requests.
- No automatic rollback: `elton-server:local` is overwritten. To go back, revert the commit on `main`; the deploy runs again.
