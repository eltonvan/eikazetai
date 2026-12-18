import tarfile
from pathlib import Path

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError


class Command(BaseCommand):
    help = "Restore a backup archive into DATA_DIR. Refuses to touch a non-empty data dir unless --force. Stop the server first."

    def add_arguments(self, parser):
        parser.add_argument("archive")
        parser.add_argument("--force", action="store_true")

    def handle(self, *args, archive, force, **kw):
        data = Path(settings.DATA_DIR)
        if (data / "elton.db").exists() and not force:
            raise CommandError(f"{data}/elton.db exists; stop the server and pass --force to overwrite")
        with tarfile.open(archive, "r:gz") as tar:
            for m in tar.getmembers():                  # refuse path tricks and anything that is not a plain file/dir
                p = Path(m.name)
                if p.is_absolute() or ".." in p.parts or not (m.isfile() or m.isdir()) or p.parts[0] not in ("elton.db", "media"):
                    raise CommandError(f"unexpected entry in archive: {m.name}")
            for ext in ("-wal", "-shm"):
                (data / f"elton.db{ext}").unlink(missing_ok=True)
            tar.extractall(data, filter="data")
        self.stdout.write(f"restored into {data}")
