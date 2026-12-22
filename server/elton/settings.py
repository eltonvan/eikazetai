import os
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def env(name: str, default: str = "") -> str:
    return os.environ.get(name, default)


DEBUG = env("DEBUG", "0") == "1"
SECRET_KEY = env("DJANGO_SECRET_KEY") or ("dev-only-insecure-key" if DEBUG else "")
if not SECRET_KEY:
    raise RuntimeError("DJANGO_SECRET_KEY must be set when DEBUG is off")

ALLOWED_HOSTS = [h for h in env("ALLOWED_HOSTS", "localhost,127.0.0.1,testserver").split(",") if h]
SITE_ORIGIN = env("SITE_ORIGIN") or None  # CORS allowlist (single origin)
CSRF_TRUSTED_ORIGINS = [SITE_ORIGIN] if SITE_ORIGIN else []

DATA_DIR = Path(env("DATA_DIR", str(BASE_DIR / "data"))).resolve()
MEDIA_DIR = DATA_DIR / "media"
MEDIA_DIR.mkdir(parents=True, exist_ok=True)
WEB_DIST = env("WEB_DIST") or None
WORKER_TOKEN = env("WORKER_TOKEN") or None
METRICS_TOKEN = env("METRICS_TOKEN") or None   # bearer token for GET /metrics (Prometheus); unset = endpoint off
TELEGRAM_BOT_TOKEN = env("TELEGRAM_BOT_TOKEN") or None
TELEGRAM_OWNER_ID = int(env("TELEGRAM_OWNER_ID") or 0) or None
WEBCAM_AUTO_MINUTES = int(env("WEBCAM_AUTO_MINUTES", "20") or 0)   # when the worker is idle: one automatic story per N minutes (0 = off)
AUTO_REUSE_PERCENT = max(0, min(100, int(env("AUTO_REUSE_PERCENT", "60") or 0)))   # share of automatic stories that re-use one of the owner's own photos (rest: webcams)
AUTO_REUSE_POOL = max(1, int(env("AUTO_REUSE_POOL", "10") or 10))                  # ...picked from the owner's first N photos (kept on disk, never deleted)
GUEST_REVIEW = env("TELEGRAM_GUEST_REVIEW", "1") == "1"          # guests' photos wait for the owner's /show
GUEST_DAILY_LIMIT = int(env("TELEGRAM_GUEST_DAILY_LIMIT", "10") or 10)
TELEGRAM_API_BASE = env("TELEGRAM_API_BASE") or None   # tests only: fake Bot API
# Admin (Phase 6). The hash comes from `manage.py hashpassword`; the plain password never touches disk or the bundle.
ADMIN_PASSWORD_HASH = env("ADMIN_PASSWORD_HASH") or None
ADMIN_SESSION_HOURS = int(env("ADMIN_SESSION_HOURS", "12"))
# Behind cloudflared every request comes from the tunnel, so REMOTE_ADDR is useless for rate limiting.
# Set to CF-Connecting-IP ONLY if the app is reachable exclusively through the tunnel (otherwise it is spoofable).
CLIENT_IP_HEADER = env("CLIENT_IP_HEADER") or None
ADMIN_COOKIE_SECURE = not DEBUG
# The worker PC connects over Tailscale, never through the public tunnel. Requests that arrived via Cloudflare carry
# Cf-* headers (Cloudflare always sets them), so /api/worker/* is hidden (404) from them even if WORKER_TOKEN leaks.
BLOCK_WORKER_VIA_TUNNEL = env("BLOCK_WORKER_VIA_TUNNEL", "1") == "1"
MAX_UPLOAD_BYTES = int(env("MAX_UPLOAD_MB", "15")) * 1024 * 1024
DATA_UPLOAD_MAX_MEMORY_SIZE = MAX_UPLOAD_BYTES

INSTALLED_APPS = [
    "django.contrib.contenttypes",
    "gallery",
]

MIDDLEWARE = [
    "gallery.middleware.tunnel_guard",
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "gallery.middleware.SiteHeadersMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "elton.urls"
ASGI_APPLICATION = "elton.asgi.application"
TEMPLATES: list = []

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": DATA_DIR / "elton.db",
        "OPTIONS": {
            "transaction_mode": "IMMEDIATE",
            "init_command": "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;",
        },
    }
}
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
USE_TZ = True
TIME_ZONE = "UTC"

# Passwords (admin, Phase 6): argon2id first.
PASSWORD_HASHERS = ["django.contrib.auth.hashers.Argon2PasswordHasher"]

# Hardening (applies in production; harmless in dev)
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = "no-referrer"
X_FRAME_OPTIONS = "DENY"
SECURE_CROSS_ORIGIN_OPENER_POLICY = "same-origin"
if not DEBUG:
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")  # behind cloudflared
    SESSION_COOKIE_SECURE = CSRF_COOKIE_SECURE = True

if WEB_DIST and Path(WEB_DIST).is_dir():
    WHITENOISE_ROOT = WEB_DIST
    WHITENOISE_INDEX_FILE = True
    WHITENOISE_MAX_AGE = 0
