"""In-process pub/sub for SSE. One uvicorn process (SQLite home server), so this is sufficient."""
import asyncio
import threading

_subscribers: set[tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = set()
_lock = threading.Lock()


def subscribe() -> tuple[asyncio.AbstractEventLoop, asyncio.Queue]:
    sub = (asyncio.get_running_loop(), asyncio.Queue(maxsize=100))
    with _lock:
        _subscribers.add(sub)
    return sub


def unsubscribe(sub) -> None:
    with _lock:
        _subscribers.discard(sub)


def publish(event_type: str, payload: dict) -> None:
    """Thread-safe: callable from sync code (e.g. Telegram bot thread, sync views)."""
    with _lock:
        subs = list(_subscribers)
    for loop, q in subs:
        def put(q=q):
            if not q.full():
                q.put_nowait((event_type, payload))
        try:
            loop.call_soon_threadsafe(put)
        except RuntimeError:
            pass  # loop closed
