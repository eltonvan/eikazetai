import asyncio
import json
import re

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
    """GET /api/events — async view; needs an ASGI server (uvicorn)."""
    sub = events.subscribe()
    _, q = sub

    async def stream():
        try:
            yield b"retry: 3000\n\n"
            while True:
                try:
                    kind, payload = await asyncio.wait_for(q.get(), timeout=25)
                    yield f"event: {kind}\ndata: {json.dumps(payload)}\n\n".encode()
                except asyncio.TimeoutError:
                    yield b": ping\n\n"
        finally:
            events.unsubscribe(sub)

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
    resp = FileResponse(open(path, "rb"), content_type="image/jpeg")
    resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    return resp
