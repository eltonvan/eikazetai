from datetime import timedelta

import pytest
from django.utils import timezone

from gallery import services
from gallery.models import Item, WorkerStatus

pytestmark = pytest.mark.django_db(transaction=True)
AUTH = {"HTTP_AUTHORIZATION": "Bearer test-metrics-token"}


def scrape(client) -> dict[str, float]:
    r = client.get("/metrics", **AUTH)
    assert r.status_code == 200 and r["Content-Type"].startswith("text/plain")
    return {line.rsplit(" ", 1)[0]: float(line.rsplit(" ", 1)[1])
            for line in r.content.decode().splitlines() if line and not line.startswith("#")}


def test_auth_required_and_get_only(client):
    assert client.get("/metrics").status_code == 401
    assert client.get("/metrics", HTTP_AUTHORIZATION="Bearer wrong").status_code == 401
    assert client.get("/metrics", HTTP_AUTHORIZATION="Bearer test-worker-token").status_code == 401   # not the worker secret
    assert client.post("/metrics", **AUTH).status_code == 405


def test_disabled_without_token(client, settings):
    settings.METRICS_TOKEN = None
    assert client.get("/metrics", HTTP_AUTHORIZATION="Bearer ").status_code == 503


@pytest.mark.parametrize("hdr", ["HTTP_CF_CONNECTING_IP", "HTTP_CF_RAY", "HTTP_CF_VISITOR", "HTTP_CDN_LOOP"])
def test_hidden_through_the_tunnel_even_with_valid_token(client, hdr):
    assert client.get("/metrics", **AUTH, **{hdr: "x"}).status_code == 404


def test_counts_every_state_and_omits_worker_series_when_never_seen(client):
    services.add_webcam_job(); services.add_webcam_job()
    m = scrape(client)
    assert m['elton_items{state="queued"}'] == 2
    assert m['elton_items{state="failed"}'] == 0 and m['elton_items{state="processed"}'] == 0
    assert m["elton_processing_overdue"] == 0
    assert not any(k.startswith("elton_worker_") for k in m) and "elton_last_processed_age_seconds" not in m


def test_worker_age_and_scrape_does_not_refresh_it(client):
    WorkerStatus.objects.create(pk=1, last_seen=timezone.now() - timedelta(minutes=10), last_info='pc "real"\nx')
    first = scrape(client)
    assert 595 <= first["elton_worker_last_seen_age_seconds"] <= 640
    assert 'elton_worker_info{info="pc \\"real\\" x"}' in first
    assert scrape(client)["elton_worker_last_seen_age_seconds"] >= first["elton_worker_last_seen_age_seconds"]


def test_overdue_lease_and_last_processed_age(client):
    stuck = services.add_webcam_job()
    Item.objects.filter(id=stuck.id).update(state="processing", lease_until=timezone.now() - timedelta(minutes=1))
    done = services.add_webcam_job()
    Item.objects.filter(id=done.id).update(state="processed", processed_at=timezone.now() - timedelta(hours=1))
    m = scrape(client)
    assert m["elton_processing_overdue"] == 1
    assert m['elton_items{state="processing"}'] == 1 and m['elton_items{state="processed"}'] == 1
    assert 3590 <= m["elton_last_processed_age_seconds"] <= 3650
