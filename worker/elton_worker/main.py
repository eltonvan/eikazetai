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
        client.complete(job, res.stream, res.description, res.jpeg)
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


def main() -> None:
    ap = argparse.ArgumentParser(description="elton worker")
    ap.add_argument("--fake", action="store_true", help="no models: deterministic placeholder caption/stream/image")
    ap.add_argument("--once", action="store_true", help="drain the queue, then exit")
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    cfg = Config.load()
    if args.fake:
        from .fake import FakePipeline
        pipeline: Pipeline = FakePipeline()
    else:
        raise SystemExit("real pipeline arrives in Phase 5; use --fake")
    client = ServerClient(cfg.server_url, cfg.token, info=f"{platform.node()} {'fake' if args.fake else 'real'}")
    n = run(client, pipeline, once=args.once, poll_s=cfg.poll_seconds, heartbeat_s=cfg.heartbeat_seconds)
    log.info("processed %d jobs", n)


if __name__ == "__main__":
    main()
