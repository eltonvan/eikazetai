"""Runs ONE real-pipeline webcam job in an isolated process and reports every file the process tried to open for writing."""
import builtins
import json
import os
import random
import sys

from elton_worker.config import Config
from elton_worker.real import RealPipeline

cfg = Config(server_url="x", token="t", poll_seconds=1, heartbeat_seconds=60, ollama_url=os.environ["OLLAMA_URL"],
             comfy_url=os.environ["COMFY_URL"], mind_path=os.environ["MIND_PATH"], webcam_sources=os.environ["SOURCES"], voice_stage="off")
pipe = RealPipeline(cfg)                      # everything imported/built; from here on, watch all writes
pipe.frames.rng = random.Random(3)           # deterministic camera choice (the fake camera also serves dark/stale frames)

writes: list[str] = []
_open, _osopen = builtins.open, os.open
def spy_open(file, mode="r", *a, **k):
    if any(c in str(mode) for c in "wax+"):
        writes.append(str(file))
    return _open(file, mode, *a, **k)
def spy_osopen(path, flags, *a, **k):
    if flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_APPEND):
        writes.append(str(path))
    return _osopen(path, flags, *a, **k)
builtins.open, os.open = spy_open, spy_osopen

res = pipe.run(1, "webcam", None)
builtins.open, os.open = _open, _osopen
json.dump({"writes": writes, "stream_len": len(res.stream), "description": res.description, "jpeg_len": len(res.jpeg)}, sys.stdout)
