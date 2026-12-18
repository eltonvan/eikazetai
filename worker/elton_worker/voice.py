"""Voice stage: story text -> whispered speech (mono OGG Vorbis).

Piper (neural TTS, CPU only) speaks the text; a noise vocoder then turns the speech into a whisper: keep the
spectral envelope (what makes the words intelligible), throw away the pitch and replace the voiced excitation with
noise. The formant scale makes the same voice read as masculine (<1), feminine (1) or childlike (>1).
Everything tunable by ear is a named constant at the top.
"""
import io
import logging
import random
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import yaml

log = logging.getLogger("elton.worker")

FORMANT = {"masc": 0.92, "fem": 1.0, "child": 1.25}   # spectral-envelope stretch
N_FFT, HOP = 1024, 256
ENV_MODE = "cepstral"          # cepstral: smooth LOG-spectral envelope (keeps vowel colour, so it sounds like a voice); box: the old linear box smoothing (flatter, hissier)
CEPSTRUM_LIFTER = 40           # cepstral coefficients kept: above the pitch period (removes harmonics), below the formant detail
FORMANT_SHARPEN = 1.15         # >1 deepens the contrast between formant peaks and valleys; <1 flattens toward hiss
GATE_DB = -52                  # frames this far below the loudest are silenced (no noise in pauses)
ENV_SMOOTH_HZ = 260            # frequency smoothing width: wider than the harmonic spacing (removes pitch), narrower than formants
BREATH = 0.0                   # constant breath floor (fraction of peak envelope). 0 = true silence between words (a floor reads as hiss)
LOWPASS_HZ = 5200              # whispers carry their meaning below ~5 kHz; above that the noise excitation only sounds like white hiss
LOWPASS_WIDTH_HZ = 1400        # how gently it rolls off
TIME_SMOOTH = 3                # frames of smoothing of the envelope over time: removes the crackle of frame-by-frame noise
TARGET_RMS = 0.06              # quiet by design; the web player sets the final level
SENTENCE_GAP_S = 0.35
MAX_SECONDS = 150              # a runaway story must not make a huge file


@dataclass(frozen=True)
class Persona:
    id: str
    kind: str
    language: str
    lang: str
    piper: str
    licence: str
    enabled: bool = True


def load_personas(path: str | Path) -> list[Persona]:
    data = yaml.safe_load(Path(path).read_text(encoding="utf-8")) or {}
    out = []
    for p in data.get("personas", []):
        if p["kind"] not in FORMANT:
            raise ValueError(f"persona {p.get('id')}: unknown kind {p['kind']!r}")
        out.append(Persona(p["id"], p["kind"], p["language"], p["lang"], p["piper"], str(p.get("licence", "")), bool(p.get("enabled", True))))
    return out


def available(personas: list[Persona], voices_dir: str | Path) -> list[Persona]:
    d = Path(voices_dir)
    return [p for p in personas if p.enabled and (d / f"{p.piper}.onnx").is_file()]


def pick(personas: list[Persona], job_id: int) -> Persona | None:
    return random.Random(job_id * 7919 + 13).choice(personas) if personas else None


