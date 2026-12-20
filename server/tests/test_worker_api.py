import json
import io
from datetime import timedelta

import pytest
from django.utils import timezone
from PIL import Image

from gallery import media, services
from gallery.models import Item, WorkerStatus

pytestmark = pytest.mark.django_db(transaction=True)
AUTH = {"HTTP_AUTHORIZATION": "Bearer test-worker-token"}


def jpg() -> io.BytesIO:
    b = io.BytesIO(); Image.new("RGB", (64, 32), "#38c").save(b, "JPEG"); b.seek(0); b.name = "r.jpg"; return b


def queued_item():
    name, a = media.save_image(jpg().getvalue())
    return services.add_raw("telegram", name, a)


def post_claim(client):
    return client.post("/api/worker/claim", **AUTH)


def test_auth_required(client):
    for ep in ("claim", "heartbeat", "complete", "fail"):
        assert client.post(f"/api/worker/{ep}").status_code == 401
        assert client.post(f"/api/worker/{ep}", HTTP_AUTHORIZATION="Bearer wrong").status_code == 401
        assert client.get(f"/api/worker/{ep}", **AUTH).status_code == 405
    assert not WorkerStatus.objects.exists()


def test_disabled_without_token(client, settings):
    settings.WORKER_TOKEN = None
    assert client.post("/api/worker/claim", HTTP_AUTHORIZATION="Bearer ").status_code == 503


def test_claim_empty_is_204_but_records_heartbeat(client):
    assert post_claim(client).status_code == 204
    assert WorkerStatus.objects.get(pk=1).last_seen is not None


def test_full_cycle_raw_item(client):
    it = queued_item()
    job = post_claim(client).json()
    assert job["id"] == it.id and job["kind"] == "image" and job["rawUrl"] == f"/media/{it.raw_file}" and job["attempt"] == 1
    assert post_claim(client).status_code == 204  # nothing else to hand out
    assert Item.objects.get(id=it.id).state == "processing"
    assert client.post("/api/worker/heartbeat", {"id": it.id, "token": job["token"]}, content_type="application/json", **AUTH).status_code == 200
    r = client.post("/api/worker/complete", {"id": it.id, "token": job["token"], "stream": "a long river of thought", "description": "a cat", "image": jpg()}, **AUTH)
    assert r.status_code == 200
    [pub] = client.get("/api/items").json()
    assert pub["state"] == "processed" and pub["stream"] == "a long river of thought" and pub["processedUrl"].startswith("/media/")
    assert "description" not in pub
    assert Item.objects.get(id=it.id).description == "a cat"


def test_webcam_job_becomes_visible_with_processed_only(client):
    cam = services.add_webcam_job()
    job = post_claim(client).json()
    assert job["kind"] == "webcam" and "rawUrl" not in job
    client.post("/api/worker/complete", {"id": cam.id, "token": job["token"], "stream": "x", "image": jpg()}, **AUTH)
    [pub] = client.get("/api/items").json()
    assert pub["source"] == "webcam" and "rawUrl" not in pub and pub["aspect"] == pytest.approx(2)


def test_stale_token_cannot_complete_or_heartbeat(client):
    it = queued_item()
    job = post_claim(client).json()
    Item.objects.filter(id=it.id).update(lease_until=timezone.now() - timedelta(seconds=1))
    job2 = post_claim(client).json()          # expired lease is swept and re-leased
    assert job2["id"] == it.id and job2["token"] != job["token"] and job2["attempt"] == 2
    r = client.post("/api/worker/complete", {"id": it.id, "token": job["token"], "stream": "late", "image": jpg()}, **AUTH)
    assert r.status_code == 409
    assert client.post("/api/worker/heartbeat", {"id": it.id, "token": job["token"]}, content_type="application/json", **AUTH).status_code == 409
    assert Item.objects.get(id=it.id).state == "processing"


def test_fail_requeues_then_fails_after_three(client):
    it = queued_item()
    states = []
    for _ in range(3):
        job = post_claim(client).json()
        r = client.post("/api/worker/fail", {"id": it.id, "token": job["token"], "error": "boom"}, content_type="application/json", **AUTH)
        states.append(r.json()["state"])
    assert states == ["queued", "queued", "failed"]
    assert post_claim(client).status_code == 204
    assert Item.objects.get(id=it.id).last_error == "boom"
    assert client.get("/api/items").json()[0]["state"] == "failed"   # owner photo stays visible
    assert services.queue(it.id) and Item.objects.get(id=it.id).attempts == 0  # /requeue path


