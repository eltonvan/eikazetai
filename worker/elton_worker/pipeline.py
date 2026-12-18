from dataclasses import dataclass, field
from typing import Protocol


@dataclass
class Result:
    description: str
    stream: str
    jpeg: bytes
    timings: dict = field(default_factory=dict)   # stage -> seconds


class Pipeline(Protocol):
    def run(self, job_id: int, kind: str, raw: bytes | None) -> Result:
        """raw is the owner photo for kind='image'; None for kind='webcam'. Must not write `raw` anywhere."""
        ...
