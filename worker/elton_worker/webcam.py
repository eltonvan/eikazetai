"""Legitimate public webcams only. Frames are fetched into memory and handed to the caller; this module never writes them anywhere."""
import io
import logging
import random
import re
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

import requests
import yaml
from PIL import Image, ImageStat

log = logging.getLogger("elton.worker")

DEFAULT_PATH = Path(__file__).resolve().parent.parent / "sources.yaml"
COUNTRIES = {"FI": "Finland", "SG": "Singapore", "US-CA": "California", "GB-LON": "London"}
MAX_FRAME_BYTES = 4 * 1024 * 1024
MAX_AGE_S = 3 * 3600
MIN_BRIGHTNESS = 12          # 0-255; darker frames are skipped (up to a few tries) so the story has something to describe


class NoFrame(RuntimeError):
    pass


@dataclass(frozen=True)
class Source:
    id: str
    name: str
    country: str
    kind: str
    allowed: bool
    terms: str
    terms_url: str
    attribution: str
    options: dict = field(default_factory=dict)
    weight: int = 1                  # relative chance of being picked (roads get less than streets/squares)
    publish_frame: bool = False      # owner decision per source: show the original still next to the reflected image


@dataclass
class Frame:
    data: bytes              # in memory only: never written to disk by the worker (it may be uploaded when the source allows it)
    source: Source
    label: str

    @property
    def place(self) -> str:
        return self.source.options.get("place") or COUNTRIES.get(self.source.country, self.source.country)


def load_sources(path: str | Path = DEFAULT_PATH) -> list[Source]:
    """Every entry must carry its terms (rule: 'listed with their terms noted'); a malformed file is an error, not a skip."""
    raw = yaml.safe_load(Path(path).read_text(encoding="utf-8")) or {}
    out = []
    for e in raw.get("sources", []):
        missing = [k for k in ("id", "name", "country", "kind", "terms", "terms_url") if not str(e.get(k, "")).strip()]
        if missing:
            raise ValueError(f"source {e.get('id', '?')!r} is missing {missing}: every source must note its terms")
        if not isinstance(e.get("allowed"), bool):
            raise ValueError(f"source {e['id']!r}: `allowed` must be true or false")
        out.append(Source(e["id"], e["name"], e["country"], e["kind"], e["allowed"], " ".join(str(e["terms"]).split()),
                          e["terms_url"], e.get("attribution", ""), e.get("options") or {},
                          publish_frame=e.get("publish_frame", False) is True, weight=max(1, int(e.get("weight", 1)))))
    return out


