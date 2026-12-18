"""Real pipeline: describe (vision) -> stream (text) -> manipulate (ComfyUI). One model in VRAM at a time."""
import io
import json
import logging
import random
import re
import time

from PIL import Image

from . import mind as mindmod
from .comfy import Comfy, hallucinate
from .config import Config
from .fake import _hallucinate, _noise_base
from .ollama import Ollama
from .pipeline import Result

log = logging.getLogger("elton.worker")

MIN_CHARS, MAX_CHARS = 600, 1500

DESCRIBE_PROMPT = (
    "Describe this image plainly and concretely in 4 to 6 sentences: what is in it, who or what is shown "
    "(people only as anonymous figures: apparent age range, clothing, posture, expression; never name them or guess who "
    "they are), where it seems to be, the time of day, and the overall mood. If you are unsure, guess. Guesses are fine."
)
INVENT_PROMPT = (
    "Invent a vivid, slightly strange everyday scene as if seen through a window or a street camera: place, weather, "
    "light, two or three anonymous people doing something small. 4 to 6 sentences, plain description, no names."
)
STREAM_SYSTEM = (
    "You are a strange, tender, half-human half-machine mind that cannot stop narrating whatever it sees. "
    "You write streams of consciousness. Everything you write is invented fiction."
)
STREAM_USER = """BACKGROUND MOOD (only a faint colouring, never the subject)
{mind}

THE PICTURE IN FRONT OF YOU NOW (this is the subject)
{description}

Write a stream of consciousness in {language}: ONE block of prose, between 700 and 1200 characters. No title, no lists, no quotation marks, no commentary about the task.
It must start from what is really in the picture above and stay with its people, objects and place. Include: what is seen; the invented inner thoughts of the people or things in it; invented names, identities and backstories for them (pure fiction, never a real identity), choosing NEW names every time and never reusing a name from the background; drift and free association; fragments, interrupted sentences, repeated words. Touch at most ONE of the recurring obsessions, briefly, as an aside."""
MIND_UPDATE = """Here is a thought you just wrote:
{stream}

Current obsessions: {obsessions}
Return JSON only: {{"summary": "<one line, max 25 words, what this thought was about; NO character names>", "mood": "<2-4 words>", "obsessions": ["<3 to 5 abstract recurring images or feelings, e.g. 'doors that open onto weather'; NEVER names of characters or places; keep old ones that still fit>"]}}"""


def clean_stream(text: str) -> str:
    """One plain block, no markdown/quotes, cut at a sentence end below MAX_CHARS."""
    t = re.sub(r"[*_#>`]+", "", text).replace("\u201c", "").replace("\u201d", "").replace('"', "").strip()
    t = re.sub(r"\s*\n+\s*", " ", t)
    if len(t) > MAX_CHARS:
        cut = t[:MAX_CHARS]
        end = max(cut.rfind(". "), cut.rfind("… "), cut.rfind("? "), cut.rfind("! "), cut.rfind("; "))
        t = cut[:end + 1] if end > MIN_CHARS else cut.rsplit(" ", 1)[0] + "…"
    return t


def prep_for_vision(raw: bytes, max_side: int = 1024) -> bytes:
    img = Image.open(io.BytesIO(raw)).convert("RGB")
    img.thumbnail((max_side, max_side))
    b = io.BytesIO(); img.save(b, "JPEG", quality=90); return b.getvalue()


