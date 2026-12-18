"""Owner admin: password login, server-side sessions, rate limiting + lockout, CSRF-safe state changes.
Threat model: the site is public on the internet; `/api/admin/*` is guessable. So: hashed password (argon2id) checked
only after rate limits pass; session token random + stored hashed; cookie HttpOnly + SameSite=Strict (+Secure in prod);
every POST needs the per-session CSRF header AND an acceptable Origin; responses are never cached."""
import hashlib
import hmac
import json
import secrets
from datetime import timedelta
from functools import wraps
from urllib.parse import urlparse

from django.conf import settings
from django.contrib.auth.hashers import check_password
from django.db.models import Count
from django.http import JsonResponse
from django.utils import timezone
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET, require_POST

from . import services
from .models import AdminSession, Item, LoginAttempt, WorkerStatus

COOKIE = "elton_admin"
PER_MINUTE = 5            # login attempts (any outcome) per IP per minute
LOCK_FAILS = 10           # failures per IP within LOCK_WINDOW ...
LOCK_WINDOW = timedelta(minutes=15)   # ... lock that IP out until 15 min after its last failure
GLOBAL_FAILS_PER_HOUR = 40            # distributed guessing: after this, nobody can log in for a while
MAX_PASSWORD_LEN = 256


def client_ip(request) -> str:
    h = settings.CLIENT_IP_HEADER
    if h:
        v = request.headers.get(h, "").split(",")[0].strip()
        if v:
            return v[:64]
    return request.META.get("REMOTE_ADDR", "?")[:64]


def _json(request) -> dict:
    try:
        d = json.loads(request.body or b"{}")
        return d if isinstance(d, dict) else {}
    except ValueError:
        return {}


def _err(msg: str, status: int, **headers) -> JsonResponse:
    r = JsonResponse({"error": msg}, status=status)
    for k, v in headers.items():
        r[k.replace("_", "-")] = v
    return r


def _nostore(resp):
    resp["Cache-Control"] = "no-store"
    return resp


def throttle(ip: str, now) -> int | None:
    """Seconds to wait if this IP (or everyone) is throttled; None if the attempt may proceed."""
    mine = LoginAttempt.objects.filter(ip=ip)
    recent = mine.filter(at__gt=now - timedelta(minutes=1)).order_by("at")
    if recent.count() >= PER_MINUTE:
        return max(1, int((recent.first().at + timedelta(minutes=1) - now).total_seconds()) + 1)
    fails = mine.filter(ok=False, at__gt=now - LOCK_WINDOW).order_by("at")
    if fails.count() >= LOCK_FAILS:
        return max(1, int((fails.last().at + LOCK_WINDOW - now).total_seconds()) + 1)
    g = LoginAttempt.objects.filter(ok=False, at__gt=now - timedelta(hours=1)).order_by("at")
    if g.count() >= GLOBAL_FAILS_PER_HOUR:
        return max(1, int((g.first().at + timedelta(hours=1) - now).total_seconds()) + 1)
    return None


def origin_ok(request) -> bool:
    """Browsers always send Origin on cross-site POSTs. If present it must be us (or the configured site origin)."""
    origin = request.headers.get("Origin")
    if origin is None:
        return True            # non-browser client (curl); still needs the CSRF token
    allowed = {f"{request.scheme}://{request.get_host()}"}
    if settings.SITE_ORIGIN:
        allowed.add(settings.SITE_ORIGIN)
    return origin in allowed


def _session(request) -> AdminSession | None:
    tok = request.COOKIES.get(COOKIE)
    if not tok:
        return None
    return AdminSession.objects.filter(token_hash=hashlib.sha256(tok.encode()).hexdigest(), expires_at__gt=timezone.now()).first()


def admin_required(*, csrf: bool):
    def deco(view):
        @wraps(view)
        def wrapped(request, *a, **kw):
            if not settings.ADMIN_PASSWORD_HASH:
                return _nostore(_err("admin disabled", 503))
            s = _session(request)
            if not s:
                return _nostore(_err("not logged in", 401))
            if csrf:
                if not origin_ok(request):
                    return _nostore(_err("bad origin", 403))
                if not hmac.compare_digest(request.headers.get("X-CSRF-Token", ""), s.csrf):
                    return _nostore(_err("bad csrf token", 403))
            request.admin_session = s
            return _nostore(view(request, *a, **kw))
        return csrf_exempt(wrapped)       # Django's CSRF middleware is replaced by the explicit check above
    return deco


@csrf_exempt
@require_POST
def login(request):
    if not settings.ADMIN_PASSWORD_HASH:
        return _nostore(_err("admin disabled", 503))
    if not origin_ok(request):
        return _nostore(_err("bad origin", 403))
    now, ip = timezone.now(), client_ip(request)
    wait = throttle(ip, now)
    if wait:                                          # decided BEFORE hashing: no free CPU for an attacker
        return _nostore(_err("too many attempts", 429, Retry_After=str(wait)))
    pw = _json(request).get("password")
    ok = isinstance(pw, str) and 0 < len(pw) <= MAX_PASSWORD_LEN and check_password(pw, settings.ADMIN_PASSWORD_HASH)
    LoginAttempt.objects.create(ip=ip, at=now, ok=ok)
    LoginAttempt.objects.filter(at__lt=now - timedelta(days=2)).delete()
    if not ok:
        return _nostore(_err("wrong password", 401))
    AdminSession.objects.filter(expires_at__lt=now).delete()
    token, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    AdminSession.objects.create(token_hash=hashlib.sha256(token.encode()).hexdigest(), csrf=csrf, created_at=now,
                                expires_at=now + timedelta(hours=settings.ADMIN_SESSION_HOURS))
    resp = JsonResponse({"csrf": csrf})
    resp.set_cookie(COOKIE, token, max_age=settings.ADMIN_SESSION_HOURS * 3600, httponly=True, samesite="Strict",
                    secure=settings.ADMIN_COOKIE_SECURE, path="/api/admin/")
    return _nostore(resp)


@admin_required(csrf=True)
@require_POST
def logout(request):
    request.admin_session.delete()
    resp = JsonResponse({"ok": True})
    resp.delete_cookie(COOKIE, path="/api/admin/", samesite="Strict")
    return resp


@admin_required(csrf=False)
@require_GET
def status(request):
    now = timezone.now()
    ws = WorkerStatus.objects.filter(pk=1).first()
    last = ws.last_seen if ws else None
    items = [{"id": i.id, "source": i.source, "state": i.state, "attempts": i.attempts, "error": i.last_error,
              "createdAt": int(i.created_at.timestamp() * 1000)} for i in Item.objects.order_by("-id")[:40]]
    return JsonResponse({
        "csrf": request.admin_session.csrf,
        "counts": services.counts(),
        "worker": {"lastSeen": last and int(last.timestamp() * 1000), "secondsAgo": last and int((now - last).total_seconds()),
                   "info": ws.last_info if ws else ""},
        "items": items,
    })


@admin_required(csrf=True)
@require_POST
def generate(request):
    count = _json(request).get("count", 1)
    if isinstance(count, bool) or not isinstance(count, int) or not 1 <= count <= 10:
        return _err("count must be an integer 1-10", 400)
    for _ in range(count):
        services.add_webcam_job()
    return JsonResponse({"queued": count})


@admin_required(csrf=True)
@require_POST
def requeue(request):
    item_id = _json(request).get("id")
    if isinstance(item_id, bool) or not isinstance(item_id, int):
        return _err("id must be an integer", 400)
    if not services.queue(item_id):
        return _err("not found or already queued/processing", 404)
    return JsonResponse({"ok": True})
