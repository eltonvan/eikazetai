"""The one place item state changes happen. Bot, worker API and admin all go through here."""
import random
import uuid
from datetime import timedelta

from django.conf import settings
from django.db import transaction
from django.db.models import Count, Q
from django.utils import timezone

from .models import Item, WorkerStatus

MAX_ATTEMPTS = 3
LEASE = timedelta(minutes=15)
S = Item.State


def to_public(i: Item) -> dict:
    """Public projection: never exposes description, errors, attempts or leases."""
    done = i.state == S.PROCESSED
    out = {"id": i.id, "state": i.state, "source": i.source, "aspect": i.aspect}
    if i.raw_file:
        out["rawUrl"] = f"/media/{i.raw_file}"
    if done and i.processed_file:
        out["processedUrl"] = f"/media/{i.processed_file}"
    if done and i.stream:
        out["stream"] = i.stream
    if i.raw_file and i.credit:
        out["credit"] = i.credit
    if done and i.translation:
        out["translation"] = i.translation
    if done and i.audio_file:
        out["audioUrl"] = f"/media/{i.audio_file}"
    if done and i.lang:
        out["lang"] = i.lang
    out["createdAt"] = int(i.created_at.timestamp() * 1000)
    out["presentCount"] = i.present_count
    return out


def list_public() -> list[dict]:
    # webcam items are invisible until processed (their original still, if any, arrives together with the result)
    qs = Item.objects.filter(hidden=False).exclude(source=Item.Source.WEBCAM, state__in=[s for s in S.values if s != S.PROCESSED])
    return [to_public(i) for i in qs]


def add_raw(source: str, raw_file: str, aspect: float, *, uploader: int | None = None, hold: bool = False) -> Item:
    """hold=True: stays hidden and unqueued until the owner approves it (guest uploads)."""
    item = Item.objects.create(source=source, state=S.NEW, aspect=aspect, raw_file=raw_file, created_at=timezone.now(),
                               uploader=uploader, hidden=hold)
    if source == Item.Source.TELEGRAM and not hold:  # photos auto-queue
        queue(item.id)
        item.refresh_from_db()
    return item


def add_webcam_job() -> Item:
    return Item.objects.create(source=Item.Source.WEBCAM, state=S.QUEUED, created_at=timezone.now())


def add_processed(*, source: str, processed_file: str, aspect: float, stream: str,
                  raw_file: str | None = None, description: str | None = None) -> Item:
    now = timezone.now()
    item = Item.objects.create(source=source, state=S.PROCESSED, aspect=aspect, raw_file=raw_file,
                               processed_file=processed_file, stream=stream, description=description,
                               created_at=now, processed_at=now)
    return item


def queue(item_id: int) -> bool:
    return bool(Item.objects.filter(id=item_id, state__in=[S.NEW, S.FAILED, S.PROCESSED]).update(
        state=S.QUEUED, attempts=0, lease_until=None, last_error=None))


@transaction.atomic
def sweep_leases() -> int:
    now = timezone.now()
    expired = Item.objects.filter(state=S.PROCESSING, lease_until__lt=now)
    failed = expired.filter(attempts__gte=MAX_ATTEMPTS).update(state=S.FAILED, lease_until=None, last_error="lease expired")
    requeued = Item.objects.filter(state=S.PROCESSING, lease_until__lt=now).update(state=S.QUEUED, lease_until=None)
    return failed + requeued


def counts() -> dict[str, int]:
    out = {s: 0 for s in S.values}
    for i in Item.objects.values_list("state", flat=True):
        out[i] += 1
    return out


# ---- worker protocol -------------------------------------------------------------------------

def touch_worker(info: str = "") -> None:
    WorkerStatus.objects.update_or_create(pk=1, defaults={"last_seen": timezone.now(), "last_info": info[:200]})


def _reuse_pool() -> list[Item]:
    """The owner's first AUTO_REUSE_POOL photos (originals only, shown on the site, still on disk)."""
    qs = Item.objects.filter(source=Item.Source.TELEGRAM, rerun_of__isnull=True, hidden=False, raw_file__isnull=False)
    if settings.TELEGRAM_OWNER_ID:
        qs = qs.filter(uploader__in=[settings.TELEGRAM_OWNER_ID])
    return list(qs.order_by("id")[:settings.AUTO_REUSE_POOL])


