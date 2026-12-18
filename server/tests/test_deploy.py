import io
import sqlite3
import tarfile
from pathlib import Path

import pytest
from django.conf import settings
from django.core.management import call_command
from django.core.management.base import CommandError
from PIL import Image

from gallery import media, services
from gallery.models import Item

pytestmark = pytest.mark.django_db(transaction=True)
AUTH = {"HTTP_AUTHORIZATION": "Bearer test-worker-token"}


def jpg():
    b = io.BytesIO(); Image.new("RGB", (40, 30), "#369").save(b, "JPEG"); return b.getvalue()


# ---- worker API hidden from the public tunnel ----
@pytest.mark.parametrize("hdr", ["HTTP_CF_CONNECTING_IP", "HTTP_CF_RAY", "HTTP_CF_VISITOR", "HTTP_CDN_LOOP"])
def test_worker_api_is_404_through_the_tunnel_even_with_valid_token(client, hdr):
    assert client.post("/api/worker/claim", **AUTH, **{hdr: "x"}).status_code == 404

def test_worker_api_works_direct_and_public_api_works_through_tunnel(client):
    assert client.post("/api/worker/claim", **AUTH).status_code == 204
    assert client.get("/api/items", HTTP_CF_CONNECTING_IP="1.2.3.4").status_code == 200
    assert client.get("/api/health", HTTP_CF_RAY="abc").status_code == 200

def test_tunnel_guard_can_be_disabled(client, settings):
    settings.BLOCK_WORKER_VIA_TUNNEL = False
    assert client.post("/api/worker/claim", **AUTH, HTTP_CF_RAY="x").status_code == 204


# ---- backup / restore ----
def test_backup_and_restore_roundtrip(tmp_path, settings):
    orig_media = settings.MEDIA_DIR
    name, a = media.save_image(jpg())
    services.add_raw("telegram", name, a)
    pname, _ = media.save_image(jpg())
    services.add_processed(source="seed", processed_file=pname, aspect=1, stream="kept stream")
    dest = tmp_path / "bk"
    call_command("backup", dest=str(dest), keep=14)
    [arc] = dest.glob("elton-*.tar.gz")
    assert oct(arc.stat().st_mode & 0o777) == "0o600"
    with tarfile.open(arc) as t:
        names = t.getnames()
    assert "elton.db" in names and f"media/{name}" in names and not any(".env" in n for n in names)

    fresh = tmp_path / "restored"; fresh.mkdir()
    settings.DATA_DIR = fresh
    call_command("restore", str(arc))
    con = sqlite3.connect(fresh / "elton.db")
    assert con.execute("select count(*), group_concat(stream) from gallery_item where stream is not null").fetchone() == (1, "kept stream")
    assert con.execute("select count(*) from gallery_item").fetchone()[0] == 2
    assert (fresh / "media" / name).read_bytes() == (Path(orig_media) / name).read_bytes()
    with pytest.raises(CommandError, match="exists"):
        call_command("restore", str(arc))                              # refuses to clobber

def test_backup_prunes_old_archives(tmp_path):
    dest = tmp_path / "bk"; dest.mkdir()
    for i in range(5):
        (dest / f"elton-2020010{i}-000000.tar.gz").write_bytes(b"x")
    call_command("backup", dest=str(dest), keep=3)
    left = sorted(p.name for p in dest.glob("elton-*.tar.gz"))
    assert len(left) == 3 and any(n.startswith("elton-2026") for n in left)      # oldest ones pruned, the fresh backup kept
    assert "elton-20200100-000000.tar.gz" not in left and "elton-20200101-000000.tar.gz" not in left

def test_restore_rejects_malicious_archive(tmp_path, settings):
    evil = tmp_path / "evil.tar.gz"
    with tarfile.open(evil, "w:gz") as t:
        data = b"pwned"; ti = tarfile.TarInfo("../escape.txt"); ti.size = len(data); t.addfile(ti, io.BytesIO(data))
    settings.DATA_DIR = tmp_path / "d"; (tmp_path / "d").mkdir()
    with pytest.raises(CommandError, match="unexpected"):
        call_command("restore", str(evil))
    assert not (tmp_path / "escape.txt").exists()
