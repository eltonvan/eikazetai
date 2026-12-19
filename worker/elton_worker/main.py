import argparse
import logging
import platform
import threading
import time

from .client import Job, LeaseLost, ServerClient
from .config import Config
from .pipeline import Pipeline

log = logging.getLogger("elton.worker")


def process(client: ServerClient, pipeline: Pipeline, job: Job, heartbeat_s: float) -> None:
    stop = threading.Event()
    lost = threading.Event()

    def beat():
        while not stop.wait(heartbeat_s):
            try:
                client.heartbeat(job)
            except LeaseLost:
                lost.set(); return
            except Exception as e:  # network blip: keep working, the lease is 15 min
                log.warning("heartbeat failed: %s", e)

    t = threading.Thread(target=beat, daemon=True)
    t.start()
    t0 = time.monotonic()
    try:
        raw = client.fetch_raw(job) if job.kind == "image" else None
        res = pipeline.run(job.id, job.kind, raw)
        del raw  # in-memory only
        client.complete(job, res.stream, res.description, res.jpeg, res.audio, res.lang, res.voice, res.translation, res.original, res.credit)
        log.info("job %s (%s) done in %.1fs", job.id, job.kind, time.monotonic() - t0)
    except LeaseLost:
        log.warning("job %s: lease lost, abandoning", job.id)
    except Exception as e:
        log.exception("job %s failed", job.id)
        try:
            client.fail(job, f"{type(e).__name__}: {e}")
        except Exception:
            log.exception("could not report failure")
    finally:
        stop.set()


def run(client: ServerClient, pipeline: Pipeline, *, once: bool, poll_s: float, heartbeat_s: float) -> int:
    done = 0
    while True:
        try:
            job = client.claim()
        except Exception as e:
            log.warning("claim failed: %s", e)
            job = None
            if once:
                raise
        if job:
            process(client, pipeline, job, heartbeat_s)
            done += 1
            continue
        if once:
            return done
        time.sleep(poll_s)


def preflight(cfg: Config) -> int:
    import requests
    from .comfy import Comfy
    from .ollama import Ollama
    bad = 0
    def line(ok, msg):
        nonlocal bad; bad += (not ok); print(("OK   " if ok else "FAIL ") + msg)
    try:
        # heartbeat for a nonexistent lease: 409 = token accepted (nothing leased), 401 = wrong token. Never claims a job.
        r = requests.post(f"{cfg.server_url}/api/worker/heartbeat", json={"id": 0, "token": ""}, headers={"Authorization": f"Bearer {cfg.token}"}, timeout=15)
        line(r.status_code == 409, f"server {cfg.server_url} worker token {'accepted' if r.status_code == 409 else f'rejected/unexpected ({r.status_code})'}")
    except Exception as e:
        line(False, f"server {cfg.server_url}: {e}")
    o = Ollama(cfg.ollama_url)
    try:
        for m in (cfg.vision_model, cfg.text_model):
            line(o.has_model(m), f"ollama model {m}")
        line(not o.loaded(), f"ollama VRAM empty (loaded: {o.loaded()})")
    except Exception as e:
        line(False, f"ollama {cfg.ollama_url}: {e}")
    try:
        from .webcam import load_sources
        srcs = load_sources(cfg.webcam_sources)
        on = [x.id for x in srcs if x.allowed]
        line(bool(on), f"webcam sources enabled: {', '.join(on) or 'NONE (webcam jobs will fail)'}; disabled: {', '.join(x.id for x in srcs if not x.allowed) or '-'}")
    except Exception as e:
        line(False, f"webcam sources ({cfg.webcam_sources}): {e}")
    if cfg.voice_stage == "off":
        print("SKIP voices (VOICE_STAGE=off)")
    else:
        try:
            from .voice import available, load_personas
            every = [p for p in load_personas(cfg.voices_file) if p.enabled]
            ready = every if cfg.voice_stage == "fake" else available(every, cfg.voices_dir)
            line(bool(ready), f"voice personas ready: {', '.join(p.id for p in ready) or 'NONE (items will be silent)'}"
                              + (f"; models missing: {', '.join(p.piper for p in every if p not in ready)}" if len(ready) < len(every) else ""))
            if cfg.voice_stage == "piper":
                import piper  # noqa: F401
        except Exception as e:
            line(False, f"voices ({cfg.voices_file}, {cfg.voices_dir}): {e}")
    if cfg.image_stage == "comfy":
        try:
            line(True, f"comfyui {cfg.comfy_url}, checkpoint {Comfy(cfg.comfy_url, cfg.comfy_checkpoint).check()}")
        except Exception as e:
            line(False, f"comfyui {cfg.comfy_url}: {e}")
    else:
        print("SKIP comfyui (IMAGE_STAGE=fake)")
    return 1 if bad else 0


def main() -> None:
    ap = argparse.ArgumentParser(description="elton worker")
    ap.add_argument("--fake", action="store_true", help="no models: deterministic placeholder caption/stream/image")
    ap.add_argument("--once", action="store_true", help="drain the queue, then exit")
    ap.add_argument("--check", action="store_true", help="preflight: server, Ollama models, ComfyUI; then exit")
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    cfg = Config.load()
    if args.check:
        raise SystemExit(preflight(cfg))
    if args.fake:
        from .fake import FakePipeline
        pipeline: Pipeline = FakePipeline(cfg.voices_file)
    else:
        from .real import RealPipeline
        pipeline = RealPipeline(cfg)
    client = ServerClient(cfg.server_url, cfg.token, info=f"{platform.node()} {'fake' if args.fake else 'real'}")
    n = run(client, pipeline, once=args.once, poll_s=cfg.poll_seconds, heartbeat_s=cfg.heartbeat_seconds)
    log.info("processed %d jobs", n)


if __name__ == "__main__":
    main()
