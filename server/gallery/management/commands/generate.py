from django.core.management.base import BaseCommand

from gallery import services


class Command(BaseCommand):
    help = "Queue N webcam jobs (same code path the Telegram /generate and admin page will use)."

    def add_arguments(self, parser):
        parser.add_argument("count", type=int)

    def handle(self, *args, count, **kw):
        for _ in range(count):
            services.add_webcam_job()
        self.stdout.write(f"queued {count} webcam jobs")
