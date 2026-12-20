import base64
import io
import os
import random
import subprocess
import sys
import textwrap
from dataclasses import replace
from pathlib import Path

import pytest
from PIL import Image, ImageStat

from elton_worker import webcam
from elton_worker.config import Config
from elton_worker.real import RealPipeline
from elton_worker.webcam import FrameSource, NoFrame, Source, load_sources
from tests.fakes import FakeCamera, FakeComfy, FakeOllama

ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture(autouse=True)
def no_politeness_sleep(monkeypatch):
    monkeypatch.setattr(webcam.time, "sleep", lambda s: None)


@pytest.fixture()
def cam():
    c = FakeCamera(); yield c; c.close()


def src(cam, id="fake-fi", allowed=True):
    return Source(id, "Fake FI", "FI", "digitraffic", allowed, "fake terms", "https://example.test/terms", "credit",
                  {"api_base": cam.url, "image_base": cam.url, "user_header": "test"})


# ---- sources.yaml ----
def test_real_sources_file_notes_terms_and_defaults():
    srcs = {s.id: s for s in load_sources(ROOT / "sources.yaml")}
    assert srcs["digitraffic-fi"].allowed and "CC" in srcs["digitraffic-fi"].terms and srcs["digitraffic-fi"].terms_url.startswith("https://")
    assert not srcs["sg-lta-traffic"].allowed                     # proposed only, awaiting owner approval
    assert all(s.terms and s.terms_url for s in srcs.values())

def test_source_without_terms_or_bool_allowed_is_an_error(tmp_path):
    p = tmp_path / "s.yaml"
    p.write_text("sources:\n  - {id: a, name: A, country: FI, kind: digitraffic, allowed: true, terms_url: https://x}\n")
    with pytest.raises(ValueError, match="terms"):
        load_sources(p)
    p.write_text("sources:\n  - {id: a, name: A, country: FI, kind: digitraffic, allowed: 'yes', terms: t, terms_url: https://x}\n")
    with pytest.raises(ValueError, match="allowed"):
        load_sources(p)


def test_caltrans_source_lists_in_service_cameras_only_from_its_own_host(cam):
    s = Source("ca", "CA", "US-CA", "caltrans", True, "t", "https://x", "c", {"base": cam.url, "districts": [7]})
    fs = FrameSource([s], rng=random.Random(1))
    cams = fs.cameras(s)
    assert [c[0] for c in cams] == [f"{cam.url}/img/G0001.jpg"] and "I-5" in cams[0][1]       # not out-of-service, not a foreign host
    f = fs.grab(attempts=3)
    assert f.data == cam.good and f.place == "California"
    assert any(p.startswith("/data/d7/cctv/cctvStatusD07.json") for p in cam.hits)


def test_real_sources_file_has_caltrans_with_terms():
    srcs = {s.id: s for s in load_sources(ROOT / "sources.yaml")}
    assert srcs["caltrans-cctv"].kind == "caltrans" and srcs["caltrans-cctv"].terms_url.startswith("https://")


# ---- frame source ----
def test_grab_skips_stale_dark_removed_and_unlisted(cam):
    fs = FrameSource([src(cam)], rng=random.Random(1))
    for _ in range(5):
        f = fs.grab(attempts=40)
        assert f.data == cam.good and "good" in f.label            # never the 6-hour-old or the night frame (a lit one exists)
    assert not any(p in ("/X0001.jpg", "/U0001.jpg") for p in cam.hits)

def test_only_dark_frame_available_is_accepted_as_last_resort(cam):
    cam.good = cam.dark
    fs = FrameSource([src(cam)], rng=random.Random(2))
    assert fs.grab(attempts=40).data == cam.dark

def test_disallowed_source_is_never_contacted(cam):
    off = FakeCamera()
    try:
        fs = FrameSource([src(cam), src(off, "off-source", allowed=False)], rng=random.Random(3))
        for _ in range(8):
            fs.grab(attempts=40)
        assert off.hits == [] and cam.hits
    finally:
        off.close()

def test_no_allowed_sources_raises(cam):
    with pytest.raises(NoFrame, match="no allowed"):
        FrameSource([src(cam, allowed=False)]).grab()
    assert cam.hits == []

def test_dead_camera_service_raises_cleanly():
    s = Source("dead", "d", "FI", "digitraffic", True, "t", "https://x", "", {"api_base": "http://127.0.0.1:1", "image_base": "http://127.0.0.1:1"})
    with pytest.raises(NoFrame):
        FrameSource([s]).grab(attempts=2)


