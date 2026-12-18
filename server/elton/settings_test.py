import os
import tempfile

os.environ["DEBUG"] = "1"
os.environ["DATA_DIR"] = tempfile.mkdtemp(prefix="elton-test-")
os.environ["SITE_ORIGIN"] = "https://site.example"
os.environ["WORKER_TOKEN"] = "test-worker-token"
os.environ.pop("WEB_DIST", None)

from .settings import *  # noqa: E402,F401,F403
