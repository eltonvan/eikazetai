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
