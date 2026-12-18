import logging

from django.core.management.base import BaseCommand

from gallery import bot


class Command(BaseCommand):
    help = "Run the owner-only Telegram bot (long polling). Separate process from the web server."

    def handle(self, *args, **kw):
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
        bot.run()
