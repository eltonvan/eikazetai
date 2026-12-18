"""What the Telegram commands *do*. Sync, no Telegram imports, unit-testable. All state changes go via services."""
from datetime import timedelta

from django.conf import settings
from django.utils import timezone

from . import media, services
from .models import BotUser, Item, WorkerStatus

MAX_GENERATE = 10


def add_photo(data: bytes, uploader: int | None = None, hold: bool = False) -> Item:
    """Photo -> stored (EXIF stripped, downscaled) -> item `new` -> auto-queued (or held for the owner's approval)."""
    name, aspect = media.save_image(data)
    return services.add_raw(Item.Source.TELEGRAM, name, aspect, uploader=uploader, hold=hold)


# ---- who may post ----
def role(user_id: int, owner_id: int) -> str:
    if user_id == owner_id:
        return "owner"
    return "guest" if BotUser.objects.filter(telegram_id=user_id, allowed=True).exists() else "stranger"


def guest_over_limit(user_id: int, limit: int) -> bool:
    since = timezone.now() - timedelta(hours=24)
    return Item.objects.filter(uploader=user_id, created_at__gte=since).count() >= limit


def note_stranger(user_id: int, name: str, max_rows: int = 500, max_notices_per_hour: int = 5) -> bool:
    """Remember a stranger (bounded) and say whether the owner should be told about them now (once per person, rate limited)."""
    u = BotUser.objects.filter(telegram_id=user_id).first()
    if u is None:
        if BotUser.objects.count() >= max_rows:
            return False
        u = BotUser.objects.create(telegram_id=user_id, name=name[:120], first_seen=timezone.now())
    if u.notified_owner:
        return False
    recent = BotUser.objects.filter(notified_owner=True, first_seen__gte=timezone.now() - timedelta(hours=1)).count()
    if recent >= max_notices_per_hour:
        return False
    u.notified_owner = True
    u.save(update_fields=["notified_owner"])
    return True


def allow(arg: str | None, owner_id: int) -> str:
    try:
        uid = int(arg or "")
    except ValueError:
        return "usage: /allow TELEGRAM_ID   (the number from the notice I send when someone writes to me)"
    if uid == owner_id:
        return "that is you"
    u, _ = BotUser.objects.get_or_create(telegram_id=uid, defaults={"first_seen": timezone.now()})
    u.allowed = True
    u.save(update_fields=["allowed"])
    return f"{uid} may now send photos (held for your approval: use /show ID)" if settings.GUEST_REVIEW else f"{uid} may now send photos"


def deny(arg: str | None) -> str:
    try:
        uid = int(arg or "")
    except ValueError:
        return "usage: /deny TELEGRAM_ID"
    n = BotUser.objects.filter(telegram_id=uid).update(allowed=False)
    return f"{uid} can no longer post" if n else f"{uid} was not on the list"


def guests() -> str:
    g = list(BotUser.objects.filter(allowed=True))
    return "allowed guests:\n" + "\n".join(f"{u.telegram_id} {u.name}".strip() for u in g) if g else "no guests allowed yet"


def hide(arg: str | None) -> str:
    try:
        item_id = int(arg or "")
    except ValueError:
        return "usage: /hide ID"
    return f"#{item_id} hidden from the site" if Item.objects.filter(id=item_id).update(hidden=True) else f"#{item_id} not found"


def show(arg: str | None) -> str:
    """Approve a held/hidden item: visible again, and queued for the worker if it was never processed."""
    try:
        item_id = int(arg or "")
    except ValueError:
        return "usage: /show ID"
    if not Item.objects.filter(id=item_id).update(hidden=False):
        return f"#{item_id} not found"
    services.queue(item_id) if Item.objects.filter(id=item_id, state=Item.State.NEW).exists() else None
    return f"#{item_id} is on the site"


def status_text() -> str:
    c = services.counts()
    ws = WorkerStatus.objects.filter(pk=1).first()
    if ws and ws.last_seen:
        mins = int((timezone.now() - ws.last_seen).total_seconds() // 60)
        worker = "worker seen just now" if mins < 1 else f"worker last seen {mins} min ago" if mins < 120 else f"worker last seen {mins // 60} h ago"
    else:
        worker = "worker has never connected"
    return (f"queued {c['queued']} · processing {c['processing']} · processed {c['processed']} · "
            f"new {c['new']} · failed {c['failed']}\n{worker}")


def generate(arg: str | None) -> str:
    try:
        n = int(arg) if arg else 1
    except ValueError:
        return "usage: /generate N"
    if not 1 <= n <= MAX_GENERATE:
        return f"N must be 1-{MAX_GENERATE}"
    for _ in range(n):
        services.add_webcam_job()
    return f"queued {n} webcam job{'s' if n != 1 else ''}"


def requeue(arg: str | None) -> str:
    try:
        item_id = int(arg or "")
    except ValueError:
        return "usage: /requeue ID"
    return f"item {item_id} requeued" if services.queue(item_id) else f"item {item_id} not found or already queued/processing"


HELP = ("Send me a photo and it goes on the tree (photos only; videos are not supported yet).\n"
        "/status · /generate N · /requeue ID · /hide ID · /show ID · /allow ID · /deny ID · /guests")
GUEST_HELP = "Send a photo; the artist will look at it before it goes on the tree. Photos only for now."
