# The whole system: what runs where, and how to reach it

As of 2026-12-22, checked on the machines themselves unless marked *(not checked)*.
This file names where secrets are stored. It never contains their values.

## 1. Overview
```
 Internet ─▶ Cloudflare ─▶ edge-cloudflared (mac-server) ─▶ n8n, Obsidian, lodge, shifteroo, streak, elton, guest form

 This Mac ── Tailscale ──▶ mac-server   ssh mac-server
          └─ Tailscale ──▶ Windows PC   ssh win-server  (lands inside WSL)

 Windows PC (elton worker) ── Tailscale ──▶ mac-server:8787   asks for jobs every 20 s
```
- No router port forwarding is needed: public traffic comes in through the tunnel, private access goes over Tailscale.
- The elton site works without the PC. New stories need it.

## 2. Machines
| | mac-server | Windows PC | This Mac |
|---|---|---|---|
| Role | home server, always on | GPU worker, also a personal PC | your workstation |
| Hardware | MacBook Pro 16,2, i5-1038NG7, 15 GB RAM, 932 GB SSD | i5-13500H laptop, 64 GB RAM, RTX 4060 8 GB, 2 TB SSD | MacBook Pro, M5 Pro, 24 GB RAM |
| System | Ubuntu 26.04 | Windows 11 Home + WSL2 Ubuntu 24.04 | macOS 26.7 |
| Names | `mac-server` | Windows `eitans_win_pc`, WSL `eitanswinpc`, Tailscale `eitans-win-pc` | `eitans-macbook-pro` |
| Tailscale IP | 100.126.41.46 | 100.86.131.95 | 100.81.239.105 |
| Home network | 192.168.5.199 (Wi-Fi) | 192.168.5.213 | changes |
| Sleeps? | no, sleep is masked and the lid is ignored | no, changed on 2026-12-22 | yes, normal laptop; nothing depends on it |

Tailscale network: `tail6d1193.ts.net`. The phone `eitans-a55` is also in it but was last seen about 98 days ago.

## 3. Access
| To reach | How |
|---|---|
| mac-server | `ssh mac-server` (user `eitan`, port 22). `sudo` asks for your password. |
| WSL on the PC | `ssh win-server` (user `eitan`, port 2222). Only works while WSL runs. |
| Windows itself | port 22 answers over Tailscale; login *(not checked)*. RustDesk is installed for the screen. |
| Tailscale | admin page login.tailscale.com, account as in the Tailscale app |
| Cloudflare (domains, tunnel) | dash.cloudflare.com. The tunnel is called `n8n`. |

SSH uses the key `~/.ssh/id_ed25519` on this Mac. A second key named `emergency` is accepted on both machines, for the
case that this Mac is lost. Its private half is in the owner's password manager, not on this Mac (login tested 2026-12-22). Neither machine explicitly turns off SSH password login.

## 4. Public addresses
All four domains (gastro-start.de, shifteroo.de, duoplay.ing, 1maja60b.com) use Cloudflare DNS. Routes are edited in the
Cloudflare dashboard (tunnel `n8n` > Routes), not in a file.

| Address | App | Route goes to | Protection |
|---|---|---|---|
| elton.duoplay.ing | elton gallery | `elton-server:8787` | public; `/admin` has a password; worker API blocked (404) |
| shifteroo.de, www.shifteroo.de | shifteroo (time clock) | `shifteroo-app:8000` | app login |
| lodge.gastro-start.de | lodge invoices | `lodge-app:8000` | app login |
| streak.gastro-start.de | streak (habit tracker backend) | `streak-app:8000` | app login *(not checked)* |
| api.1maja60b.com | guest check-in form | `api:8000` | one-time links; `/admin` password |
| obsidian.gastro-start.de | Obsidian sync (CouchDB) | `obsidian-couchdb:5984` | CouchDB password |
| n8n.gastro-start.de | n8n | `172.17.0.1:5678` | n8n login only. Cloudflare Access recommended. |

## 5. mac-server: Docker projects
All services restart by themselves (`unless-stopped`) unless noted.

