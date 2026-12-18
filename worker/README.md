# elton worker (Windows PC; also runs anywhere in --fake mode)
    py -3 -m venv .venv && .venv\Scripts\pip install -r requirements.txt     # macOS/Linux: .venv/bin/pip
    copy .env.example .env      # set SERVER_URL and WORKER_TOKEN (same value as the server's)
    python -m elton_worker --fake --once     # drain the queue with placeholder output, then exit
    python -m elton_worker --fake            # keep polling every POLL_SECONDS
Tests (needs `server/.venv` set up too — spawns a real server): `.venv/bin/pytest`

Protocol: `claim` (lease 15 min, returns a per-claim token) → heartbeat every 60 s → `complete` (multipart) or `fail`.
A worker whose lease expired and was re-leased gets 409 and abandons the job. Owner photos are fetched from `/media`;
webcam jobs have no image at all. Nothing is written to disk by the worker.
