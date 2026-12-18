"""ComfyUI over its HTTP API: chunked img2img where the long stream is the prompt, one chunk per pass."""
import copy
import io
import json
import time
import uuid
from pathlib import Path

import requests
from PIL import Image

WORKFLOW = Path(__file__).resolve().parent.parent / "workflows" / "img2img.json"
CHUNK_WORDS = 60
MIN_PASSES, MAX_PASSES = 3, 6
DENOISE_START, DENOISE_END = 0.35, 0.60


class ComfyError(RuntimeError):
    pass


def plan_passes(stream: str, *, from_scratch: bool = False) -> list[tuple[str, float]]:
    """[(prompt chunk, denoise)] — chunks ~60 words, 3-6 passes, denoise rising 0.35 -> 0.6.
    from_scratch (no source picture, webcam items): the first pass starts from a neutral base so it denoises hard."""
    words = stream.split()
    chunks = [" ".join(words[i:i + CHUNK_WORDS]) for i in range(0, len(words), CHUNK_WORDS)] or [stream.strip() or "a dream"]
    n = max(MIN_PASSES, min(MAX_PASSES, len(chunks)))
    idx = [round(i * (len(chunks) - 1) / (n - 1)) for i in range(n)]       # spread over the whole stream
    den = [DENOISE_START + (DENOISE_END - DENOISE_START) * i / (n - 1) for i in range(n)]
    if from_scratch:
        den[0] = 0.92
    return [(chunks[i], round(d, 3)) for i, d in zip(idx, den)]


def fit_size(w: int, h: int, max_side: int) -> tuple[int, int]:
    s = max_side / max(w, h)
    return max(64, int(w * s) // 8 * 8), max(64, int(h * s) // 8 * 8)     # SD wants multiples of 8


class Comfy:
    def __init__(self, url: str, checkpoint: str = "", timeout: float = 300):
        self.url, self.checkpoint, self.timeout = url.rstrip("/"), checkpoint, timeout
        self.client_id = str(uuid.uuid4())
        self.graph = json.loads(WORKFLOW.read_text())

    def _node(self, graph: dict, title: str) -> dict:
        for n in graph.values():
            if n["_meta"]["title"] == title:
                return n
        raise ComfyError(f"workflow has no node titled {title!r}")

    def pick_checkpoint(self) -> str:
        if self.checkpoint:
            return self.checkpoint
        r = requests.get(f"{self.url}/object_info/CheckpointLoaderSimple", timeout=30)
        r.raise_for_status()
        names = r.json()["CheckpointLoaderSimple"]["input"]["required"]["ckpt_name"][0]
        if not names:
            raise ComfyError("ComfyUI has no checkpoints installed")
        self.checkpoint = next((n for n in names if "v1-5" in n or "v1_5" in n), names[0])
        return self.checkpoint

    def upload(self, image: bytes, name: str) -> str:
        r = requests.post(f"{self.url}/upload/image", files={"image": (name, image, "image/png")},
                          data={"overwrite": "true", "type": "input"}, timeout=60)
        r.raise_for_status()
        return r.json()["name"]

    def run_pass(self, image: bytes, prompt: str, denoise: float, seed: int, *, steps: int = 12, cfg: float = 9.0) -> bytes:
        g = copy.deepcopy(self.graph)
        self._node(g, "checkpoint")["inputs"]["ckpt_name"] = self.pick_checkpoint()
        self._node(g, "init_image")["inputs"]["image"] = self.upload(image, f"elton_{uuid.uuid4().hex[:8]}.png")
        self._node(g, "positive")["inputs"]["text"] = prompt
        s = self._node(g, "sampler")["inputs"]
        s.update(seed=seed, steps=steps, cfg=cfg, denoise=denoise)
        r = requests.post(f"{self.url}/prompt", json={"prompt": g, "client_id": self.client_id}, timeout=30)
        if r.status_code != 200:
            raise ComfyError(f"/prompt {r.status_code}: {r.text[:400]}")
        pid = r.json()["prompt_id"]
        end = time.monotonic() + self.timeout
        while time.monotonic() < end:
            h = requests.get(f"{self.url}/history/{pid}", timeout=30).json().get(pid)
            if h:
                if h.get("status", {}).get("status_str") == "error":
                    raise ComfyError(f"ComfyUI reported an error: {json.dumps(h['status'])[:400]}")
                imgs = next((o["images"] for o in h.get("outputs", {}).values() if o.get("images")), None)
                if imgs:
                    i = imgs[0]
                    v = requests.get(f"{self.url}/view", params={"filename": i["filename"], "subfolder": i.get("subfolder", ""), "type": i.get("type", "temp")}, timeout=60)
                    v.raise_for_status()
                    return v.content
            time.sleep(0.5)
        raise ComfyError("timed out waiting for ComfyUI")

    def free(self) -> None:
        """Unload checkpoint + free VRAM (8 GB rule)."""
        requests.post(f"{self.url}/free", json={"unload_models": True, "free_memory": True}, timeout=30).raise_for_status()

    def check(self) -> str:
        return self.pick_checkpoint()


def png(img: Image.Image) -> bytes:
    b = io.BytesIO(); img.save(b, "PNG"); return b.getvalue()


def hallucinate(comfy: Comfy, base: Image.Image, stream: str, seed: int, *, from_scratch: bool, size: int, log=lambda m: None) -> Image.Image:
    """Run the chunked passes. Each pass feeds its output into the next, so the picture drifts/melts along the stream."""
    base = base.convert("RGB").resize(fit_size(*base.size, size), Image.Resampling.LANCZOS)
    cur = png(base)
    plan = plan_passes(stream, from_scratch=from_scratch)
    for i, (chunk, den) in enumerate(plan):
        t = time.monotonic()
        cur = comfy.run_pass(cur, chunk, den, seed + i)
        log(f"pass {i + 1}/{len(plan)} denoise {den} {time.monotonic() - t:.1f}s")
    return Image.open(io.BytesIO(cur)).convert("RGB")
