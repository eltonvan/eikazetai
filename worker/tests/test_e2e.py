"""End to end: real server (uvicorn, temp data dir) + the fake worker over HTTP. Needs server/.venv."""
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SERVER = ROOT / "server"
SERVER_PY = SERVER / ".venv" / "bin" / "python"
if not SERVER_PY.exists():
    SERVER_PY = SERVER / ".venv" / "Scripts" / "python.exe"
TOKEN = "e2e-token"

pytestmark = pytest.mark.skipif(not SERVER_PY.exists(), reason="server venv not set up")


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0)); return s.getsockname()[1]


@pytest.fixture()
def server():
    data = tempfile.mkdtemp(prefix="elton-e2e-")
    port = free_port()
    env = {**os.environ, "DEBUG": "1", "DATA_DIR": data, "WORKER_TOKEN": TOKEN}
    manage = lambda *a: subprocess.run([str(SERVER_PY), "manage.py", *a], cwd=SERVER, env=env, check=True, capture_output=True)
    manage("migrate", "-v0")
    manage("seed", "4", "--queue")     # 2 processed, 2 raw+queued
    manage("generate", "2")            # 2 webcam jobs
    p = subprocess.Popen([str(SERVER_PY), "-m", "uvicorn", "elton.asgi:application", "--port", str(port)], cwd=SERVER, env=env,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f"http://127.0.0.1:{port}"
    for _ in range(50):
        try:
            urllib.request.urlopen(base + "/api/health", timeout=1); break
        except Exception:
            time.sleep(0.2)
    yield base, data
    p.terminate(); p.wait(5)


def items(base):
    return json.load(urllib.request.urlopen(base + "/api/items"))


def test_fake_worker_drains_queue(server):
    base, data = server
    before = items(base)
    assert sorted(i["state"] for i in before) == ["processed", "processed", "queued", "queued"]  # webcam jobs hidden
    r = subprocess.run([sys.executable, "-m", "elton_worker", "--fake", "--once"], cwd=Path(__file__).resolve().parents[1],
                       env={**os.environ, "SERVER_URL": base, "WORKER_TOKEN": TOKEN}, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    assert "processed 4 jobs" in r.stderr
    after = items(base)
    assert len(after) == 6 and all(i["state"] == "processed" for i in after)
    cams = [i for i in after if i["source"] == "webcam"]
    assert len(cams) == 2 and all(i["rawUrl"] and i["credit"] == "[fake camera]" and i["processedUrl"] and len(i["stream"]) > 200 for i in cams)
    # processed images are really served
    for i in after:
        body = urllib.request.urlopen(base + i["processedUrl"]).read()
        assert body[:2] == b"\xff\xd8"


def test_wrong_token_is_rejected(server):
    base, _ = server
    r = subprocess.run([sys.executable, "-m", "elton_worker", "--fake", "--once"], cwd=Path(__file__).resolve().parents[1],
                       env={**os.environ, "SERVER_URL": base, "WORKER_TOKEN": "nope"}, capture_output=True, text=True, timeout=60)
    assert r.returncode != 0
    assert all(i["state"] != "processed" or i["source"] == "seed" for i in items(base))
