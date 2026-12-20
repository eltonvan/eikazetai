"""Real pipeline: describe (vision) -> stream (text) -> manipulate (ComfyUI). One model in VRAM at a time."""
import io
import json
import logging
import random
import re
import time
from pathlib import Path

from PIL import Image

from . import mind as mindmod
from .comfy import Comfy, hallucinate
from .config import Config
from .fake import _hallucinate, _noise_base
from .ollama import Ollama
from .webcam import Frame, FrameSource, NoFrame, load_sources
from .pipeline import Result
from . import voice as voicemod

log = logging.getLogger("elton.worker")

MIN_CHARS, MAX_CHARS = 350, 700

DESCRIBE_PROMPT = (
    "Describe this image plainly and concretely in 4 to 6 sentences: what is in it, who or what is shown "
    "(people only as anonymous figures: apparent age range, clothing, posture, expression; never name them or guess who "
    "they are), where it seems to be, the time of day, and the overall mood. If you are unsure, guess. Guesses are fine."
)
WEBCAM_PROMPT = (
    "This is a still from a public {kind} camera in {place}. Describe plainly and concretely in 4 to 6 sentences what is "
    "visible: place, weather, light, time of day, the road or scene, and anything happening. Any people or vehicles are "
    "anonymous: never read out or transcribe licence plates, signs with personal names, or guess who anyone is. "
    "If you are unsure, guess. Guesses are fine. BUT if the picture is not a real scene and only shows a message or a "
    "placeholder (for example 'temporarily unavailable', 'no signal', 'camera offline', an error or a blank image), reply with "
    "exactly NO_SCENE and nothing else."
)
NO_SCENE = "NO_SCENE"
PLACEHOLDER_RE = re.compile(r"temporarily unavailable|image unavailable|not available|unavailable|no signal|camera (?:is )?offline|no image|out of service", re.I)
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

Write a stream of consciousness in {language}: ONE block of prose, between 450 and 700 characters (never more than 700). No title, no lists, no quotation marks, no commentary about the task.
It must start from what is really in the picture above and stay with its people, objects and place. Include: what is seen; the invented inner thoughts of the people or things in it; invented names, identities and backstories for them (pure fiction, never a real identity), choosing NEW names every time and never reusing a name from the background; drift and free association; fragments, interrupted sentences, repeated words. Touch at most ONE of the recurring obsessions, briefly, as an aside."""
TRANSLATE_PROMPT = """Translate this text into plain, natural English. Keep its fragments, repetitions and strangeness; do not explain, summarise or add anything. Return only the translation.

{text}"""
MIND_UPDATE = """Here is a thought you just wrote:
{stream}

