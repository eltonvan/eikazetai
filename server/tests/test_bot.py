"""Bot tests: pure logic, plus the real python-telegram-bot stack against a fake Telegram Bot API."""
import asyncio
import io
import json
import threading
from urllib.parse import parse_qs, unquote
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from PIL import Image

from gallery import bot, bot_logic, services
from gallery.models import Item

pytestmark = pytest.mark.django_db(transaction=True)
TOKEN, OWNER, STRANGER = "123:TESTTOKEN", 4242, 999


def jpg(w=200, h=100) -> bytes:
    b = io.BytesIO(); Image.new("RGB", (w, h), "#2a8").save(b, "JPEG"); return b.getvalue()


# ---------- pure logic ----------
def test_add_photo_creates_queued_item():
    it = bot_logic.add_photo(jpg())
    assert it.state == "queued" and it.source == "telegram" and it.aspect == pytest.approx(2)

def test_add_photo_rejects_garbage():
    with pytest.raises(Exception):
        bot_logic.add_photo(b"nope")

def test_generate_requeue_status():
    assert "queued 3 webcam jobs" in bot_logic.generate("3")
    assert Item.objects.filter(source="webcam", state="queued").count() == 3
    assert bot_logic.generate("0").startswith("N must") and bot_logic.generate("x").startswith("usage")
    assert bot_logic.generate("11").startswith("N must")
    it = bot_logic.add_photo(jpg())
    Item.objects.filter(id=it.id).update(state="failed")
    assert "requeued" in bot_logic.requeue(str(it.id)) and Item.objects.get(id=it.id).state == "queued"
    assert "not found" in bot_logic.requeue("99999") and bot_logic.requeue("zz").startswith("usage")
    s = bot_logic.status_text()
    assert "queued 4" in s and "never connected" in s


# ---------- fake Telegram Bot API ----------
class FakeTelegram:
    def __init__(self):
        self.updates: list[dict] = []       # pending getUpdates payloads
        self.sent: list[dict] = []          # sendMessage calls
        self.uid = 0
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def _json(self, result):
                body = json.dumps({"ok": True, "result": result}).encode()
                self.send_response(200); self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
            def do_GET(self):
                if unquote(self.path).startswith(f"/file/bot{TOKEN}/"):
                    body = jpg(300, 150)
                    self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
                else:
                    self.send_error(404)
            def do_POST(self):
                n = int(self.headers.get("Content-Length", 0)); raw = self.rfile.read(n)
                try: data = json.loads(raw) if raw else {}
                except ValueError:                      # PTB sends application/x-www-form-urlencoded
                    data = {k: v[0] for k, v in parse_qs(raw.decode()).items()}
                if "chat_id" in data: data["chat_id"] = int(data["chat_id"])
                m = self.path.rsplit("/", 1)[-1]
                if not unquote(self.path).startswith(f"/bot{TOKEN}/"): return self.send_error(404)
                if m == "getMe": self._json({"id": 1, "is_bot": True, "first_name": "t", "username": "t_bot"})
                elif m == "getUpdates":
                    ups, outer.updates = outer.updates, []
                    if not ups: threading.Event().wait(0.3)
                    self._json(ups)
                elif m == "getFile": self._json({"file_id": data.get("file_id"), "file_unique_id": "u", "file_path": "photos/p.jpg", "file_size": 1})
                elif m == "sendMessage": outer.sent.append(data); self._json({"message_id": 1, "date": 0, "chat": {"id": data["chat_id"], "type": "private"}, "text": data["text"]})
                elif m in ("deleteWebhook", "setMyCommands"): self._json(True)
                else: self._json(True)

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def send(self, user: int, *, text=None, photo=False, chat_type="private"):
        self.uid += 1
        msg = {"message_id": self.uid, "date": 1, "chat": {"id": user, "type": chat_type},
               "from": {"id": user, "is_bot": False, "first_name": "x"}}
        if text:
            msg["text"] = text
            if text.startswith("/"): msg["entities"] = [{"type": "bot_command", "offset": 0, "length": len(text.split()[0])}]
        if photo:
            msg["photo"] = [{"file_id": "small", "file_unique_id": "a", "width": 90, "height": 45},
                            {"file_id": "big", "file_unique_id": "b", "width": 1280, "height": 640}]
        self.updates.append({"update_id": self.uid, "message": msg})

    def close(self): self.httpd.shutdown()


@pytest.fixture
async def running_bot():
    fake = FakeTelegram()
    app = bot.build_application(TOKEN, OWNER, fake.base)
    await app.initialize(); await app.start(); await app.updater.start_polling(allowed_updates=["message"], poll_interval=0.05)
    yield fake
    await app.updater.stop(); await app.stop(); await app.shutdown(); fake.close()


async def wait_for(cond, timeout=6):
    from asgiref.sync import sync_to_async
    for _ in range(int(timeout / 0.1)):
        if await sync_to_async(cond)(): return True
        await asyncio.sleep(0.1)
    return False


async def test_owner_photo_becomes_queued_item_visible_to_public(running_bot):
    fake = running_bot
    fake.send(OWNER, photo=True)
    assert await wait_for(lambda: Item.objects.filter(source="telegram").exists())
    it = await __import__("asgiref.sync", fromlist=["x"]).sync_to_async(lambda: Item.objects.get(source="telegram"))()
    assert it.state == "queued" and it.aspect == pytest.approx(2)           # downloaded the *big* size (300x150 from fake)
    assert await wait_for(lambda: bool(fake.sent))
    assert "queued" in fake.sent[0]["text"]
    from asgiref.sync import sync_to_async
    pub = await sync_to_async(services.list_public)()
    assert [p["id"] for p in pub] == [it.id] and pub[0]["rawUrl"]


async def test_owner_commands(running_bot):
    fake = running_bot
    fake.send(OWNER, text="/generate 2"); fake.send(OWNER, text="/status")
    assert await wait_for(lambda: len(fake.sent) >= 2)
    texts = [m["text"] for m in fake.sent]
    assert any("queued 2 webcam jobs" in t for t in texts) and any("processing" in t for t in texts)
    assert await wait_for(lambda: Item.objects.filter(source="webcam").count() == 2)


async def test_strangers_are_ignored_completely(running_bot):
    fake = running_bot
    fake.send(STRANGER, photo=True); fake.send(STRANGER, text="/generate 5"); fake.send(STRANGER, text="/status")
    fake.send(OWNER, text="/status")                       # sentinel: processed after the strangers' updates
    assert await wait_for(lambda: len(fake.sent) >= 1)
    await asyncio.sleep(0.5)
    assert len(fake.sent) == 1 and fake.sent[0]["chat_id"] == OWNER      # no reply to the stranger at all
    from asgiref.sync import sync_to_async
    assert await sync_to_async(Item.objects.count)() == 0


async def test_owner_in_group_chat_is_ignored(running_bot):
    fake = running_bot
    fake.send(OWNER, text="/generate 1", chat_type="group"); fake.send(OWNER, text="/status")
    assert await wait_for(lambda: len(fake.sent) >= 1)
    from asgiref.sync import sync_to_async
    assert await sync_to_async(Item.objects.count)() == 0


async def test_non_image_document_and_garbage_photo_bytes(running_bot):
    # fake file server returns a real jpeg, so check the garbage path through logic instead
    with pytest.raises(Exception):
        bot_logic.add_photo(b"%PDF-1.4")
