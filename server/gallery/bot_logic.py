"""What the Telegram commands *do*. Sync, no Telegram imports, unit-testable. All state changes go via services."""
from django.utils import timezone

from . import media, services
from .models import Item, WorkerStatus

MAX_GENERATE = 10


def add_photo(data: bytes) -> Item:
    """Owner photo -> stored (EXIF stripped, downscaled) -> item `new` -> auto-queued."""
    name, aspect = media.save_image(data)
    return services.add_raw(Item.Source.TELEGRAM, name, aspect)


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


HELP = "Send me a photo and it goes on the tree.\n/status · /generate N · /requeue ID"