def test_complete_validation(client):
    it = queued_item()
    job = post_claim(client).json()
    base = {"id": it.id, "token": job["token"]}
    assert client.post("/api/worker/complete", {**base, "stream": "x"}, **AUTH).status_code == 400
    bad = io.BytesIO(b"not an image"); bad.name = "x.jpg"
    assert client.post("/api/worker/complete", {**base, "stream": "x", "image": bad}, **AUTH).status_code == 400
    assert client.post("/api/worker/complete", {**base, "stream": "y" * 20001, "image": jpg()}, **AUTH).status_code == 413
    assert Item.objects.get(id=it.id).state == "processing"


# ---- audio (Phase 9) ----
def ogg(n=2000) -> io.BytesIO:
    b = io.BytesIO(b"OggS" + b"\x00" * n); b.name = "w.ogg"; return b


def test_complete_with_audio_exposes_audio_url_and_lang(client):
    it = queued_item()
    job = post_claim(client).json()
    r = client.post("/api/worker/complete", {"id": it.id, "token": job["token"], "stream": "s", "description": "d", "image": jpg(),
                                              "audio": ogg(), "lang": "he", "voice": "he-fem-1"}, **AUTH)
    assert r.status_code == 200
    [pub] = client.get("/api/items").json()
    assert pub["audioUrl"].endswith(".ogg") and pub["lang"] == "he"
    assert "voice" not in pub
    media_resp = client.get(pub["audioUrl"])
    assert media_resp.status_code == 200 and media_resp["Content-Type"] == "audio/ogg" and "immutable" in media_resp["Cache-Control"]
    assert Item.objects.get(id=it.id).voice == "he-fem-1"

def test_complete_without_audio_still_works_and_has_no_audio_url(client):
    it = queued_item()
    job = post_claim(client).json()
    client.post("/api/worker/complete", {"id": it.id, "token": job["token"], "stream": "s", "image": jpg()}, **AUTH)
    [pub] = client.get("/api/items").json()
    assert "audioUrl" not in pub and "lang" not in pub

def test_non_ogg_audio_rejected_and_nothing_stored(client):
    it = queued_item()
    job = post_claim(client).json()
    bad = io.BytesIO(b"RIFF....WAVEfmt "); bad.name = "x.ogg"
    before = set(media.settings.MEDIA_DIR.glob("*.ogg"))
    r = client.post("/api/worker/complete", {"id": it.id, "token": job["token"], "stream": "s", "image": jpg(), "audio": bad}, **AUTH)
    assert r.status_code == 400
    assert Item.objects.get(id=it.id).state == "processing"
    assert set(media.settings.MEDIA_DIR.glob("*.ogg")) == before

def test_audio_not_public_before_processed(client):
    name, a = media.save_image(jpg().getvalue())
    it = services.add_raw("telegram", name, a)
    Item.objects.filter(id=it.id).update(audio_file="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.ogg", lang="en")
    [pub] = client.get("/api/items").json()
    assert "audioUrl" not in pub and "lang" not in pub

def test_stale_lease_does_not_leave_orphan_audio(client):
    it = queued_item()
    job = post_claim(client).json()
    Item.objects.filter(id=it.id).update(lease_until=timezone.now() - timedelta(seconds=1))
    post_claim(client)                                         # re-leased to someone else
    before = set(media.settings.MEDIA_DIR.glob("*.ogg"))
    r = client.post("/api/worker/complete", {"id": it.id, "token": job["token"], "stream": "s", "image": jpg(), "audio": ogg()}, **AUTH)
    assert r.status_code == 409 and set(media.settings.MEDIA_DIR.glob("*.ogg")) == before


def test_idle_worker_gets_an_automatic_webcam_job_at_most_once_per_interval(client, settings):
    settings.WEBCAM_AUTO_MINUTES = 20
    r = client.post("/api/worker/claim", **AUTH)
    assert r.status_code == 200 and r.json()["kind"] == "webcam"
    from gallery.models import Item
    assert Item.objects.filter(source="webcam").count() == 1
    client.post("/api/worker/fail", data=json.dumps({"id": r.json()["id"], "token": r.json()["token"], "error": "x"}), content_type="application/json", **AUTH)
    Item.objects.update(state="processed")
    assert client.post("/api/worker/claim", **AUTH).status_code == 204          # too soon for another one
    Item.objects.update(created_at=timezone.now() - timedelta(minutes=21))
    assert client.post("/api/worker/claim", **AUTH).status_code == 200          # interval passed