| Project and folder | Containers | Data | Private ports |
|---|---|---|---|
| **edge-tunnel** `~/infra-proposals/tunnel-hardening-2026-12-22/tunnel` | edge-cloudflared 2026.12.2 | none | none |
| **deploy** (elton) `~/elton/deploy` | server, bot, backup | volume `deploy_elton-data` | 100.126.41.46:8787 |
| **shifteroo** `~/apps/shifteroo` | shifteroo-app, shifteroo-db (Postgres 17.5) | volumes `shifteroo_data`, `shifteroo_pgdata` | none |
| **lodge-invoice** `~/apps/lodge-invoice` | lodge-app | volume `lodge-invoice_appdata` | 100.126.41.46:8001 |
| **streak** `~/apps/streak` | streak-app | volume `streak_data` | none |
| **szk-form** `~/szk-form` | api, waha (WhatsApp) | `~/szk-form/data` | 127.0.0.1:8000, :3000 |
| **obsidian-livesync** `~/obsidian-livesync` | obsidian-couchdb 3.5 | `~/obsidian-livesync/data` | 127.0.0.1:5984 |
| **n8n** `~/devsetup/n8n` | n8n 3.5.4, rapidocr-server (sandbox-api and sandbox-runner are switched off) | `~/.n8n` | 5678 on all interfaces, 127.0.0.1:8087 |

Notes:
- lodge, shifteroo and streak need both files: `docker compose -f docker-compose.yml -f docker-compose.homelab.yml …`
- `docker compose up` in `~/devsetup/n8n` also turns the n8n sandbox on again. To start only n8n: `docker compose up -d n8n ocr`.
- Stopped leftovers: `ollama` (failed on 15 December because Tailscale was not up yet),
  `sandbox-certs` and `friendly_ardinghelli` (finished one-off jobs).
- elton on mac-server is a plain copy, not a git checkout. shifteroo, lodge and streak have a git remote on GitHub. For szk-form,
  devsetup and obsidian-livesync no remote was found on the server.

**Networks:** each public app shares one network only with the tunnel (`edge_elton`, `edge_lodge`, `edge_obsidian`,
`edge_shifteroo`, `edge_streak`, `edge_szk`). The apps cannot reach each other's internal services.

## 6. Windows PC
| What | Where | Starts |
|---|---|---|
| Tailscale | Windows service | at boot |
| Ollama (port 11434) | Windows app | at login, `Ollama.lnk` in the Startup folder. Updates itself. |
| WSL | `start_wsl.bat` in the Startup folder | at login. A hidden `sleep infinity` keeps it open. |
| sshd (port 2222) | inside WSL | with WSL |
| ComfyUI (127.0.0.1:8188) | WSL user service `comfyui`, `~/ComfyUI` | with WSL |
| ComfyUI proxy (100.86.131.95:8189) | WSL user service `comfy-proxy`, `~/comfy-proxy` | with WSL |
| elton worker | WSL user service `elton-worker`, `~/elton/worker` | with WSL |

Automatic Windows login is on, so all of this returns after a restart without anyone at the PC. That also means anyone who can
reach the PC physically can use it. WSL settings: `C:\Users\eitan\.wslconfig` and `/etc/wsl.conf`.
More detail: [PC_SETUP.md](PC_SETUP.md).

