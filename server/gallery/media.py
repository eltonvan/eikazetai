import io
import re
import uuid

from django.conf import settings
from PIL import Image, ImageOps, UnidentifiedImageError

Image.MAX_IMAGE_PIXELS = 80_000_000  # decompression-bomb guard (raises DecompressionBombError above 2x)
SAFE_NAME = re.compile(r"^[0-9a-f-]{36}\.jpg$")


class MediaError(Exception):
    pass


def save_image(data: bytes, max_side: int = 768) -> tuple[str, float]:
    """Decode (never trust extension/mime), apply EXIF orientation, drop all metadata (EXIF/GPS),
    downscale, store as JPEG under a random name. Returns (file name, aspect)."""
    try:
        img = Image.open(io.BytesIO(data))
        img.load()
        img = ImageOps.exif_transpose(img)
        img = img.convert("RGB")
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError, ValueError) as e:
        raise MediaError("not a decodable image") from e
    img.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
    name = f"{uuid.uuid4()}.jpg"
    img.save(settings.MEDIA_DIR / name, "JPEG", quality=85, optimize=True)  # no exif= → metadata stripped
    return name, img.width / img.height


def remove(name: str | None) -> None:
    if name and SAFE_NAME.match(name):
        (settings.MEDIA_DIR / name).unlink(missing_ok=True)