def test_complete_with_translation_is_public_and_optional(client):
    it = queued_item()
    job = post_claim(client).json()
    r = client.post("/api/worker/complete", {"id": it.id, "token": job["token"], "stream": "s", "image": jpg(),
                                              "translation": "an english rendering"}, **AUTH)
    assert r.status_code == 200
    [pub] = client.get("/api/items").json()
    assert pub["translation"] == "an english rendering"
    it2 = queued_item()
    job2 = post_claim(client).json()
    client.post("/api/worker/complete", {"id": it2.id, "token": job2["token"], "stream": "s", "image": jpg()}, **AUTH)
    assert "translation" not in next(p for p in client.get("/api/items").json() if p["id"] == it2.id)


def test_webcam_complete_publishes_original_with_credit_and_telegram_ignores_it(client):
    from gallery import services
    cam = services.add_webcam_job()
    job = post_claim(client).json()
    assert job["id"] == cam.id
    r = client.post("/api/worker/complete", {"id": cam.id, "token": job["token"], "stream": "s", "image": jpg(), "original": jpg(),
                                              "credit": "Source: Example, CC BY 4.0"}, **AUTH)
    assert r.status_code == 200
    pub = next(p for p in client.get("/api/items").json() if p["id"] == cam.id)
    assert pub["rawUrl"].startswith("/media/") and pub["credit"] == "Source: Example, CC BY 4.0"
    assert client.get(pub["rawUrl"]).status_code == 200
    it = queued_item()
    job = post_claim(client).json()
    client.post("/api/worker/complete", {"id": it.id, "token": job["token"], "stream": "s", "image": jpg(), "original": jpg(), "credit": "x"}, **AUTH)
    assert Item.objects.get(id=it.id).credit is None                     # a photo's original is its own raw file


def _owner_photo(n):
    from gallery.models import Item
    return Item.objects.create(source="telegram", state="processed", aspect=1.0, raw_file=f"owner{n}.jpg", processed_file=f"p{n}.jpg",
                               stream="s", uploader=42, created_at=timezone.now() - timedelta(days=5, minutes=-n))


def test_automatic_jobs_reuse_owner_photos_at_least_half_the_time(client, settings):
    from gallery.models import Item
    settings.WEBCAM_AUTO_MINUTES = 20; settings.TELEGRAM_OWNER_ID = 42
    owner = [_owner_photo(n) for n in range(12)]
    Item.objects.create(source="telegram", state="processed", aspect=1.0, raw_file="guest.jpg", uploader=99, created_at=timezone.now())
    for _ in range(40):
        r = client.post("/api/worker/claim", **AUTH)
        assert r.status_code == 200
        Item.objects.filter(state__in=["processing", "queued"]).update(state="processed")
        Item.objects.update(created_at=timezone.now() - timedelta(minutes=25))
    auto = list(Item.objects.filter(id__gt=owner[-1].id + 1).order_by("id"))
    reruns = [i for i in auto if i.rerun_of]
    assert len(auto) == 40 and len(reruns) >= 20, (len(auto), len(reruns))
    assert len(reruns) < 40                                                     # webcams still happen
    pool = {o.id for o in owner[:10]}
    assert all(i.rerun_of in pool and i.raw_file == f"owner{i.rerun_of - owner[0].id}.jpg" for i in reruns)   # first 10 owner photos only
    counts = [sum(1 for i in reruns if i.rerun_of == p) for p in pool]
    assert max(counts) - min(counts) <= 1                                       # spread evenly


def test_rerun_is_a_normal_photo_job_and_never_public_about_its_origin(client, settings):
    settings.WEBCAM_AUTO_MINUTES = 20; settings.TELEGRAM_OWNER_ID = 42
    _owner_photo(0)
    r = client.post("/api/worker/claim", **AUTH).json()
    assert r["kind"] == "image" and r["rawUrl"] == "/media/owner0.jpg"
    pub = [p for p in client.get("/api/items").json() if p["id"] == r["id"]][0]
    assert "rerun_of" not in pub and "rerunOf" not in pub