Current obsessions: {obsessions}
Return JSON only: {{"summary": "<one line, max 25 words, what this thought was about; NO character names>", "mood": "<2-4 words>", "obsessions": ["<3 to 5 abstract recurring images or feelings, e.g. 'doors that open onto weather'; NEVER names of characters or places; keep old ones that still fit>"]}}"""


def is_placeholder(description: str) -> bool:
    d = description.strip()
    return d.upper().startswith(NO_SCENE) or bool(PLACEHOLDER_RE.search(d[:160]))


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
        self.frames = self._frame_source(cfg)
        self.personas = self._personas(cfg)
        self.tts = voicemod.PiperEngine(cfg.voices_dir) if cfg.voice_stage == "piper" else (voicemod.FakeEngine() if cfg.voice_stage == "fake" else None)

    @staticmethod
    def _frame_source(cfg: Config) -> FrameSource | None:
        path = Path(cfg.webcam_sources)
        if not path.is_file():
            return None
        fs = FrameSource(load_sources(path))
        for s in fs.sources:
            log.info("webcam source enabled: %s (terms: %s)", s.id, s.terms_url)
        return fs if fs.sources else None

    @staticmethod
    def _personas(cfg: Config) -> list[voicemod.Persona]:
        if cfg.voice_stage == "off" or not Path(cfg.voices_file).is_file():
            return []
        every = voicemod.load_personas(cfg.voices_file)
        ready = every if cfg.voice_stage == "fake" else voicemod.available(every, cfg.voices_dir)
        ready = [p for p in ready if p.enabled]
        for p in ready:
            log.info("voice persona: %s (%s, %s) licence: %s", p.id, p.kind, p.language, p.licence)
        if not ready:
            log.warning("no usable voice personas (models missing in %s?): items will be silent", cfg.voices_dir)
        return ready

    def speak(self, text: str, persona: voicemod.Persona, seed: int) -> bytes | None:
        """Non-fatal: a failed voice stage must never fail the item."""
        try:
            return voicemod.render(self.tts, text, persona, seed)
        except Exception as e:
            log.warning("voice stage failed (item will be silent): %s", e)
            return None

    # ---- stages -------------------------------------------------------------------------------
    def describe(self, raw: bytes | None, frame: Frame | None = None) -> str:
        """raw = owner photo; frame = webcam still (in memory, never persisted); neither = invent a scene (fallback only)."""
        if frame is not None:
            kind = frame.source.options.get("describe_as") or ("road weather" if frame.source.kind == "digitraffic" else "traffic")
            prompt = WEBCAM_PROMPT.format(kind=kind, place=frame.place)
            image = prep_for_vision(frame.data)
        else:
            prompt, image = DESCRIBE_PROMPT, (prep_for_vision(raw) if raw is not None else None)
        m = self.cfg.vision_model if image is not None else self.cfg.text_model
        try:
            if image is None:
                return self.ollama.generate(m, INVENT_PROMPT, options={"temperature": 1.0, "num_predict": 300}).strip()
            return self.ollama.generate(m, prompt, images=[image], options={"temperature": 0.6, "num_predict": 350}).strip()
        finally:
            self._unload(m)

    def stream(self, description: str, mind: mindmod.Mind, language: str | None = None) -> str:
        user = STREAM_USER.format(mind=mind.render(), description=description, language=language or self.cfg.language)
        opts = {"temperature": 1.1, "top_p": 0.95, "repeat_penalty": 1.12, "num_predict": 420, "num_ctx": 4096}
        text = clean_stream(self.ollama.generate(self.cfg.text_model, user, system=STREAM_SYSTEM, options=opts))
        if len(text) < MIN_CHARS // 2:     # model gave up early: one more try
            log.warning("stream too short (%d chars), retrying once", len(text))
            text = clean_stream(self.ollama.generate(self.cfg.text_model, user, system=STREAM_SYSTEM, options=opts))
        if not text:
            raise RuntimeError("text model returned an empty stream")
        return text

    def translate(self, text: str) -> str | None:
        """English rendering of a non-English stream. Non-fatal: the story is fine without it."""
        try:
            t = clean_stream(self.ollama.generate(self.cfg.text_model, TRANSLATE_PROMPT.format(text=text),
                                                  options={"temperature": 0.3, "num_predict": 520, "num_ctx": 4096}))
            return t[:1500] or None
        except Exception as e:
            log.warning("translation failed (story shown without it): %s", e)
            return None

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
        else:     # webcam item whose source is not published: the image model never sees the frame, only neutral noise + the text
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
        source_note = ""
        original = credit = None                            # webcam still to publish (only for sources with publish_frame)
        if kind == "image":
            description = self.describe(raw)
        elif self.frames is not None:
            for attempt in range(1, 5):                      # a camera that only says "temporarily unavailable" is skipped, not told
                frame = self.frames.grab()                   # in memory only; this local is the frame's only reference
                source_note = f" [webcam: {frame.source.id} / {frame.label}]"
                original = credit = None
                if frame.source.publish_frame:
                    original, credit = prep_for_vision(frame.data, 768), (frame.source.attribution or None)
                description = self.describe(None, frame)
                del frame
                if not is_placeholder(description):
                    break
                log.info("camera shows no real scene (placeholder/unavailable), trying another (%d/4)", attempt)
            else:
                raise NoFrame("cameras kept returning placeholder images")
        elif self.cfg.webcam_fallback_invent:
            description = self.describe(None)
        else:
            raise NoFrame("no allowed webcam sources (worker/sources.yaml): refusing to invent a camera scene")
        mark("describe")
        persona = voicemod.pick(self.personas, job_id) if self.tts else None
        mind = mindmod.load(self.cfg.mind_path)
        try:
            language = persona.language if persona else self.cfg.language
            stream = self.stream(description, mind, language)
            translation = self.translate(stream) if language.strip().lower() != "english" else None
            self.remember(stream, mind)
        finally:
            self._unload(self.cfg.text_model)
        mark("stream")
        mindmod.save(mind, self.cfg.mind_path)              # only after the whole text stage succeeded
        img = self.manipulate(kind, raw if kind == "image" else original, stream, job_id * 1000)
        mark("manipulate")
        img.thumbnail((768, 768), Image.Resampling.LANCZOS)
        buf = io.BytesIO(); img.save(buf, "JPEG", quality=85)
        audio = self.speak(stream, persona, job_id) if persona else None      # CPU only: no VRAM involved
        if persona:
            mark("voice")
        return Result(description + source_note, stream, buf.getvalue(), T,
                      audio=audio, lang=persona.lang if audio else None, voice=persona.id if audio else None,
                      translation=translation, original=original, credit=credit)   # camera label is audit info, not story material