## 7. Where the secrets are (locations only)
| File | Contains |
|---|---|
| mac-server `~/infra-proposals/tunnel-hardening-2026-12-22/tunnel/.env` | tunnel token |
| mac-server `~/devsetup/n8n/.env` | tunnel token, sandbox keys. **Readable by every user on the server.** |
| mac-server `~/devsetup/n8n/docker-compose.yml` | sandbox keys written directly in the file, readable by every user |
| mac-server `~/.n8n/config` | n8n's encryption key. **Without it, saved n8n logins cannot be recovered.** |
| mac-server `~/elton/deploy/.env` | Django key, worker token, admin password hash, Telegram token |
| mac-server `~/apps/shifteroo/.env.production` (+ two `.bak-…` copies) | Django key, Postgres, email, Turnstile |
| mac-server `~/apps/lodge-invoice/.env.production`, `~/apps/streak/.env` | Django keys |
| mac-server `~/szk-form/.env` | admin, email, WhatsApp, Telegram, Turnstile |
| mac-server `~/obsidian-livesync/docker-compose.yml` | CouchDB password, written directly in the file, readable by every user |
| PC (WSL) `~/elton/worker/.env` | worker token (must match the server's) |
| PC (WSL) `~/comfy-proxy/tokens.json` | ComfyUI proxy tokens |

Keep a copy of these in a password manager. None of the backups below includes them.

## 8. Backups
| Data | Status | Where | When, how many |
|---|---|---|---|
| elton | works since 2026-12-22 | mac-server `~/elton/deploy/backups` | daily, 14 |
| shifteroo database | works | mac-server `~/backups/shifteroo` | 03:00 daily (cron), 14 |
| streak | works again since 2026-12-22 | mac-server `~/backups/streak` | 03:15 daily (cron), 14 |
| lodge invoices | works since 2026-12-22 | mac-server `~/backups/lodge` (and inside the app's volume) | 03:15 daily (cron), never deleted (its notes ask for 10 years) |
| Obsidian notes | none found on the server; your devices hold copies | | |
| n8n, guest form data | none found | | |
| elton `mind.md` on the PC | none | WSL `~/elton/worker/data/mind.md` | |

**Second copy:** the PC fetches the lodge backups every Sunday at 04:00 into `C:\Users\eitan\Backups\lodge` (later if the PC was off).
It only adds files, and checks the newest backup each time. Result: `journalctl --user -u lodge-backup-pull` in WSL.
It uses its own SSH key, which can only read `~/backups/lodge` on mac-server.
**All other backups sit on the same disk as their data, with no second copy.**
Restore elton: [deploy/README.md](../deploy/README.md), section 5.

## 9. When something is broken
There is no monitoring yet: nobody is told when something stops.

| Problem | First steps |
|---|---|
| All sites down | `ssh mac-server`, then `docker ps`. `edge-cloudflared` must be healthy. Logs: `docker logs --tail 50 edge-cloudflared` |
| One site down | `docker ps -a`, find its container, `docker logs --tail 50 <name>`, `docker restart <name>` |
| The tunnel misbehaves | `docker restart edge-cloudflared`. If that does not help: `docker compose up -d` in its folder (section 5). |
| No new elton stories | `ssh win-server`, then `systemctl --user status elton-worker comfyui`, then `curl localhost:11434/api/version` |
| `ssh win-server` fails | On the PC: is it on? Is Tailscale connected? Run `start_wsl.bat` from the Startup folder. |
| elton or Ollama missing after a mac-server reboot | Tailscale was probably slower than Docker: `docker start deploy-server-1` |
| Elton jobs fail right after a PC restart | Ollama may be updating itself. Wait about 10 minutes. |

Known behaviour:
- Windows Update restarts the PC at about 01:30 (active hours are 08:00 to 01:00).
- The internet line drops briefly at about 03:00 almost every night. The tunnel reconnects by itself.
- The PC had 3 blue screens and 1 hang since September, cause unproven. Suspects: memory, the old graphics driver (576.40), SSD.
- At 5% battery Windows is set to hibernate, but hibernation is off, so a long power cut may end in a hard stop.

## 10. Changes on 2026-12-22
1. elton backup repaired: `~/elton/deploy/backups` now belongs to user 10001, group 999.
2. `start_wsl.bat` keeps WSL open. Original: `C:\Users\eitan\start_wsl.bat.bak`.
3. The PC no longer sleeps on battery or 2 minutes after waking. Old values and undo: `C:\Users\eitan\powercfg-before-2026-12-22.txt`.
4. The tunnel moved to its own project and every app to its own network. The old tunnel container is removed.
   Previous compose files: mac-server `~/backups/compose-before-2026-12-22`.
5. Nightly lodge and streak backups at 03:15. Previous crontab: mac-server `~/backups/crontab-before-2026-12-22.txt`.
6. The n8n sandbox (runs code written by n8n's AI assistant) is stopped and stays off after a reboot. It had never managed to download
   its image. Turn on again: `docker update --restart=unless-stopped sandbox-api sandbox-runner && docker start sandbox-api sandbox-runner`.
   A plain `docker compose up` in `~/devsetup/n8n` also turns it on again.
7. Emergency SSH key added to both machines. Old files: `~/.ssh/authorized_keys.bak-2026-12-22`.
8. Weekly lodge copy to the PC (section 8). Undo: `systemctl --user disable --now lodge-backup-pull.timer` in WSL, then delete
   the line ending in `lodge-backup-pull-from-pc` from `~/.ssh/authorized_keys` on mac-server.
9. Checked after the move with a real photo (elton job 229): done in 56 seconds without errors, visible on the public site.

**Not in git `main` yet:** the changed compose files. elton: branch `claude/project-thread-i33jul`. lodge, shifteroo, streak: only on
mac-server. Deploying an older version of these files takes the app off the tunnel's network, and its public address stops working.
In streak, git does not ignore `.env`: do not commit it.

**Still to do:** a second copy of the other backups, a copy outside the home, Cloudflare Access for n8n, monitoring,
Docker waiting for Tailscale.