# ---- pipeline wiring ----
def rig(tmp_path, cam, **over):
    o = FakeOllama(); c = FakeComfy(o)
    sources = tmp_path / "sources.yaml"
    sources.write_text(textwrap.dedent(f"""
        sources:
          - id: fake-fi
            name: Fake FI
            country: FI
            kind: digitraffic
            allowed: {str(over.pop('allowed', True)).lower()}
            terms: fake
            terms_url: https://example.test/terms
            attribution: "Source: Fake FI, CC BY"
            publish_frame: {str(over.pop('publish', False)).lower()}
            options: {{api_base: "{cam.url}", image_base: "{cam.url}", user_header: test}}
        """))
    cfg = Config(server_url="x", token="t", poll_seconds=1, heartbeat_seconds=60, ollama_url=o.url, comfy_url=c.url,
                 mind_path=str(tmp_path / "data" / "mind.md"), webcam_sources=str(sources), voice_stage="off", **over)
    return o, c, cfg

def test_webcam_job_describes_the_frame_and_records_source(tmp_path, cam):
    o, c, cfg = rig(tmp_path, cam)
    res = RealPipeline(cfg).run(5, "webcam", None)
    imgs = [d["images"] for d in o.calls if d.get("images")]
    assert len(imgs) == 1 and base64.b64decode(imgs[0][0]) != b""             # the vision model saw a frame...
    assert "licence plates" in [d["prompt"] for d in o.calls if d.get("images")][0] and "Finland" in o.calls[0]["prompt"]
    assert "[webcam: fake-fi / good G0001]" in res.description
    story_prompts = [d["prompt"] for d in o.calls if "BACKGROUND MOOD" in d["prompt"]]
    assert story_prompts and "G0001" not in story_prompts[0] and "fake-fi" not in story_prompts[0]   # label never reaches the story
    assert c.passes[0]["denoise"] == 0.92                                      # ...but the image model starts from nothing

def test_webcam_job_fails_loudly_without_sources_instead_of_inventing(tmp_path, cam):
    o, c, cfg = rig(tmp_path, cam, allowed=False)
    with pytest.raises(NoFrame):
        RealPipeline(cfg).run(5, "webcam", None)
    assert o.calls == [] and cam.hits == []


