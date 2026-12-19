import io
from pathlib import Path

import pytest
from PIL import Image

from elton_worker import mind as mindmod
from elton_worker.comfy import Comfy, ComfyError, fit_size, plan_passes
from elton_worker.config import Config
from elton_worker.ollama import Ollama
from elton_worker.real import MAX_CHARS, RealPipeline, clean_stream
from tests.fakes import STREAM_TEXT, FakeComfy, FakeOllama


def jpeg(w=400, h=300):
    b = io.BytesIO(); Image.new("RGB", (w, h), "#c84").save(b, "JPEG"); return b.getvalue()


@pytest.fixture()
def rig(tmp_path):
    o = FakeOllama(); c = FakeComfy(o)
    cfg = Config(server_url="x", token="t", poll_seconds=1, heartbeat_seconds=60, ollama_url=o.url, comfy_url=c.url,
                 mind_path=str(tmp_path / "mind.md"), comfy_size=640, webcam_sources="/nonexistent-sources.yaml", voice_stage="off")
    o.events = c.events = o.events          # one shared, ordered event log
    yield o, c, cfg
    o.close(); c.close()


# ---- pure helpers ----
def test_plan_passes_chunks_and_denoise():
    words = " ".join(f"w{i}" for i in range(400))                   # 400 words -> 7 chunks -> capped at 6 passes
    plan = plan_passes(words)
    assert len(plan) == 6 and plan[0][1] == pytest.approx(0.35) and plan[-1][1] == pytest.approx(0.6)
    assert [d for _, d in plan] == sorted(d for _, d in plan)
    assert plan[0][0].startswith("w0 ") and len(plan[0][0].split()) == 60 and "w399" in plan[-1][0]   # spread across whole stream
    assert len(plan_passes("short")) == 3                             # at least 3 passes even for tiny text
    assert plan_passes("a b c", from_scratch=True)[0][1] == 0.92

def test_fit_size_multiples_of_8():
    for w, h in [(1000, 333), (333, 1000), (640, 640), (17, 900)]:
        fw, fh = fit_size(w, h, 640)
        assert fw % 8 == 0 and fh % 8 == 0 and max(fw, fh) <= 640

def test_clean_stream():
    t = clean_stream("**Title**\n\n\"the river\" " + "word. " * 400)
    assert len(t) <= MAX_CHARS and "*" not in t and '"' not in t and "\n" not in t and t.endswith(".")

def test_mind_roundtrip_and_pruning(tmp_path):
    m = mindmod.Mind()
    for i in range(45): m.add(f"thought {i}")
    m.add("x", "calm", ["a", "b"])                         # too few obsessions: ignored
    assert len(m.thoughts) == 30 and m.thoughts[-1] == "x" and len(m.obsessions) == 3
    m.add("y", "wired", ["a", "b", "c", "d", "e", "f", "g"])
    assert m.obsessions == list("abcde") and m.mood == "wired"
    p = tmp_path / "sub" / "mind.md"
    mindmod.save(m, p)
    back = mindmod.load(p)
    assert (back.mood, back.obsessions, back.thoughts) == (m.mood, m.obsessions, m.thoughts)
    assert mindmod.load(tmp_path / "missing.md").thoughts == []          # fresh start


