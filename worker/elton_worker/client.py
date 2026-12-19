"""HTTP client for the server's /api/worker/* endpoints."""
from dataclasses import dataclass

import requests


class LeaseLost(Exception):
    pass


@dataclass
class Job:
    id: int
    token: str
    kind: str            # 'image' (owner photo, has raw_url) | 'webcam' (no raw image)
    attempt: int
    raw_url: str | None


class ServerClient:
    def __init__(self, base_url: str, token: str, info: str = "worker"):
        self.base = base_url
        self.s = requests.Session()
        self.s.headers.update({"Authorization": f"Bearer {token}", "X-Worker-Info": info})

    def claim(self) -> Job | None:
        r = self.s.post(f"{self.base}/api/worker/claim", timeout=30)
        if r.status_code == 204:
            return None
        r.raise_for_status()
        d = r.json()
        return Job(d["id"], d["token"], d["kind"], d["attempt"], d.get("rawUrl"))

    def fetch_raw(self, job: Job) -> bytes:
        assert job.raw_url
        r = self.s.get(self.base + job.raw_url, timeout=60)
        r.raise_for_status()
        return r.content

    def heartbeat(self, job: Job) -> None:
        r = self.s.post(f"{self.base}/api/worker/heartbeat", json={"id": job.id, "token": job.token}, timeout=30)
        if r.status_code == 409:
            raise LeaseLost()
        r.raise_for_status()

    def complete(self, job: Job, stream: str, description: str, jpeg: bytes, audio: bytes | None = None,
                 lang: str | None = None, voice: str | None = None, translation: str | None = None,
                 original: bytes | None = None, credit: str | None = None) -> None:
        data = {"id": job.id, "token": job.token, "stream": stream, "description": description}
        if translation:
            data["translation"] = translation
        if original:
            data["credit"] = credit or ""
        files = {"image": ("result.jpg", jpeg, "image/jpeg")}
        if original:
            files["original"] = ("original.jpg", original, "image/jpeg")
        if audio:
            files["audio"] = ("voice.ogg", audio, "audio/ogg")
            data.update(lang=lang or "", voice=voice or "")
        r = self.s.post(
            f"{self.base}/api/worker/complete",
            data=data,
            files=files,
            timeout=120,
        )
        if r.status_code == 409:
            raise LeaseLost()
        r.raise_for_status()

    def fail(self, job: Job, error: str) -> None:
        r = self.s.post(f"{self.base}/api/worker/fail", json={"id": job.id, "token": job.token, "error": error}, timeout=30)
        if r.status_code not in (200, 409):
            r.raise_for_status()
