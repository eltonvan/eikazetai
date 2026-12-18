import sqlite3
import tarfile
import tempfile
from datetime import datetime
from pathlib import Path

from django.conf import settings
from django.core.management.base import BaseCommand
from django.db import connection


class Command(BaseCommand):
    help = ("Consistent snapshot of DATA_DIR (SQLite online-backup API, safe while the server runs + media files) into "
            "DEST/elton-<time>.tar.gz; keeps the newest KEEP archives. Secrets (.env) are NOT included.")

    def add_arguments(self, parser):
        parser.add_argument("--dest", required=True)
        parser.add_argument("--keep", type=int, default=14)

    def handle(self, *args, dest, keep, **kw):
        out = Path(dest); out.mkdir(parents=True, exist_ok=True)
        name = out / f"elton-{datetime.now():%Y%m%d-%H%M%S}.tar.gz"
        tmp = name.with_suffix(".part")
        with tempfile.TemporaryDirectory() as td:
            snap = Path(td) / "elton.db"
            connection.ensure_connection()
            dst = sqlite3.connect(snap)
            with dst:
                connection.connection.backup(dst)       # the live connection's online backup: consistent with writers active (WAL)
            dst.close()
            with tarfile.open(tmp, "w:gz") as tar:
                tar.add(snap, arcname="elton.db")
                if settings.MEDIA_DIR.is_dir():
                    tar.add(settings.MEDIA_DIR, arcname="media")
        tmp.chmod(0o600); tmp.rename(name)
        old = sorted(out.glob("elton-*.tar.gz"))[:-keep] if keep > 0 else []
        for p in old:
            p.unlink()
        self.stdout.write(f"backup written: {name} ({name.stat().st_size // 1024} KB); pruned {len(old)}")
