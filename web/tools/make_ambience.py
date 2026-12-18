"""Builds the ambience loops in web/public/ambience/ from long source recordings (not in the repo: media/*.mp3).
Usage: python web/tools/make_ambience.py   (needs ffmpeg, numpy, soundfile)
Each loop: the most stationary window of the source (no passing events), mono, RMS-normalised, seamless crossfaded loop, MP3."""
import subprocess, sys
from pathlib import Path
import numpy as np, soundfile as sf

def write_mp3(path, x):
    """MP3 (decodes in every browser, unlike Ogg in some Safari versions). Mono, VBR ~96 kbps."""
    x = np.clip(x, -1, 1).astype("<f4").tobytes()
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "-", "-c:a", "libmp3lame", "-q:a", "5", str(path)], input=x, check=True)


def write_ogg(path, x):
    """Chunked: a single huge sf.write() segfaults libsndfile's Vorbis encoder here."""
    x = np.ascontiguousarray(np.clip(x, -1, 1), dtype=np.float64)
    with sf.SoundFile(path, "w", SR, 1, format="OGG", subtype="VORBIS") as f:
        for i in range(0, len(x), 16000):
            f.write(x[i:i + 16000])

SRC, OUT = Path(__file__).resolve().parents[2] / "media", Path(__file__).resolve().parents[1] / "public" / "ambience"
SR, TARGET_RMS, XFADE = 32000, 0.05, 3.0
JOBS = {   # name: (source file, loop seconds, search range in the source (s))
    "street": ("aatreya_v-busy-street-ambience-195884.mp3", 75, (120, 1600)),
    "city": ("cliffordjohnson-city-above-far-ambience-car-479129.mp3", 60, (5, 170)),
    "rain": ("liecio-light-rain-109591.mp3", 50, (3, 50)),
}

def decode(path, start, dur):
    out = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(start), "-t", str(dur), "-i", str(path), "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(out, dtype="<f4").copy()

def stationary_start(path, length, lo, hi):
    """Pick the window whose per-second loudness varies least (no horn, no door slam, no voice close to the mic)."""
    best, best_start = 1e9, lo
    for s in range(lo, hi - length, max(5, (hi - lo - length) // 40 or 5)):
        x = decode(path, s, length)
        r = np.sqrt((x[: len(x) // SR * SR].reshape(-1, SR) ** 2).mean(1)) + 1e-6
        score = r.max() / np.median(r) + np.std(np.log(r))
        if score < best: best, best_start = score, s
    return best_start, best

for name, (f, length, (lo, hi)) in JOBS.items():
    path = SRC / f
    start, score = stationary_start(path, length, lo, hi)
    raw = decode(path, start, length + XFADE)
    n, k = int(length * SR), int(XFADE * SR)
    a = np.linspace(0, 1, k, dtype=np.float32)
    loop = raw[:n].copy()
    loop[:k] = raw[:k] * a + raw[n:n + k] * (1 - a)               # end of the loop continues seamlessly into its start
    loop = loop - loop.mean()
    loop *= TARGET_RMS / (np.sqrt((loop ** 2).mean()) + 1e-9)
    OUT.mkdir(parents=True, exist_ok=True)
    write_mp3(OUT / f"{name}.mp3", loop)
    print(f"{name}: from {start}s, stationarity {score:.2f}, {(OUT / f'{name}.mp3').stat().st_size // 1024} KB")

# the mechanical gears (13.8 s) are played now and then, not looped: trim silence, normalise, fade the ends
g = decode(SRC / "dragon-studio-ancient-mechanical-gears-487670.mp3", 0, 30)
g = g[: np.max(np.nonzero(np.abs(g) > 0.003)) + 1] if np.any(np.abs(g) > 0.003) else g
g *= TARGET_RMS / (np.sqrt((g ** 2).mean()) + 1e-9)
fade = int(0.8 * SR); g[:fade] *= np.linspace(0, 1, fade); g[-fade:] *= np.linspace(1, 0, fade)
write_mp3(OUT / "gears.mp3", g)
print(f"gears: {len(g) / SR:.1f}s, {(OUT / 'gears.mp3').stat().st_size // 1024} KB")
