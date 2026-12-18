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
    description = models.TextField(null=True, blank=True)  # private
    stream = models.TextField(null=True, blank=True)
    attempts = models.IntegerField(default=0)
    lease_until = models.DateTimeField(null=True, blank=True)
    lease_token = models.CharField(max_length=36, null=True, blank=True)  # private; stale workers can't complete
    last_error = models.TextField(null=True, blank=True)  # private
    created_at = models.DateTimeField()
    processed_at = models.DateTimeField(null=True, blank=True)
    last_presented_at = models.DateTimeField(null=True, blank=True)
    present_count = models.IntegerField(default=0)

    class Meta:
        ordering = ["id"]


class WorkerStatus(models.Model):
    """Singleton (pk=1): when the PC last talked to us."""
    last_seen = models.DateTimeField(null=True)
    last_info = models.CharField(max_length=200, blank=True, default="")
