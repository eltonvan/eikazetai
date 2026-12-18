from datetime import timedelta

import pytest
from django.core.management import call_command
from django.utils import timezone

from gallery import admin_api
from gallery.models import AdminSession, Item, LoginAttempt

pytestmark = pytest.mark.django_db(transaction=True)
PW = "correct horse battery"


def login(client, pw=PW, **kw):
    return client.post("/api/admin/login", {"password": pw}, content_type="application/json", **kw)


def authed(client):
    r = login(client)
    assert r.status_code == 200
    return r.json()["csrf"]


def post(client, path, body, csrf, **kw):
    return client.post(f"/api/admin/{path}", body, content_type="application/json", HTTP_X_CSRF_TOKEN=csrf, **kw)


# ---- authentication ----
def test_login_ok_sets_hardened_cookie(client):
    r = login(client)
    assert r.status_code == 200 and r.json()["csrf"]
    c = r.cookies["elton_admin"]
    assert c["httponly"] and c["samesite"] == "Strict" and c["path"] == "/api/admin/"
    assert r["Cache-Control"] == "no-store"
    assert PW not in r.content.decode()

def test_cookie_is_secure_in_production(client, settings):
    settings.ADMIN_COOKIE_SECURE = True
    assert login(client).cookies["elton_admin"]["secure"]

def test_token_stored_hashed(client):
    login(client)
    tok = client.cookies["elton_admin"].value
    s = AdminSession.objects.get()
    assert tok not in (s.token_hash, s.csrf) and len(s.token_hash) == 64

def test_wrong_password_and_garbage(client):
    assert login(client, "nope").status_code == 401
    assert login(client, "").status_code == 401
    assert login(client, "x" * 5000).status_code == 401
    assert client.post("/api/admin/login", "not json", content_type="application/json").status_code == 401
    assert client.post("/api/admin/login", {"password": 123}, content_type="application/json").status_code == 401
    assert not AdminSession.objects.exists()

def test_login_is_post_only(client):
    assert client.get("/api/admin/login").status_code == 405

def test_disabled_without_hash(client, settings):
    settings.ADMIN_PASSWORD_HASH = None
    assert login(client).status_code == 503

# ---- authorization ----
def test_unauthenticated_is_rejected_everywhere(client):
    assert client.get("/api/admin/status").status_code == 401
    for ep, body in [("generate", {"count": 1}), ("requeue", {"id": 1}), ("logout", {})]:
        assert post(client, ep, body, "anything").status_code == 401
    assert Item.objects.count() == 0                     # nothing was queued

def test_forged_cookie_rejected(client):
    client.cookies["elton_admin"] = "a" * 43
    assert client.get("/api/admin/status").status_code == 401

def test_generate_needs_csrf_token(client):
    csrf = authed(client)
    assert client.post("/api/admin/generate", {"count": 1}, content_type="application/json").status_code == 403
    assert post(client, "generate", {"count": 1}, "wrong").status_code == 403
    assert Item.objects.count() == 0
    r = post(client, "generate", {"count": 3}, csrf)
    assert r.status_code == 200 and r.json() == {"queued": 3}
    assert Item.objects.filter(source="webcam", state="queued").count() == 3

def test_cross_origin_post_rejected_even_with_token(client):
    csrf = authed(client)
    assert post(client, "generate", {"count": 1}, csrf, HTTP_ORIGIN="https://evil.example").status_code == 403
    assert post(client, "generate", {"count": 1}, csrf, HTTP_ORIGIN="http://testserver").status_code == 200

def test_generate_validation(client):
    csrf = authed(client)
    for bad in (0, 11, -1, "3", 2.5, True, None):
        assert post(client, "generate", {"count": bad}, csrf).status_code == 400
    assert Item.objects.count() == 0

def test_status_and_requeue(client):
    csrf = authed(client)
    post(client, "generate", {"count": 1}, csrf)
    Item.objects.update(state="failed", last_error="<script>alert(1)</script>")
    s = client.get("/api/admin/status").json()
    assert s["counts"]["failed"] == 1 and s["csrf"] == csrf and s["worker"]["lastSeen"] is None
    assert s["items"][0]["error"] == "<script>alert(1)</script>"            # returned as data; page uses textContent
    assert post(client, "requeue", {"id": s["items"][0]["id"]}, csrf).status_code == 200
    assert Item.objects.get().state == "queued"
    assert post(client, "requeue", {"id": 9999}, csrf).status_code == 404

