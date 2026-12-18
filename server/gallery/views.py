import asyncio
import json
import re

from asgiref.sync import sync_to_async
from django.conf import settings
from django.http import FileResponse, Http404, HttpResponse, JsonResponse, StreamingHttpResponse
from django.views.decorators.http import require_GET

from . import events, services
from .media import SAFE_NAME


@require_GET
def health(request):
    return JsonResponse({"ok": True})


@require_GET
def items(request):
    resp = JsonResponse(services.list_public(), safe=False)
    resp.headers["Cache-Control"] = "public, max-age=5"
    return resp


async def sse(request):
    """GET /api/events — async view; needs an ASGI server (uvicorn). Emits item.new / item.processed."""
    known = await sync_to_async(events.snapshot)()

    async def stream():
        yield b"retry: 3000\n\n"
        idle = 0.0
        while True:
            await asyncio.sleep(events.TICK_SECONDS)
            sent = False
            for kind, payload in await sync_to_async(events.diff)(known):
                yield f"event: {kind}\ndata: {json.dumps(payload)}\n\n".encode()
                sent = True
            idle = 0.0 if sent else idle + events.TICK_SECONDS
            if idle >= 25:
                yield b": ping\n\n"
                idle = 0.0

    resp = StreamingHttpResponse(stream(), content_type="text/event-stream")
    resp.headers["Cache-Control"] = "no-cache, no-transform"
    resp.headers["X-Accel-Buffering"] = "no"
    return resp


@require_GET
def media(request, name: str):
    if not SAFE_NAME.match(name):
        raise Http404
    path = settings.MEDIA_DIR / name
    if not path.is_file():
        raise Http404
    resp = FileResponse(open(path, "rb"), content_type="audio/ogg" if name.endswith(".ogg") else "image/jpeg")
    resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    return resp
