"""Worker API (the home GPU PC). Bearer-token auth, constant-time compare, not browser-callable (no CORS, no cookies)."""
import hmac
import json
from functools import wraps

from django.conf import settings
from django.http import HttpResponse, JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_POST

from . import media, services
from .models import Item

MAX_STREAM = 20_000
MAX_DESC = 8_000
MAX_TRANSLATION = 4_000


def worker_auth(view):
    @csrf_exempt
    @require_POST
    @wraps(view)
    def wrapped(request, *a, **kw):
        expected = settings.WORKER_TOKEN
        if not expected:
            return JsonResponse({"error": "worker API disabled (WORKER_TOKEN unset)"}, status=503)
        header = request.headers.get("Authorization", "")
        given = header[7:] if header.startswith("Bearer ") else ""
        if not hmac.compare_digest(given.encode(), expected.encode()):
            return JsonResponse({"error": "unauthorized"}, status=401)
        services.touch_worker(request.headers.get("X-Worker-Info", ""))
        return view(request, *a, **kw)
    return wrapped


def _json(request) -> dict:
    try:
        d = json.loads(request.body or b"{}")
        return d if isinstance(d, dict) else {}
    except ValueError:
        return {}


def _ids(d):
    try:
        return int(d.get("id")), str(d.get("token", ""))
    except (TypeError, ValueError):
        return None, ""


@worker_auth
def claim(request):
    item = services.claim()
    if not item:
        return HttpResponse(status=204)
    job = {
        "id": item.id, "token": item.lease_token, "attempt": item.attempts,
        "kind": "webcam" if item.source == "webcam" else "image",
        "leaseUntil": int(item.lease_until.timestamp() * 1000),
    }
    if item.raw_file:
        job["rawUrl"] = f"/media/{item.raw_file}"
    return JsonResponse(job)


@worker_auth
def heartbeat(request):
    item_id, token = _ids(_json(request))
    if item_id is None or not services.heartbeat(item_id, token):
        return JsonResponse({"error": "lease lost"}, status=409)
    return JsonResponse({"ok": True})


@worker_auth
def complete(request):
    """multipart: id, token, stream, description, image (file); optional: audio (ogg file), lang, voice"""
    item_id, token = _ids(request.POST)
    stream = (request.POST.get("stream") or "").strip()
    desc = (request.POST.get("description") or "").strip()
    f = request.FILES.get("image")
    if item_id is None or not stream or not f:
        return JsonResponse({"error": "id, stream and image are required"}, status=400)
    if len(stream) > MAX_STREAM or len(desc) > MAX_DESC or f.size > settings.MAX_UPLOAD_BYTES:
        return JsonResponse({"error": "too large"}, status=413)
    translation = (request.POST.get("translation") or "").strip()[:MAX_TRANSLATION] or None
    lang = (request.POST.get("lang") or "").strip()[:12] or None
    voice = (request.POST.get("voice") or "").strip()[:60] or None
    original = request.FILES.get("original")
    if original is not None and not Item.objects.filter(id=item_id, source=Item.Source.WEBCAM).exists():
        original = None                                  # only webcam jobs have a still to publish
    credit = (request.POST.get("credit") or "").strip()[:200] or None
    audio = request.FILES.get("audio")
    if audio is not None and audio.size > media.MAX_AUDIO_BYTES:
        return JsonResponse({"error": "audio too large"}, status=413)
    try:
        name, aspect = media.save_image(f.read(), 768)
    except media.MediaError:
        return JsonResponse({"error": "image not decodable"}, status=400)
    raw_name = None
    if original is not None:
        if original.size > settings.MAX_UPLOAD_BYTES:
            media.remove(name)
            return JsonResponse({"error": "too large"}, status=413)
        try:
            raw_name, _ = media.save_image(original.read(), 768)
        except media.MediaError:
            media.remove(name)
            return JsonResponse({"error": "original not decodable"}, status=400)
    audio_name = None
    if audio is not None:
        try:
            audio_name = media.save_audio(audio.read())
        except media.MediaError:
            media.remove(name); media.remove(raw_name)
            return JsonResponse({"error": "audio must be an ogg file"}, status=400)
    if not services.complete(item_id, token, stream=stream, description=desc, processed_file=name, aspect=aspect,
                             audio_file=audio_name, lang=lang, voice=voice, translation=translation, raw_file=raw_name, credit=credit):
        media.remove(name); media.remove(audio_name); media.remove(raw_name)
        return JsonResponse({"error": "lease lost"}, status=409)
    return JsonResponse({"ok": True})


@worker_auth
def fail(request):
    d = _json(request)
    item_id, token = _ids(d)
    new = services.fail(item_id, token, str(d.get("error", "unknown"))) if item_id is not None else None
    if new is None:
        return JsonResponse({"error": "lease lost"}, status=409)
    return JsonResponse({"state": new})