# ---- pipeline against fakes ----
def test_full_pipeline_order_vram_and_outputs(rig):
    o, c, cfg = rig
    res = RealPipeline(cfg).run(7, "image", jpeg())
    ev = [e for e in o.events if e[0] != "ollama.generate" or True]
    kinds = [e[:2] if e[0] != "comfy.pass" else ("comfy.pass",) for e in ev]
    # vision model used and unloaded, then text model (stream + mind update) and unloaded, THEN comfy passes, then free
    assert kinds[0] == ("ollama.generate", "minicpm-v") and kinds[1] == ("ollama.unload", "minicpm-v")
    assert ("ollama.generate", "qwen2.5:7b") in kinds and ("ollama.unload", "qwen2.5:7b") in kinds
    first_pass = kinds.index(("comfy.pass",))
    assert kinds.index(("ollama.unload", "qwen2.5:7b")) < first_pass and kinds[-1] == ("comfy.free",)
    assert all(p["ollama_resident"] == [] for p in c.passes), "Ollama model still in VRAM during a ComfyUI pass"
    assert 3 <= len(c.passes) <= 6 and c.passes[0]["ckpt"] == "v1-5-pruned-emaonly.safetensors"
    assert [p["denoise"] for p in c.passes] == sorted(p["denoise"] for p in c.passes)
    assert all(p["steps"] <= 16 and p["cfg"] >= 8 for p in c.passes)            # low steps, high CFG
    assert 400 <= len(res.stream) <= MAX_CHARS and res.description.startswith("A person")
    img = Image.open(io.BytesIO(res.jpeg)); assert max(img.size) <= 768 and img.format == "JPEG"
    assert set(res.timings) == {"describe", "stream", "manipulate"}

def test_mind_updated_between_jobs_and_fed_into_prompt(rig):
    o, c, cfg = rig
    p = RealPipeline(cfg)
    p.run(1, "image", jpeg())
    m = mindmod.load(cfg.mind_path)
    assert m.thoughts == ["a ferryman counts windows"] and m.mood == "tidal, tender" and "rivers in corridors" in m.obsessions
    p.run(2, "image", jpeg())
    stream_prompts = [d["prompt"] for d in o.calls if "BACKGROUND MOOD" in d["prompt"]]
    assert "a ferryman counts windows" in stream_prompts[1] and "never a real identity" in stream_prompts[1] and "NEW names" in stream_prompts[1]
    assert "never name them" in [d["prompt"] for d in o.calls if d.get("images")][0]

def test_webcam_fallback_invent_has_no_image_input_and_starts_from_scratch(rig):
    o, c, cfg = rig
    from dataclasses import replace
    res = RealPipeline(replace(cfg, webcam_sources="/nonexistent.yaml", webcam_fallback_invent=True)).run(3, "webcam", None)
    assert not any(d.get("images") for d in o.calls)                 # no vision call at all: nothing to look at
    assert c.passes[0]["denoise"] == 0.92 and len(res.stream) > 400

def test_bad_mind_json_falls_back_without_failing(rig):
    o, c, cfg = rig
    o.mind_json = False
    RealPipeline(cfg).run(1, "image", jpeg())
    assert len(mindmod.load(cfg.mind_path).thoughts) == 1

def test_short_stream_is_retried_once(rig):
    o, c, cfg = rig
    o.short_first = True
    res = RealPipeline(cfg).run(1, "image", jpeg())
    assert o.stream_calls == 2 and len(res.stream) > 400

def test_comfy_failure_still_frees_vram_and_keeps_text_memory(rig):
    o, c, cfg = rig
    c.fail_on = 2
    with pytest.raises(ComfyError):
        RealPipeline(cfg).run(1, "image", jpeg())
    assert ("comfy.free",) in o.events
    assert len(mindmod.load(cfg.mind_path).thoughts) == 1            # text stage had completed; its memory is kept

def test_image_stage_fake_skips_comfy(rig):
    o, c, cfg = rig
    from dataclasses import replace
    res = RealPipeline(replace(cfg, image_stage="fake")).run(1, "image", jpeg())
    assert c.passes == [] and res.jpeg[:2] == b"\xff\xd8"

def test_ollama_wait_unloaded_raises_if_stuck(rig):
    o, c, cfg = rig
    o.loaded.add("zombie")
    with pytest.raises(Exception, match="still resident"):
        Ollama(o.url).wait_unloaded(timeout=1)


def test_stream_limited_to_700_and_translated_only_when_not_english(rig):
    o, c, cfg = rig
    from dataclasses import replace
    res = RealPipeline(cfg).run(1, "image", jpeg())
    assert len(res.stream) <= 700 and res.translation is None            # English: nothing to translate
    res = RealPipeline(replace(cfg, language="Spanish")).run(2, "image", jpeg())
    assert len(res.stream) <= 700 and res.translation
    assert any("Translate this text into plain, natural English" in d["prompt"] for d in o.calls)
