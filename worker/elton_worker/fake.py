"""--fake pipeline: no models. Deterministic by job id, so server+web can be tested end to end."""
import io
import random

from PIL import Image, ImageChops, ImageFilter, ImageOps

from . import voice as voicemod
from .pipeline import Result

WORDS = ("corridor river window kettle somebody counting twice remembers stairwell salt orange telephone "
         "harbour afterwards almost bicycle lantern forgetting breathing tide ledger umbrella hum").split()


def _stream(rng: random.Random, kind: str) -> str:
    sents = []
    for _ in range(rng.randint(8, 14)):
        sents.append(" ".join(rng.choice(WORDS) for _ in range(rng.randint(4, 10))).capitalize() + rng.choice([".", "…", ";", " —"]))
    head = "[fake stream, invented] " if kind == "image" else "[fake webcam stream, invented] "
    return head + " ".join(sents)


def _noise_base(rng: random.Random, size=(512, 512)) -> Image.Image:
    small = Image.effect_noise((16, 16), 80).convert("RGB")
    r, g, b = (ImageChops.offset(small, rng.randint(0, 15), rng.randint(0, 15)).split()[0] for _ in range(3))
    return Image.merge("RGB", (r, g, b)).resize(size, Image.Resampling.BICUBIC).filter(ImageFilter.GaussianBlur(6))


def _hallucinate(img: Image.Image, rng: random.Random) -> Image.Image:
    img = ImageOps.posterize(img, rng.choice([3, 4]))
    r, g, b = img.split()
    img = Image.merge("RGB", (ImageChops.offset(r, rng.randint(-9, 9), 0), g, ImageChops.offset(b, 0, rng.randint(-9, 9))))
    blur = img.filter(ImageFilter.GaussianBlur(rng.randint(3, 7)))
    return Image.blend(img, ImageOps.autocontrast(blur), 0.5).filter(ImageFilter.EDGE_ENHANCE)


class FakePipeline:
    def __init__(self, voices_file: str = "voices.yaml"):
        self.voices_file = voices_file

    def run(self, job_id: int, kind: str, raw: bytes | None) -> Result:
        rng = random.Random(job_id)
        original = credit = None
        if kind == "image" and raw is not None:
            src = Image.open(io.BytesIO(raw)).convert("RGB")
            src.thumbnail((768, 768))
            desc = f"[fake description] picture {src.width}x{src.height}"
            out = _hallucinate(src, rng)
        else:  # webcam: fake camera still = noise, published like a real source with publish_frame
            base = _noise_base(rng, rng.choice([(512, 384), (384, 512), (512, 512)]))
            ob = io.BytesIO(); base.save(ob, "JPEG", quality=85); original, credit = ob.getvalue(), "[fake camera]"
            out = _hallucinate(base, rng)
            desc = "[fake description] an invented street scene"
        buf = io.BytesIO()
        out.save(buf, "JPEG", quality=85)
        stream = _stream(rng, kind)
        audio = lang = voice = translation = None
        try:                                              # fake buzz through the real whisper chain + OGG encoder
            persona = voicemod.pick([p for p in voicemod.load_personas(self.voices_file) if p.enabled], job_id)
            if persona:
                audio, lang, voice = voicemod.render(voicemod.FakeEngine(), stream, persona, job_id), persona.lang, persona.id
                if not persona.lang.startswith("en"):
                    translation = "[fake translation] " + stream
        except Exception as e:
            print(f"fake voice skipped: {e}")
        return Result(desc, stream, buf.getvalue(), audio=audio, lang=lang, voice=voice, translation=translation,
                      original=original, credit=credit)