class FrameSource:
    def __init__(self, sources: list[Source], *, rng: random.Random | None = None, session: requests.Session | None = None):
        self.sources = [s for s in sources if s.allowed]          # disallowed sources are never even instantiated
        self.rng = rng or random.Random()
        self.http = session or requests.Session()
        self.http.headers["User-Agent"] = "elton-art-project/1.0 (art project)"
        self._lists: dict[str, tuple[float, list[tuple[str, str]]]] = {}   # key: source id (caltrans: id:district)
        self._last: dict[str, float] = {}

    # ---- camera listings (small JSON; the *images* are never cached) ----
    def cameras(self, s: Source) -> list[tuple[str, str]]:
        ttl = 6 * 3600 if s.kind in ("digitraffic", "caltrans", "tfl_jamcam") else 120
        o = s.options
        key = s.id
        district = 0
        if s.kind == "caltrans":              # 12 districts, each a 0.1-2.5 MB listing: fetch one at random, keep it 6 h
            district = self.rng.choice(o.get("districts") or list(range(1, 13)))
            key = f"{s.id}:{district}"
        hit = self._lists.get(key)
        if hit and time.monotonic() - hit[0] < ttl:
            return hit[1]
        if s.kind == "digitraffic":
            r = self.http.get(f"{o['api_base']}/api/weathercam/v1/stations", headers={"Digitraffic-User": o.get("user_header", "elton")}, timeout=30)
            r.raise_for_status()
            cams = [(f"{o['image_base']}/{p['id']}.jpg", f"{f['properties'].get('name', '?')} {p['id']}")
                    for f in r.json()["features"] if f["properties"].get("collectionStatus") == "GATHERING"
                    for p in f["properties"].get("presets", []) if p.get("inCollection")]
        elif s.kind == "caltrans":
            r = self.http.get(f"{o['base']}/data/d{district}/cctv/cctvStatusD{district:02d}.json", timeout=60)
            r.raise_for_status()
            cams = []
            for e in r.json()["data"]:
                c = e["cctv"]
                url = (c.get("imageData", {}).get("static", {}) or {}).get("currentImageURL", "")
                if c.get("inService") != "true" or not url.startswith(o["base"] + "/"):      # only ever fetch from the portal's own host
                    continue
                loc = c.get("location", {})
                cams.append((url, f"{loc.get('route', '?')} {loc.get('locationName', '?')} d{district}"))
        elif s.kind == "tfl_jamcam":        # London: one 1 MB listing, filtered by name to central/pedestrian places, images only from TfL's own bucket
            r = self.http.get(o["api_url"], timeout=60)
            r.raise_for_status()
            rx = re.compile(o["name_regex"], re.I) if o.get("name_regex") else None
            cams = []
            for c in r.json():
                p = {x.get("key"): x.get("value") for x in c.get("additionalProperties", [])}
                url, name = p.get("imageUrl", ""), c.get("commonName", "?")
                if p.get("available") == "true" and url.startswith(o["image_base"]) and (rx is None or rx.search(name)):
                    cams.append((url, name))
        elif s.kind == "sg_traffic":
            r = self.http.get(o["api_url"], timeout=30)
            r.raise_for_status()
            cams = [(c["image"], f"camera {c['camera_id']}") for c in r.json()["items"][0]["cameras"]]
        elif s.kind == "url_list":
            cams = [(u, o.get("label") or u.rsplit("/", 1)[-1]) for u in o.get("urls", [])]
        else:
            raise ValueError(f"unknown source kind {s.kind!r}")
        if not cams:
            raise NoFrame(f"{s.id}: no cameras listed")
        self._lists[key] = (time.monotonic(), cams)
        return cams

    def _fetch(self, s: Source, url: str) -> bytes | None:
        wait = 2.0 - (time.monotonic() - self._last.get(s.id, 0))      # polite: >= 2 s between requests to one source
        if wait > 0:
            time.sleep(wait)
        self._last[s.id] = time.monotonic()
        hdr = {"Digitraffic-User": s.options.get("user_header", "elton")} if s.kind == "digitraffic" else {}
        r = self.http.get(url, headers=hdr, timeout=30, stream=True)
        try:
            r.raise_for_status()
            if not r.headers.get("Content-Type", "").startswith("image/"):
                return None
            lm = r.headers.get("Last-Modified")
            if lm:
                age = (datetime.now(timezone.utc) - parsedate_to_datetime(lm)).total_seconds()
                if age > MAX_AGE_S:
                    log.info("skipping stale camera image (%d min old)", age // 60)
                    return None
            data = r.raw.read(MAX_FRAME_BYTES + 1, decode_content=True)
            return data if 0 < len(data) <= MAX_FRAME_BYTES else None
        finally:
            r.close()

    @staticmethod
    def _usable(data: bytes) -> tuple[bool, bool]:
        """(is a decodable image, bright enough)."""
        try:
            img = Image.open(io.BytesIO(data)); img.load()
            return True, ImageStat.Stat(img.convert("L").resize((64, 64))).mean[0] >= MIN_BRIGHTNESS
        except Exception:
            return False, False

    def grab(self, attempts: int = 6) -> Frame:
        if not self.sources:
            raise NoFrame("no allowed webcam sources: set `allowed: true` on a source in worker/sources.yaml")
        dark: Frame | None = None
        for _ in range(attempts):
            s = self.rng.choices(self.sources, weights=[x.weight for x in self.sources])[0]
            try:
                url, label = self.rng.choice(self.cameras(s))
                data = self._fetch(s, url)
            except (requests.RequestException, NoFrame) as e:
                log.warning("camera fetch failed (%s): %s", s.id, type(e).__name__)
                continue
            if not data:
                continue
            ok, bright = self._usable(data)
            if not ok:
                continue
            f = Frame(data, s, label)
            if bright:
                return f
            dark = dark or f                 # night shot: remember it, prefer a lit one
        if dark:
            return dark
        raise NoFrame("could not get a usable frame from any allowed source")
