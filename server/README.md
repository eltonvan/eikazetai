# elton server (Django)
    uv venv .venv && uv pip install -p .venv/bin/python -r requirements-dev.txt
    DEBUG=1 .venv/bin/python manage.py migrate
    DEBUG=1 .venv/bin/python manage.py seed 12            # dev data
    DEBUG=1 .venv/bin/uvicorn elton.asgi:application --port 8787   # ASGI required (SSE)
    .venv/bin/pytest
