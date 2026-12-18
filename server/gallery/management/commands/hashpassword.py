import getpass

from django.contrib.auth.hashers import make_password
from django.core.management.base import BaseCommand, CommandError


class Command(BaseCommand):
    help = "Prompt for the admin password and print the argon2id hash for ADMIN_PASSWORD_HASH (the plain password is never stored)."

    def handle(self, *args, **kw):
        a, b = getpass.getpass("admin password: "), getpass.getpass("again: ")
        if a != b:
            raise CommandError("passwords differ")
        if len(a) < 12:
            raise CommandError("use at least 12 characters (this is a public login page)")
        h = make_password(a, hasher="argon2")
        self.stdout.write("\nPut this in server/.env (single quotes: the hash contains $):\n")
        self.stdout.write(f"ADMIN_PASSWORD_HASH='{h}'\n")
        self.stdout.write("In docker-compose.yml each $ must be written $$.\n")
