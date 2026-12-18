import io
from dataclasses import replace

import numpy as np
import pytest
import soundfile as sf

from elton_worker import voice as V
from elton_worker.real import RealPipeline
from tests.test_real import jpeg, rig  # noqa: F401  (rig fixture)


def speechlike(sr=16000, secs=2.0, f0=120):
    t = np.arange(int(sr * secs)) / sr
    x = sum(np.sin(2 * np.pi * f0 * k * t) / k for k in range(1, 20)) * (0.5 + 0.5 * np.sin(2 * np.pi * 3 * t))
    return (x / np.abs(x).max() * 0.5).astype(np.float32), sr


def strongest_period_correlation(y, sr):
    """Max normalised autocorrelation over lags for 70-400 Hz: high for pitched sound, low for noise."""
    y = y[: sr] - y[: sr].mean()
    ac = np.correlate(y, y, "full")[len(y) - 1:]
    ac /= ac[0]
    return float(ac[sr // 400: sr // 70].max())


def rolloff(y, sr, frac=0.85):
    """Frequency below which `frac` of the energy lies."""
    e = np.abs(np.fft.rfft(y * np.hanning(len(y)))) ** 2
    return float(np.fft.rfftfreq(len(y), 1 / sr)[np.searchsorted(np.cumsum(e) / e.sum(), frac)])


def test_whisper_has_no_pitch_and_fixed_level_and_length():
    x, sr = speechlike()
    assert strongest_period_correlation(x, sr) > 0.8
    y = V.whisperize(x, sr, "fem")
    assert len(y) == len(x) and y.dtype == np.float32
    assert strongest_period_correlation(y, sr) < 0.3
    assert np.sqrt(np.mean(y ** 2)) == pytest.approx(V.TARGET_RMS, rel=0.05)
    assert np.abs(y).max() <= 1.0


def test_formant_scale_orders_masc_fem_child():
    x, sr = speechlike()
    c = {k: rolloff(V.whisperize(x, sr, k), sr) for k in V.FORMANT}
    assert c["masc"] < c["fem"] < c["child"]


def test_tiny_and_silent_input_do_not_crash():
    for x in (np.zeros(10, np.float32), np.zeros(5000, np.float32)):
        assert np.isfinite(V.whisperize(x, 16000, "masc")).all()


def test_ogg_roundtrip():
    x, sr = speechlike()
    data = V.encode_ogg(V.whisperize(x, sr, "masc"), sr)
    assert data[:4] == b"OggS"
    back, sr2 = sf.read(io.BytesIO(data))
    assert sr2 == sr and abs(len(back) - len(x)) < 2000


def test_shipped_voices_yaml_is_valid_and_licensed():
    ps = V.load_personas("voices.yaml")
    assert {p.kind for p in ps} >= {"masc", "fem", "child"}
    assert all(p.licence and p.lang and p.piper for p in ps)
    assert all(not p.enabled for p in ps if "non-commercial" in p.licence)     # never ship NC voices enabled


def test_available_skips_missing_models_and_pick_is_deterministic(tmp_path):
    ps = V.load_personas("voices.yaml")
    assert V.available(ps, tmp_path) == []
    (tmp_path / f"{ps[0].piper}.onnx").write_bytes(b"x")
    assert [p.id for p in V.available(ps, tmp_path)] == [p.id for p in ps if p.piper == ps[0].piper and p.enabled]
    ready = [p for p in ps if p.enabled]
    assert V.pick(ready, 5) == V.pick(ready, 5) and V.pick([], 5) is None
    assert len({V.pick(ready, i).id for i in range(60)}) > 1


def test_pipeline_voice_language_follows_persona(rig):  # noqa: F811
    o, c, cfg = rig
    res = RealPipeline(replace(cfg, voice_stage="fake", image_stage="fake", voices_file="voices.yaml")).run(3, "image", jpeg())
    assert res.audio and res.audio[:4] == b"OggS" and res.lang and res.voice
    persona = next(p for p in V.load_personas("voices.yaml") if p.id == res.voice)
    assert any(f"stream of consciousness in {persona.language}" in d["prompt"] for d in o.calls)


def test_voice_failure_never_fails_the_item(rig):  # noqa: F811
    o, c, cfg = rig
    p = RealPipeline(replace(cfg, voice_stage="fake", image_stage="fake"))
    p.tts = type("Boom", (), {"speak": lambda self, *a: (_ for _ in ()).throw(RuntimeError("tts exploded"))})()
    res = p.run(1, "image", jpeg())
    assert res.audio is None and res.lang is None and res.stream


def test_voice_off_gives_silent_item(rig):  # noqa: F811
    o, c, cfg = rig
    assert RealPipeline(replace(cfg, image_stage="fake")).run(1, "image", jpeg()).audio is None


def test_no_hiss_between_words_and_no_white_top_end():
    """A whisper must be silent in the pauses (no constant noise floor) and must not carry white hiss above ~6 kHz."""
    sr = 22050
    x, _ = speechlike(sr, 1.0)
    x = np.concatenate([x, np.zeros(sr), x]).astype(np.float32)           # word, pause, word
    y = V.whisperize(x, sr, "fem")
    rms = lambda a: float(np.sqrt(np.mean(a ** 2)))
    pause, speech = y[int(1.25 * sr):int(1.75 * sr)], y[int(0.2 * sr):int(0.8 * sr)]
    assert 20 * np.log10(rms(pause) / rms(speech) + 1e-9) < -35
    e = np.abs(np.fft.rfft(y * np.hanning(len(y)))) ** 2
    hz = np.fft.rfftfreq(len(y), 1 / sr)
    assert 10 * np.log10(e[hz > 7000].sum() / e.sum() + 1e-12) < -35
