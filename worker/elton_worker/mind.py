"""mind.md: the rolling memory. Human-readable and editable. Last 30 thoughts, 3-5 obsessions, one mood."""
import os
import re
from dataclasses import dataclass, field
from pathlib import Path

MAX_THOUGHTS, MIN_OBS, MAX_OBS = 30, 3, 5
DEFAULT_OBSESSIONS = ["light that hums", "things counted twice", "rooms that remember weather"]


@dataclass
class Mind:
    mood: str = "unsettled, curious"
    obsessions: list[str] = field(default_factory=lambda: list(DEFAULT_OBSESSIONS))
    thoughts: list[str] = field(default_factory=list)

    def render(self) -> str:
        t = "\n".join(f"- {x}" for x in self.thoughts[-4:]) or "- (nothing yet)"
        return f"Current mood: {self.mood}\nRecurring obsessions: " + "; ".join(self.obsessions) + f"\nRecent thoughts:\n{t}"

    def add(self, summary: str, mood: str | None = None, obsessions: list[str] | None = None) -> None:
        summary = " ".join(summary.split())[:240]
        if summary:
            self.thoughts = (self.thoughts + [summary])[-MAX_THOUGHTS:]
        if mood and mood.strip():
            self.mood = " ".join(mood.split())[:80]
        if obsessions:
            clean = [" ".join(str(o).split())[:80] for o in obsessions if str(o).strip()][:MAX_OBS]
            if len(clean) >= MIN_OBS:
                self.obsessions = clean

    def to_markdown(self) -> str:
        return ("# mood\n" + self.mood + "\n\n# obsessions\n" + "\n".join(f"- {o}" for o in self.obsessions)
                + "\n\n# thoughts\n" + "\n".join(f"- {t}" for t in self.thoughts) + "\n")

    @classmethod
    def from_markdown(cls, text: str) -> "Mind":
        sections: dict[str, list[str]] = {}
        cur = None
        for line in text.splitlines():
            m = re.match(r"#\s*(\w+)", line)
            if m:
                cur = m.group(1).lower(); sections[cur] = []
            elif cur and line.strip():
                sections[cur].append(line.strip())
        bullets = lambda k: [re.sub(r"^[-*]\s*", "", x) for x in sections.get(k, [])]
        mind = cls()
        if sections.get("mood"):
            mind.mood = sections["mood"][0]
        obs = bullets("obsessions")
        if len(obs) >= MIN_OBS:
            mind.obsessions = obs[:MAX_OBS]
        mind.thoughts = bullets("thoughts")[-MAX_THOUGHTS:]
        return mind


def load(path: str | Path) -> Mind:
    p = Path(path)
    return Mind.from_markdown(p.read_text(encoding="utf-8")) if p.is_file() else Mind()


def save(mind: Mind, path: str | Path) -> None:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(mind.to_markdown(), encoding="utf-8")
    os.replace(tmp, p)       # atomic: a crash never leaves a half-written memory