class RealPipeline:
    def __init__(self, cfg: Config):
        self.cfg = cfg
        self.ollama = Ollama(cfg.ollama_url)
        self.comfy = Comfy(cfg.comfy_url, cfg.comfy_checkpoint) if cfg.image_stage == "comfy" else None

    # ---- stages -------------------------------------------------------------------------------
    def describe(self, raw: bytes | None) -> str:
        m = self.cfg.vision_model
        try:
            if raw is None:   # webcam job: no frame in this phase. Phase 7 replaces this with a frame description.
                return self.ollama.generate(self.cfg.text_model, INVENT_PROMPT, options={"temperature": 1.0, "num_predict": 300}).strip()
            return self.ollama.generate(m, DESCRIBE_PROMPT, images=[prep_for_vision(raw)],
                                        options={"temperature": 0.6, "num_predict": 350}).strip()
        finally:
            self._unload(m if raw is not None else self.cfg.text_model)

    def stream(self, description: str, mind: mindmod.Mind) -> str:
        user = STREAM_USER.format(mind=mind.render(), description=description, language=self.cfg.language)
        opts = {"temperature": 1.1, "top_p": 0.95, "repeat_penalty": 1.12, "num_predict": 520, "num_ctx": 4096}
        text = clean_stream(self.ollama.generate(self.cfg.text_model, user, system=STREAM_SYSTEM, options=opts))
        if len(text) < MIN_CHARS // 2:     # model gave up early: one more try
            log.warning("stream too short (%d chars), retrying once", len(text))
            text = clean_stream(self.ollama.generate(self.cfg.text_model, user, system=STREAM_SYSTEM, options=opts))
        if not text:
            raise RuntimeError("text model returned an empty stream")
        return text

    def remember(self, stream: str, mind: mindmod.Mind) -> None:
        summary, mood, obs = stream[:120].rsplit(" ", 1)[0] + "…", None, None        # fallback if the model won't give JSON
        try:
            raw = self.ollama.generate(self.cfg.text_model, MIND_UPDATE.format(stream=stream, obsessions="; ".join(mind.obsessions)),
                                       options={"temperature": 0.4, "num_predict": 200}, json_mode=True)
            d = json.loads(raw)
            summary, mood, obs = str(d.get("summary") or summary), d.get("mood"), d.get("obsessions")
            if not isinstance(obs, list):
                obs = None
        except Exception as e:      # memory is nice-to-have; never fail a job over it
            log.warning("mind update fell back to a truncated summary: %s", e)
        mind.add(summary, mood, obs)

    def manipulate(self, kind: str, raw: bytes | None, stream: str, seed: int) -> Image.Image:
        if raw is not None:
            base = Image.open(io.BytesIO(raw)).convert("RGB")
        else:     # webcam item: the image model never sees a camera frame, only neutral noise + the text
            base = _noise_base(random.Random(seed), (self.cfg.comfy_size, int(self.cfg.comfy_size * 0.75)))
        if self.comfy is None:
            return _hallucinate(base, random.Random(seed))        # IMAGE_STAGE=fake
        try:
            return hallucinate(self.comfy, base, stream, seed, from_scratch=raw is None, size=self.cfg.comfy_size, log=log.info)
        finally:
            self._free_comfy()

    # ---- VRAM discipline ----------------------------------------------------------------------
    def _unload(self, model: str) -> None:
        try:
            self.ollama.unload(model)
        finally:
            self.ollama.wait_unloaded()

    def _free_comfy(self) -> None:
        try:
            self.comfy.free()
        except Exception as e:
            log.warning("ComfyUI /free failed: %s", e)

    # ---- entry point --------------------------------------------------------------------------
    def run(self, job_id: int, kind: str, raw: bytes | None) -> Result:
        T: dict[str, float] = {}
        t = time.monotonic()

        def mark(name: str):
            nonlocal t
            T[name] = round(time.monotonic() - t, 1); t = time.monotonic()
            log.info("job %s stage %-10s %6.1fs", job_id, name, T[name])

        self.ollama.wait_unloaded()                         # start from an empty GPU
        description = self.describe(raw if kind == "image" else None); mark("describe")
        mind = mindmod.load(self.cfg.mind_path)
        try:
            stream = self.stream(description, mind)
            self.remember(stream, mind)
        finally:
            self._unload(self.cfg.text_model)
        mark("stream")
        mindmod.save(mind, self.cfg.mind_path)              # only after the whole text stage succeeded
        img = self.manipulate(kind, raw if kind == "image" else None, stream, job_id * 1000)
        mark("manipulate")
        img.thumbnail((768, 768), Image.Resampling.LANCZOS)
        buf = io.BytesIO(); img.save(buf, "JPEG", quality=85)
        return Result(description, stream, buf.getvalue(), T)
