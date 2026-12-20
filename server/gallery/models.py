from django.db import models


class Item(models.Model):
    class State(models.TextChoices):
        NEW = "new"
        QUEUED = "queued"
        PROCESSING = "processing"
        PROCESSED = "processed"
        FAILED = "failed"

    class Source(models.TextChoices):
        TELEGRAM = "telegram"
        WEBCAM = "webcam"
        SEED = "seed"

    source = models.CharField(max_length=10, choices=Source.choices)
    state = models.CharField(max_length=10, choices=State.choices, db_index=True)
    aspect = models.FloatField(default=1)
    raw_file = models.CharField(max_length=80, null=True, blank=True)
    processed_file = models.CharField(max_length=80, null=True, blank=True)
    audio_file = models.CharField(max_length=80, null=True, blank=True)   # whispered stream (OGG), optional
    lang = models.CharField(max_length=12, null=True, blank=True)          # BCP-47-ish, e.g. 'he', 'en'
    voice = models.CharField(max_length=60, null=True, blank=True)         # persona id (private)
    description = models.TextField(null=True, blank=True)  # private
    stream = models.TextField(null=True, blank=True)
    credit = models.CharField(max_length=200, null=True, blank=True)        # attribution for a published webcam still (CC BY etc.)
    translation = models.TextField(null=True, blank=True)                   # English rendering of a non-English stream
    attempts = models.IntegerField(default=0)
    lease_until = models.DateTimeField(null=True, blank=True)
    lease_token = models.CharField(max_length=36, null=True, blank=True)  # private; stale workers can't complete
    last_error = models.TextField(null=True, blank=True)  # private
    created_at = models.DateTimeField()
    processed_at = models.DateTimeField(null=True, blank=True)
    last_presented_at = models.DateTimeField(null=True, blank=True)
    present_count = models.IntegerField(default=0)
    uploader = models.BigIntegerField(null=True, blank=True, db_index=True)   # Telegram user id (private)
    rerun_of = models.IntegerField(null=True, blank=True, db_index=True)      # automatic re-run of an owner photo: id of the original item (private)
    hidden = models.BooleanField(default=False)                                # held back / hidden by the owner

    class Meta:
        ordering = ["id"]


class BotUser(models.Model):
    """Someone who has messaged the bot. Only `allowed` guests (added by the owner, by immutable Telegram id) can post."""
    telegram_id = models.BigIntegerField(unique=True)
    name = models.CharField(max_length=120, blank=True, default="")
    allowed = models.BooleanField(default=False)
    first_seen = models.DateTimeField()
    notified_owner = models.BooleanField(default=False)


class WorkerStatus(models.Model):
    """Singleton (pk=1): when the PC last talked to us."""
    last_seen = models.DateTimeField(null=True)
    last_info = models.CharField(max_length=200, blank=True, default="")


class AdminSession(models.Model):
    """Server-side admin session. The cookie holds a random token; only its sha256 is stored here."""
    token_hash = models.CharField(max_length=64, unique=True)
    csrf = models.CharField(max_length=64)
    created_at = models.DateTimeField()
    expires_at = models.DateTimeField(db_index=True)


class LoginAttempt(models.Model):
    ip = models.CharField(max_length=64, db_index=True)
    at = models.DateTimeField(db_index=True)
    ok = models.BooleanField()
