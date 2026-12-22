"""Prometheus metrics for the home monitoring stack (GET /metrics, plain-text exposition format).

Auth: Bearer METRICS_TOKEN (a different secret from WORKER_TOKEN). Unset = endpoint disabled (503).
Hidden from the public Cloudflare tunnel (see middleware.tunnel_guard): scrape it over the docker network / Tailscale.
Reading this never touches WorkerStatus, so a scrape can't make a dead worker look alive.

Deliberately no "oldest queued item age": items have no queued-at timestamp, so a requeued old item would look stuck.
Alert on `elton_items{state="queued"} > 0` together with a stale worker or a stale `elton_last_processed_age_seconds`.
"""
import hmac

from django.conf import settings
from django.db.models import Count, Max
from django.http import HttpResponse, JsonResponse
from django.utils import timezone
from django.views.decorators.http import require_GET

from .models import Item, WorkerStatus

CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8"


def _label(value: str) -> str:
    return value.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")


def render() -> str:
    now = timezone.now()
    by_state = {s: 0 for s in Item.State.values}
    by_state.update({r["state"]: r["n"] for r in Item.objects.values("state").annotate(n=Count("id"))})
    overdue = Item.objects.filter(state=Item.State.PROCESSING, lease_until__lt=now).count()
    last_done = Item.objects.aggregate(t=Max("processed_at"))["t"]
    ws = WorkerStatus.objects.filter(pk=1).first()

    out = ["# HELP elton_items Items by state.", "# TYPE elton_items gauge"]
    out += [f'elton_items{{state="{s}"}} {n}' for s, n in by_state.items()]
    out += ["# HELP elton_processing_overdue Items still 'processing' whose lease has expired (worker died mid-job).",
            "# TYPE elton_processing_overdue gauge", f"elton_processing_overdue {overdue}"]
    if last_done:
        out += ["# HELP elton_last_processed_age_seconds Seconds since an item was last completed.",
                "# TYPE elton_last_processed_age_seconds gauge",
                f"elton_last_processed_age_seconds {int((now - last_done).total_seconds())}"]
    if ws and ws.last_seen:
        out += ["# HELP elton_worker_last_seen_age_seconds Seconds since the worker PC last called the API (it polls every ~20 s).",
                "# TYPE elton_worker_last_seen_age_seconds gauge",
                f"elton_worker_last_seen_age_seconds {int((now - ws.last_seen).total_seconds())}",
                "# HELP elton_worker_info What the worker reported about itself (X-Worker-Info).",
                "# TYPE elton_worker_info gauge", f'elton_worker_info{{info="{_label(ws.last_info)}"}} 1']
    return "\n".join(out) + "\n"


@require_GET
def metrics(request):
    expected = settings.METRICS_TOKEN
    if not expected:
        return JsonResponse({"error": "metrics disabled (METRICS_TOKEN unset)"}, status=503)
    header = request.headers.get("Authorization", "")
    given = header[7:] if header.startswith("Bearer ") else ""
    if not hmac.compare_digest(given.encode(), expected.encode()):
        return JsonResponse({"error": "unauthorized"}, status=401)
    return HttpResponse(render(), content_type=CONTENT_TYPE)