# ---- THE privacy test: no frame ever touches disk ----
def test_frame_is_never_written_to_disk_or_given_to_the_image_model(tmp_path, cam):
    o, c, cfg = rig(tmp_path, cam)
    sandbox = tmp_path / "sandbox"; (sandbox / "tmp").mkdir(parents=True); (sandbox / "home").mkdir(); (sandbox / "cwd").mkdir()
    env = {**os.environ, "TMPDIR": str(sandbox / "tmp"), "HOME": str(sandbox / "home"), "PYTHONDONTWRITEBYTECODE": "1",
           "OLLAMA_URL": o.url, "COMFY_URL": c.url, "MIND_PATH": str(sandbox / "cwd" / "mind.md"), "SOURCES": cfg.webcam_sources,
           "PYTHONPATH": str(ROOT)}
    r = subprocess.run([sys.executable, str(ROOT / "tests" / "privacy_driver.py")], cwd=sandbox / "cwd", env=env, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    import json
    out = json.loads(r.stdout)
    assert out["stream_len"] > 400 and "[webcam: fake-fi" in out["description"]

    # 1. the process opened NOTHING for writing except its text memory file
    assert all(Path(w).name in ("mind.md", "mind.tmp") for w in out["writes"]), out["writes"]
    # 2. no file anywhere in the sandbox (tmp, home, cwd) contains the frame's marker or the frame bytes
    hay = [p for p in sandbox.rglob("*") if p.is_file()]
    assert hay, "sandbox unexpectedly empty (mind.md should exist)"
    for p in hay:
        data = p.read_bytes()
        assert cam.marker not in data and cam.good not in data, f"frame leaked into {p}"
    assert [p.name for p in hay] == ["mind.md"]
    # 3. the vision model DID get the frame (the test has teeth) ...
    assert sum(1 for d in o.calls if d.get("images")) == 1
    sent = [Image.open(io.BytesIO(base64.b64decode(i))).convert("RGB") for d in o.calls for i in d.get("images", [])]
    m = ImageStat.Stat(sent[0]).mean
    assert m[0] > 200 and m[1] < 60 and m[2] > 200, f"vision model did not receive the magenta frame: {m}"   # re-encoded, but it is the frame
    # 4. ... but the image model never saw it: uploads are neutral noise, not derived from the magenta frame
    assert c.upload_blobs and all(cam.marker not in b and cam.good not in b for b in c.upload_blobs)
    for blob in c.upload_blobs[:1]:                                 # the first (from-scratch) base is generated from noise
        png = blob[blob.index(b"\x89PNG"):]                       # strip the multipart envelope
        m = ImageStat.Stat(Image.open(io.BytesIO(png)).convert("RGB")).mean
        assert not (m[0] > 200 and m[1] < 60 and m[2] > 200), f"init image looks like the magenta frame: {m}"


# ---- owner decision: a source may publish its original still (before/after) ----
def test_publish_frame_uploads_the_still_with_credit_and_feeds_it_to_the_image_model(tmp_path, cam):
    o, c, cfg = rig(tmp_path, cam, publish=True)
    res = RealPipeline(cfg).run(1, "webcam", None)
    assert res.credit == "Source: Fake FI, CC BY"
    still = Image.open(io.BytesIO(res.original)).convert("RGB")
    m = ImageStat.Stat(still).mean
    assert max(still.size) <= 768 and m[0] > 200 and m[1] < 60 and m[2] > 200, f"original is not the camera frame: {m}"
    png = c.upload_blobs[0][c.upload_blobs[0].index(b"\x89PNG"):]                      # the first init image is now the still
    mi = ImageStat.Stat(Image.open(io.BytesIO(png)).convert("RGB")).mean
    assert mi[0] > 150 and mi[1] < 100, f"image model did not start from the still: {mi}"


def test_unpublished_source_has_no_original(tmp_path, cam):
    o, c, cfg = rig(tmp_path, cam)
    res = RealPipeline(cfg).run(1, "webcam", None)
    assert res.original is None and res.credit is None


# ---- placeholders, weights, new source kinds ----
def test_placeholder_description_is_detected():
    from elton_worker.real import is_placeholder
    assert is_placeholder("NO_SCENE") and is_placeholder("no_scene.") and is_placeholder("The image shows the words 'Temporarily Unavailable' on white.")
    assert not is_placeholder("A snowy road at dusk with two cars and a lamp post.")


def test_unavailable_camera_is_skipped_and_another_frame_is_used(tmp_path, cam):
    o, c, cfg = rig(tmp_path, cam)
    answers = iter(["The picture only says Temporarily Unavailable in blue letters.", "A wet road at night with one truck and falling snow."])
    real = o.handle
    def handle(h, method, path, d):
        if path == "/api/generate" and d.get("images"):
            o.loaded.add(d["model"]); o.calls.append(d); o.events.append(("ollama.generate", d["model"], "text"))
            return h._send({"response": next(answers)})
        return real(h, method, path, d)
    o.handle = handle
    res = RealPipeline(cfg).run(1, "webcam", None)
    assert sum(1 for d in o.calls if d.get("images")) == 2             # the placeholder cost one extra look, then a real scene
    assert res.description.startswith("A wet road") and "Unavailable" not in res.description


def test_source_weights_change_how_often_a_source_is_picked(cam):
    a, b = src(cam, "a"), src(cam, "b")
    from dataclasses import replace
    fs = FrameSource([replace(a, weight=1), replace(b, weight=3)], rng=random.Random(1))
    picks = [fs.rng.choices(fs.sources, weights=[x.weight for x in fs.sources])[0].id for _ in range(2000)]
    assert 0.70 < picks.count("b") / 2000 < 0.80


def test_tfl_listing_filters_by_name_and_host_and_availability(cam):
    import json as _j
    listing = [{"commonName": n, "additionalProperties": [{"key": "imageUrl", "value": u}, {"key": "available", "value": av}]}
               for n, u, av in [("Piccadilly Circus", "https://img.example/a.jpg", "true"), ("Trafalgar Square", "https://img.example/b.jpg", "false"),
                                ("A406 Billet Upass E", "https://img.example/c.jpg", "true"), ("Oxford St/Vere St", "https://evil.example/d.jpg", "true")]]
    class S:
        headers: dict = {}
        def get(self, url, **k):
            class R:
                def raise_for_status(self): pass
                def json(self): return listing
            return R()
    s = Source("tfl", "TfL", "GB-LON", "tfl_jamcam", True, "t", "https://example.test", "x",
               {"api_url": "https://api.example/jam", "image_base": "https://img.example/", "name_regex": "Piccadilly|Trafalgar|Oxford St"})
    fs = FrameSource([s], session=S())
    assert fs.cameras(s) == [("https://img.example/a.jpg", "Piccadilly Circus")]      # unavailable, off-list and foreign-host cameras dropped


def test_real_sources_file_has_street_sources_and_low_road_weights():
    srcs = {s.id: s for s in load_sources(ROOT / "sources.yaml")}
    assert srcs["tfl-jamcam-london"].weight > srcs["digitraffic-fi"].weight == srcs["caltrans-cctv"].weight == 1
    assert srcs["oulu-kauppatori"].allowed and not srcs["oulu-kauppatori"].publish_frame      # no stated reuse terms: not published