def test_logout_invalidates_session(client):
    csrf = authed(client)
    assert post(client, "logout", {}, csrf).status_code == 200
    assert client.get("/api/admin/status").status_code == 401

def test_session_expires(client):
    authed(client)
    AdminSession.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
    assert client.get("/api/admin/status").status_code == 401

# ---- rate limiting / lockout ----
def test_five_per_minute_then_429_even_with_correct_password(client):
    for _ in range(5):
        assert login(client, "bad").status_code == 401
    r = login(client, PW)                                  # correct, but throttled
    assert r.status_code == 429 and int(r["Retry-After"]) > 0
    assert not AdminSession.objects.exists()

def test_throttled_attempts_do_not_run_the_password_hash(client, monkeypatch):
    for _ in range(5):
        login(client, "bad")
    called = []
    monkeypatch.setattr(admin_api, "check_password", lambda *a: called.append(1) or True)
    assert login(client, PW).status_code == 429 and not called

def test_lockout_after_ten_failures_spread_over_time(client):
    now = timezone.now()
    for i in range(10):                                    # slow attacker: 1 failure / 70 s stays under 5/min
        LoginAttempt.objects.create(ip="127.0.0.1", at=now - timedelta(seconds=70 * (10 - i)), ok=False)
    r = login(client, PW)
    assert r.status_code == 429 and int(r["Retry-After"]) > 60

def test_lockout_expires(client):
    old = timezone.now() - timedelta(minutes=20)
    for _ in range(10):
        LoginAttempt.objects.create(ip="127.0.0.1", at=old, ok=False)
    assert login(client).status_code == 200

def test_other_ips_not_affected_by_one_ips_lockout(client):
    for _ in range(5):
        login(client, "bad")
    assert login(client, PW).status_code == 429
    assert login(client, PW, REMOTE_ADDR="10.9.9.9").status_code == 200

def test_global_failure_cap_blocks_distributed_guessing(client):
    now = timezone.now()
    for i in range(40):
        LoginAttempt.objects.create(ip=f"10.0.0.{i}", at=now - timedelta(minutes=5), ok=False)
    assert login(client, PW).status_code == 429

def test_client_ip_header_only_when_configured(client, settings):
    for _ in range(5):
        login(client, "bad", HTTP_CF_CONNECTING_IP="1.1.1.1")           # header ignored: still counted as 127.0.0.1
    assert login(client, PW, HTTP_CF_CONNECTING_IP="2.2.2.2").status_code == 429
    settings.CLIENT_IP_HEADER = "CF-Connecting-IP"
    assert login(client, PW, HTTP_CF_CONNECTING_IP="2.2.2.2").status_code == 200

# ---- page / hashing command ----
def test_admin_page_is_safe_and_secret_free(client):
    r = client.get("/admin")
    body = r.content.decode()
    assert r.status_code == 200 and r["Cache-Control"] == "no-store" and "noindex" in r["X-Robots-Tag"]
    assert "innerHTML" not in body and "eval(" not in body                  # server strings only via textContent
    assert PW not in body and "argon2" not in body and "$argon" not in body
    assert "Content-Security-Policy" in r and "frame-ancestors 'none'" in r["Content-Security-Policy"]

def test_hashpassword_command(monkeypatch, capsys):
    from django.contrib.auth.hashers import check_password
    pw = iter(["a very long passphrase", "a very long passphrase"])
    monkeypatch.setattr("getpass.getpass", lambda *_: next(pw))
    call_command("hashpassword")
    out = capsys.readouterr().out
    h = out.split("ADMIN_PASSWORD_HASH='")[1].split("'")[0]
    assert h.startswith("argon2$argon2id$") and check_password("a very long passphrase", h)
    assert "a very long passphrase" not in out

def test_hashpassword_rejects_short(monkeypatch):
    from django.core.management.base import CommandError
    monkeypatch.setattr("getpass.getpass", lambda *_: "short")
    with pytest.raises(CommandError):
        call_command("hashpassword")
