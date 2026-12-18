"""SSE change detection. Each connection watches the database itself (one cheap query per tick), so changes made by
ANY process (uvicorn, the Telegram bot, manage.py) reach browsers; no in-process bus to get out of sync with."""
from . import services

TICK_SECONDS = 1.0


def snapshot() -> dict[int, str]:
    return {i["id"]: i["state"] for i in services.list_public()}


def diff(known: dict[int, str]) -> list[tuple[str, dict]]:
    """Events since `known` (mutated in place): item.new for unseen ids, item.processed when one finishes."""
    out = []
    for it in services.list_public():
        prev = known.get(it["id"])
        if prev is None:
            out.append(("item.new", it))
        elif prev != "processed" and it["state"] == "processed":
            out.append(("item.processed", it))
        known[it["id"]] = it["state"]
    return out
