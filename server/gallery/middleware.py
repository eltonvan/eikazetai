from asgiref.sync import iscoroutinefunction, markcoroutinefunction
from django.conf import settings
from django.http import HttpResponseNotFound
from django.utils.decorators import sync_and_async_middleware

CSP = (
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; "
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
)


def _decorate(request, response):
    response.headers["Content-Security-Policy"] = CSP
    origin = request.headers.get("Origin")
    if origin and settings.SITE_ORIGIN and origin == settings.SITE_ORIGIN:
        response.headers["Access-Control-Allow-Origin"] = origin
        response.headers["Vary"] = "Origin"
    return response


class SiteHeadersMiddleware:
    """CSP on every response; CORS only for the configured site origin. Sync + async capable (SSE)."""

    sync_capable = True
    async_capable = True

    def __init__(self, get_response):
        self.get_response = get_response
        if iscoroutinefunction(get_response):
            markcoroutinefunction(self)

    def __call__(self, request):
        if iscoroutinefunction(self.get_response):
            return self.__acall__(request)
        return _decorate(request, self.get_response(request))

    async def __acall__(self, request):
        return _decorate(request, await self.get_response(request))


CF_HEADERS = ("CF-Connecting-IP", "CF-Ray", "CF-Visitor", "CDN-Loop")


def _via_tunnel_to_worker_api(request) -> bool:
    return (settings.BLOCK_WORKER_VIA_TUNNEL and request.path.startswith(("/api/worker/", "/metrics"))
            and any(h in request.headers for h in CF_HEADERS))


@sync_and_async_middleware
def tunnel_guard(get_response):
    """Hide the worker API and /metrics from anything that came in through the public Cloudflare tunnel."""
    if iscoroutinefunction(get_response):
        async def mw(request):
            return HttpResponseNotFound() if _via_tunnel_to_worker_api(request) else await get_response(request)
    else:
        def mw(request):
            return HttpResponseNotFound() if _via_tunnel_to_worker_api(request) else get_response(request)
    return mw
