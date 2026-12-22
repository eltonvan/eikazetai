from django.urls import path, re_path

from . import admin_api, admin_page, metrics, views, worker_api

urlpatterns = [
    path("api/health", views.health),
    path("metrics", metrics.metrics),
    path("api/items", views.items),
    path("api/events", views.sse),
    path("api/worker/claim", worker_api.claim),
    path("api/worker/heartbeat", worker_api.heartbeat),
    path("api/worker/complete", worker_api.complete),
    path("api/worker/fail", worker_api.fail),
    path("admin", admin_page.admin_page),
    path("api/admin/login", admin_api.login),
    path("api/admin/logout", admin_api.logout),
    path("api/admin/status", admin_api.status),
    path("api/admin/generate", admin_api.generate),
    path("api/admin/requeue", admin_api.requeue),
    re_path(r"^media/(?P<name>[^/]+)$", views.media),
]