# ---- DSP ----------------------------------------------------------------------------------------------
def _frames(x: np.ndarray) -> np.ndarray:
    x = np.pad(x, (N_FFT // 2, N_FFT // 2))
    n = 1 + (len(x) - N_FFT) // HOP
    idx = np.arange(N_FFT)[None, :] + HOP * np.arange(n)[:, None]
    return x[idx]


def whisperize(x: np.ndarray, sr: int, kind: str, seed: int = 0) -> np.ndarray:
    """Float mono speech in -> whispered float mono out (same length)."""
    x = np.asarray(x, dtype=np.float32)
    if x.size < N_FFT:
        x = np.pad(x, (0, N_FFT - x.size))
    n_in = x.size
    win = np.hanning(N_FFT).astype(np.float32)
    spec = np.fft.rfft(_frames(x) * win, axis=1)
    mag = np.abs(spec)
    if ENV_MODE == "cepstral":
        c = np.fft.irfft(np.log(mag + 1e-5), axis=1)
        c[:, CEPSTRUM_LIFTER:-CEPSTRUM_LIFTER] = 0.0                      # keep only the slow spectral shape
        env = np.exp(np.fft.rfft(c, axis=1).real) ** FORMANT_SHARPEN
    else:
        width = max(3, int(round(ENV_SMOOTH_HZ / (sr / N_FFT))))
        k = np.ones(width, dtype=np.float32) / width
        env = np.apply_along_axis(lambda r: np.convolve(r, k, mode="same"), 1, mag)
    frame_e = np.sqrt((mag ** 2).sum(1))                                   # gate by the ORIGINAL frame energy
    env = env * (frame_e > frame_e.max() * 10 ** (GATE_DB / 20))[:, None]
    env = env / (np.sqrt((env ** 2).sum(1, keepdims=True)) + 1e-9) * frame_e[:, None] if ENV_MODE == "cepstral" else env   # envelope shape from the cepstrum, level from the speech
    if TIME_SMOOTH > 1:
        kt = np.ones(TIME_SMOOTH, dtype=np.float32) / TIME_SMOOTH
        env = np.apply_along_axis(lambda c: np.convolve(c, kt, mode="same"), 0, env)
    scale = FORMANT[kind]
    if scale != 1.0:                                   # env'(f) = env(f / scale): formants move up for scale > 1
        bins = np.arange(env.shape[1])
        env = np.stack([np.interp(bins / scale, bins, r, right=0.0) for r in env])
    hz = np.arange(env.shape[1]) * sr / N_FFT
    env = env * np.clip((LOWPASS_HZ + LOWPASS_WIDTH_HZ - hz) / LOWPASS_WIDTH_HZ, 0.0, 1.0)     # gentle low-pass
    rng = np.random.default_rng(seed)
    noise = rng.standard_normal((env.shape[0], N_FFT // 2 + 1)) + 1j * rng.standard_normal((env.shape[0], N_FFT // 2 + 1))
    noise /= np.abs(noise)                             # unit-magnitude random phase
    out_spec = (env + BREATH * env.max()) * noise
    frames = np.fft.irfft(out_spec, n=N_FFT, axis=1) * win
    y = np.zeros(HOP * (frames.shape[0] - 1) + N_FFT, dtype=np.float32)
    for i, f in enumerate(frames):                     # overlap-add
        y[i * HOP:i * HOP + N_FFT] += f
    y = y[N_FFT // 2:N_FFT // 2 + n_in]
    rms = float(np.sqrt(np.mean(y ** 2))) or 1.0
    y = y * (TARGET_RMS / rms)
    return np.clip(y, -1.0, 1.0).astype(np.float32)


def encode_ogg(x: np.ndarray, sr: int) -> bytes:
    import soundfile as sf
    b = io.BytesIO()
    sf.write(b, x, sr, format="OGG", subtype="VORBIS")
    return b.getvalue()


# ---- engines ------------------------------------------------------------------------------------------
class PiperEngine:
    """Speaks text with a Piper model. Models are loaded lazily and only the last one is kept (RAM)."""

    def __init__(self, voices_dir: str | Path):
        self.dir = Path(voices_dir)
        self._name: str | None = None
        self._voice = None

    def speak(self, text: str, model: str) -> tuple[np.ndarray, int]:
        if self._name != model:
            try:
                from piper import PiperVoice
            except ImportError as e:
                raise RuntimeError("piper-tts is not installed (pip install piper-tts)") from e
            self._voice, self._name = PiperVoice.load(str(self.dir / f"{model}.onnx")), model
        parts, sr, gap = [], 22050, None
        for ch in self._voice.synthesize(text):
            sr = ch.sample_rate
            gap = gap if gap is not None else np.zeros(int(sr * SENTENCE_GAP_S), dtype=np.float32)
            parts += [ch.audio_float_array, gap]
            if sum(len(p) for p in parts) > MAX_SECONDS * sr:
                break
        if not parts:
            raise RuntimeError("TTS produced no audio")
        return np.concatenate(parts).astype(np.float32), sr


class FakeEngine:
    """Tests / --fake: a syllable-like buzz, ~13 chars per second. No models, no extra dependencies beyond numpy."""

    def speak(self, text: str, model: str) -> tuple[np.ndarray, int]:
        sr = 16000
        t = np.arange(int(sr * max(1.0, len(text) / 13))) / sr
        f0 = 110 + 40 * (hash(model) % 5)
        x = np.sign(np.sin(2 * np.pi * f0 * t)) * 0.3 * (0.5 + 0.5 * np.sin(2 * np.pi * 4 * t))
        return x.astype(np.float32), sr


def render(engine, text: str, persona: Persona, seed: int = 0) -> bytes:
    x, sr = engine.speak(text, persona.piper)
    return encode_ogg(whisperize(x, sr, persona.kind, seed), sr)
