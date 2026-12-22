import os
import tempfile

os.environ["DEBUG"] = "1"
os.environ["DATA_DIR"] = tempfile.mkdtemp(prefix="elton-test-")
os.environ["SITE_ORIGIN"] = "https://site.example"
os.environ["WORKER_TOKEN"] = "test-worker-token"
os.environ["METRICS_TOKEN"] = "test-metrics-token"
os.environ.pop("WEB_DIST", None)
os.environ["WEBCAM_AUTO_MINUTES"] = "0"

from .settings import *  # noqa: E402,F401,F403
from django.contrib.auth.hashers import make_password  # noqa: E402

ADMIN_PASSWORD_HASH = make_password("correct horse battery", hasher="argon2")
