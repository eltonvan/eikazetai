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
    ollama_url: str = "http://localhost:11434"
    vision_model: str = "minicpm-v"
    text_model: str = "qwen2.5:7b"
    language: str = "English"
    mind_path: str = "data/mind.md"
    image_stage: str = "comfy"          # comfy | fake (fake = placeholder image, for testing text stages without ComfyUI)
    comfy_url: str = "http://127.0.0.1:8188"
    comfy_checkpoint: str = ""          # empty = first checkpoint ComfyUI reports (prefers *v1-5*)
    webcam_sources: str = "sources.yaml"
    webcam_fallback_invent: bool = False  # no camera available -> invent a scene from text instead of failing the job
    voice_stage: str = "piper"          # piper | fake | off
    voices_file: str = "voices.yaml"
    voices_dir: str = "data/voices"
    comfy_size: int = 640               # working size (max side, SD1.5 likes <= ~640 on 8 GB); output is 768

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
            ollama_url=os.environ.get("OLLAMA_URL", cls.ollama_url).rstrip("/"),
            vision_model=os.environ.get("VISION_MODEL", cls.vision_model),
            text_model=os.environ.get("TEXT_MODEL", cls.text_model),
            language=os.environ.get("STREAM_LANGUAGE", cls.language),
            mind_path=os.environ.get("MIND_PATH", cls.mind_path),
            image_stage=os.environ.get("IMAGE_STAGE", cls.image_stage),
            comfy_url=os.environ.get("COMFY_URL", cls.comfy_url).rstrip("/"),
            comfy_checkpoint=os.environ.get("COMFY_CHECKPOINT", ""),
            comfy_size=int(os.environ.get("COMFY_SIZE", "640")),
            voice_stage=os.environ.get("VOICE_STAGE", cls.voice_stage),
            voices_file=os.environ.get("VOICES_FILE", cls.voices_file),
            voices_dir=os.environ.get("VOICES_DIR", cls.voices_dir),
            webcam_sources=os.environ.get("WEBCAM_SOURCES", cls.webcam_sources),
            webcam_fallback_invent=os.environ.get("WEBCAM_FALLBACK_INVENT", "0") == "1",
        )
