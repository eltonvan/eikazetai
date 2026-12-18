import os
from dataclasses import dataclass
from pathlib import Path


def _load_dotenv(path: Path) -> None:
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


@dataclass(frozen=True)
class Config:
    server_url: str
    token: str
    poll_seconds: float
    heartbeat_seconds: float

    @classmethod
    def load(cls) -> "Config":
        _load_dotenv(Path(__file__).resolve().parent.parent / ".env")
        token = os.environ.get("WORKER_TOKEN", "")
        if not token:
            raise SystemExit("WORKER_TOKEN is not set (see .env.example)")
        return cls(
            server_url=os.environ.get("SERVER_URL", "http://localhost:8787").rstrip("/"),
            token=token,
            poll_seconds=float(os.environ.get("POLL_SECONDS", "20")),
            heartbeat_seconds=float(os.environ.get("HEARTBEAT_SECONDS", "60")),
        )
