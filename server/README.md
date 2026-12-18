# elton server (Django)
    uv venv .venv && uv pip install -p .venv/bin/python -r requirements-dev.txt
    DEBUG=1 .venv/bin/python manage.py migrate
    DEBUG=1 .venv/bin/python manage.py seed 12            # dev data
    DEBUG=1 .venv/bin/uvicorn elton.asgi:application --port 8787   # ASGI required (SSE)
    .venv/bin/pytest

## Telegram bot (owner only)
1. Create a bot with @BotFather, put the token in `server/.env` as `TELEGRAM_BOT_TOKEN`.
2. Put your numeric Telegram user id in `TELEGRAM_OWNER_ID` (ask @userinfobot). Anyone else is ignored silently.
3. `DEBUG=1 .venv/bin/python manage.py runbot` — long polling, separate process from uvicorn (same `DATA_DIR`).
Send a photo → item `new`, auto-queued, appears on the tree within ~1 s. Commands: `/status`, `/generate N` (1–10 webcam
jobs), `/requeue ID`. Group chats are ignored; only private chat with the owner works.
