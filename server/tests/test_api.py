import asyncio
import io
import json

import pytest
from django.test import AsyncClient
from PIL import Image

from gallery import media, services
from gallery.models import Item


def png(w=100, h=100, exif=False) -> bytes:
    img = Image.new("RGB", (w, h), "#a33")
    buf = io.BytesIO()
    if exif:
        e = Image.Exif()
        e[0x010F] = "SecretCam"      # Make
        e[0x8825] = {1: "N"}          # GPS IFD marker
        img.save(buf, "JPEG", exif=e)
    else:
        img.save(buf, "PNG")
    return buf.getvalue()


pytestmark = pytest.mark.django_db(transaction=True)


def test_empty(client):
    r = client.get("/api/items")
    assert r.status_code == 200 and r.json() == []


def test_lists_raw_items_and_hides_internals(client):
    name, aspect = media.save_image(png(800, 400))
    assert aspect == pytest.approx(2)
    assert Image.open(media.settings.MEDIA_DIR / name).width == 768
    row = services.add_raw("telegram", name, aspect)
    [it] = client.get("/api/items").json()
    assert it["id"] == row.id and it["state"] == "queued" and it["rawUrl"] == f"/media/{name}"
    assert "processedUrl" not in it and "stream" not in it
    for private in ("description", "attempts", "lease_until", "last_error"):
        assert private not in it


def test_webcam_hidden_until_processed_and_has_no_raw(client):
    cam = services.add_webcam_job()
    assert client.get("/api/items").json() == []
    name, _ = media.save_image(png())
    Item.objects.filter(id=cam.id).update(state="processed", processed_file=name, stream="x")
    [it] = client.get("/api/items").json()
    assert it["source"] == "webcam" and it["processedUrl"] == f"/media/{name}" and it["stream"] == "x"
    assert "rawUrl" not in it


def test_media_headers_and_traversal(client):
    name, _ = media.save_image(png(10, 10))
    ok = client.get(f"/media/{name}")
    assert ok.status_code == 200 and ok["Content-Type"] == "image/jpeg"
    assert "immutable" in ok["Cache-Control"]
    for bad in ("..%2felton.db", "%2e%2e", "elton.db", "x.jpg", "../elton.db"):
        assert client.get(f"/media/{bad}").status_code == 404


def test_exif_gps_stripped():
    name, _ = media.save_image(png(50, 50, exif=True))
    img = Image.open(media.settings.MEDIA_DIR / name)
    assert not img.getexif() and "exif" not in img.info


def test_rejects_non_images():
    with pytest.raises(media.MediaError):
        media.save_image(b"<?php evil ?>")


def test_security_headers_and_cors(client):
    good = client.get("/api/items", headers={"Origin": "https://site.example"})
    assert good["Access-Control-Allow-Origin"] == "https://site.example"
    assert good["X-Content-Type-Options"] == "nosniff" and "Content-Security-Policy" in good
    bad = client.get("/api/items", headers={"Origin": "https://evil.example"})
    assert "Access-Control-Allow-Origin" not in bad


async def test_sse_streams_changes_from_any_process():
    """Inserts made outside the web process (bot, manage.py) must reach SSE clients: simulated by direct service calls."""
    from asgiref.sync import sync_to_async
    c = AsyncClient()
    resp = await c.get("/api/events")
    assert resp["Content-Type"] == "text/event-stream"
    it = aiter(resp.streaming_content)
    assert b"retry" in await anext(it)
    name, aspect = await sync_to_async(media.save_image)(png())
    row = await sync_to_async(services.add_raw)("seed", name, aspect)
    chunk = (await asyncio.wait_for(anext(it), 4)).decode()
    assert chunk.startswith("event: item.new\ndata: ") and json.loads(chunk.split("data: ")[1])["id"] == row.id
    # processing it later emits item.processed
    pname, _ = await sync_to_async(media.save_image)(png())
    await sync_to_async(Item.objects.filter(id=row.id).update)(state="processed", processed_file=pname, stream="s")
    chunk = (await asyncio.wait_for(anext(it), 4)).decode()
    assert chunk.startswith("event: item.processed") and '"stream": "s"' in chunk
    await it.aclose()


def test_state_machine_leases():
    name, a = media.save_image(png())
    row = services.add_raw("telegram", name, a)
    past = row.created_at.replace(year=2000)
    Item.objects.filter(id=row.id).update(state="processing", attempts=1, lease_until=past)
    services.sweep_leases()
    assert Item.objects.get(id=row.id).state == "queued"
    Item.objects.filter(id=row.id).update(state="processing", attempts=3, lease_until=past)
    services.sweep_leases()
    assert Item.objects.get(id=row.id).state == "failed"
