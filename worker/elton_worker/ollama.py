"""Minimal Ollama client. 8 GB VRAM rule: a stage ends with unload() and we verify via /api/ps before the next stage."""
import base64
import time

import requests


class OllamaError(RuntimeError):
    pass


class Ollama:
    def __init__(self, url: str, timeout: float = 900):
        self.url, self.timeout = url.rstrip("/"), timeout

    def _post(self, path: str, body: dict) -> dict:
        r = requests.post(f"{self.url}{path}", json=body, timeout=self.timeout)
        if r.status_code != 200:
            raise OllamaError(f"{path} {r.status_code}: {r.text[:300]}")
        return r.json()

    def generate(self, model: str, prompt: str, *, system: str | None = None, images: list[bytes] | None = None,
                 options: dict | None = None, json_mode: bool = False) -> str:
        body: dict = {"model": model, "prompt": prompt, "stream": False, "options": options or {}}
        if system:
            body["system"] = system
        if images:
            body["images"] = [base64.b64encode(i).decode() for i in images]
        if json_mode:
            body["format"] = "json"
        return self._post("/api/generate", body).get("response", "")

    def unload(self, model: str) -> None:
        """keep_alive=0 with no prompt evicts the model from VRAM immediately."""
        self._post("/api/generate", {"model": model, "keep_alive": 0})

    def loaded(self) -> list[str]:
        r = requests.get(f"{self.url}/api/ps", timeout=15)
        r.raise_for_status()
        return [m["name"] for m in r.json().get("models", [])]

    def wait_unloaded(self, timeout: float = 20) -> None:
        end = time.monotonic() + timeout
        while self.loaded():
            if time.monotonic() > end:
                raise OllamaError(f"models still resident in VRAM: {self.loaded()}")
            time.sleep(0.5)

    def models(self) -> list[str]:
        r = requests.get(f"{self.url}/api/tags", timeout=15)
        r.raise_for_status()
        return [m["name"] for m in r.json().get("models", [])]

    def has_model(self, name: str) -> bool:
        have = self.models()
        return name in have or f"{name}:latest" in have
