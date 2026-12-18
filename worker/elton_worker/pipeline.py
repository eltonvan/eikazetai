from dataclasses import dataclass
from typing import Protocol


@dataclass
class Result:
    description: str
    stream: str
    jpeg: bytes


class Pipeline(Protocol):
    def run(self, job_id: int, kind: str, raw: bytes | None) -> Result:
        """raw is the owner photo for kind='image'; None for kind='webcam'. Must not write `raw` anywhere."""
        ...
