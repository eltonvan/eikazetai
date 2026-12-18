from django.urls import path, re_path

from . import views, worker_api

urlpatterns = [
    path("api/health", views.health),
    path("api/items", views.items),
    path("api/events", views.sse),
    path("api/worker/claim", worker_api.claim),
    path("api/worker/heartbeat", worker_api.heartbeat),
    path("api/worker/complete", worker_api.complete),
    path("api/worker/fail", worker_api.fail),
    re_path(r"^media/(?P<name>[^/]+)$", views.media),
]
