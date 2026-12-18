import io
import math

from django.core.management.base import BaseCommand
from PIL import Image, ImageDraw

from gallery import media, services

ASPECTS = [(384, 683), (512, 683), (512, 512), (683, 512), (683, 384)]


def art(i: int, w: int, h: int) -> bytes:
    hue = (i * 47) % 360
    img = Image.new("RGB", (w, h))
    d = ImageDraw.Draw(img)
    d.rectangle((0, 0, w, h), fill=f"hsl({hue},40%,20%)")
    for k in range(6):
        x, y = ((i * 131 + k * 197) % 100) / 100 * w, ((i * 71 + k * 233) % 100) / 100 * h
        r = (k + 2) * w / 14
        d.ellipse((x - r, y - r, x + r, y + r), fill=f"hsl({(hue + k * 40) % 360},70%,{35 + k * 8}%)")
    buf = io.BytesIO()
    img.save(buf, "JPEG")
    return buf.getvalue()


class Command(BaseCommand):
    help = "Seed N procedural items (half processed with a fake stream). Dev only."

    def add_arguments(self, parser):
        parser.add_argument("count", nargs="?", type=int, default=12)
        parser.add_argument("--queue", action="store_true", help="also queue the unprocessed items")

    def handle(self, *args, count, **kw):
        for i in range(count):
            w, h = ASPECTS[i % len(ASPECTS)]
            raw, aspect = media.save_image(art(i, w, h))
            if i % 2 == 0:
                proc, _ = media.save_image(art(i + 1000, w, h))
                services.add_processed(source="seed", raw_file=raw, processed_file=proc, aspect=aspect,
                    stream=f"seed stream {i}: a corridor that remembers being a river; somebody counts the windows twice.")
            else:
                it = services.add_raw("seed", raw, aspect)
                if kw.get("queue"):
                    services.queue(it.id)
        self.stdout.write(f"seeded {count} items")