def _auto_job() -> None:
    """The automatic feed: when the worker asks for work and nothing is queued, make one job (at most one per
    WEBCAM_AUTO_MINUTES; 0 = off). At least AUTO_REUSE_PERCENT of them re-run one of the owner's own photos (a new
    fruit with a new story, same picture file); the others look through a public camera."""
    minutes = settings.WEBCAM_AUTO_MINUTES
    if minutes <= 0 or Item.objects.filter(state=S.QUEUED).exists():
        return
    auto = Item.objects.filter(Q(source=Item.Source.WEBCAM) | Q(rerun_of__isnull=False))
    since = timezone.now() - timedelta(minutes=minutes)
    if auto.filter(created_at__gte=since).exists():
        return
    pool = _reuse_pool()
    recent = list(auto.order_by("-id").values_list("rerun_of", flat=True)[:10])
    reruns = sum(1 for r in recent if r is not None)
    if pool and reruns * 100 < settings.AUTO_REUSE_PERCENT * (len(recent) + 1):
        used = dict(Item.objects.filter(rerun_of__in=[p.id for p in pool]).values_list("rerun_of").annotate(n=Count("id")))
        least = min(used.get(p.id, 0) for p in pool)
        src = random.choice([p for p in pool if used.get(p.id, 0) == least])      # the one re-run the fewest times
        Item.objects.create(source=Item.Source.TELEGRAM, state=S.QUEUED, aspect=src.aspect, raw_file=src.raw_file,
                            rerun_of=src.id, created_at=timezone.now())
    else:
        add_webcam_job()


@transaction.atomic
def claim() -> Item | None:
    """Lease the oldest queued item. Compare-and-swap on state so two workers can never get the same job."""
    sweep_leases()
    _auto_job()
    for cand in Item.objects.filter(state=S.QUEUED).order_by("id")[:5]:
        token = str(uuid.uuid4())
        n = Item.objects.filter(id=cand.id, state=S.QUEUED).update(
            state=S.PROCESSING, attempts=cand.attempts + 1, lease_until=timezone.now() + LEASE, lease_token=token)
        if n:
            return Item.objects.get(id=cand.id)
    return None


def heartbeat(item_id: int, token: str) -> bool:
    return bool(Item.objects.filter(id=item_id, state=S.PROCESSING, lease_token=token).update(
        lease_until=timezone.now() + LEASE))


def complete(item_id: int, token: str, *, stream: str, description: str, processed_file: str, aspect: float | None,
             audio_file: str | None = None, lang: str | None = None, voice: str | None = None,
             translation: str | None = None, raw_file: str | None = None, credit: str | None = None) -> Item | None:
    """Returns the item, or None if the lease is gone (expired and re-leased, or already completed)."""
    now = timezone.now()
    item = Item.objects.filter(id=item_id, state=S.PROCESSING, lease_token=token).first()
    if not item:
        return None
    first_visible = item.source == Item.Source.WEBCAM  # webcam items are invisible until now
    Item.objects.filter(id=item_id, lease_token=token).update(
        state=S.PROCESSED, stream=stream, description=description, processed_file=processed_file,
        audio_file=audio_file, lang=lang, voice=voice, translation=translation,
        **({"raw_file": raw_file, "credit": credit} if raw_file and first_visible else {}),   # webcam still, only for webcam jobs
        # webcam items: the processed image defines the aspect (it is made from the still, same shape)
        aspect=aspect if (first_visible and aspect) else item.aspect,
        processed_at=now, lease_until=None, lease_token=None, last_error=None)
    item.refresh_from_db()
    return item


def fail(item_id: int, token: str, error: str) -> str | None:
    """Back to queued, or failed after MAX_ATTEMPTS. Returns the new state, or None if the lease is gone."""
    item = Item.objects.filter(id=item_id, state=S.PROCESSING, lease_token=token).first()
    if not item:
        return None
    new = S.FAILED if item.attempts >= MAX_ATTEMPTS else S.QUEUED
    Item.objects.filter(id=item_id).update(state=new, lease_until=None, lease_token=None, last_error=error[:2000])
    return new
