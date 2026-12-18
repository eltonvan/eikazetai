"""Telegram bot (long polling: no inbound webhook, nothing exposed through the tunnel). Owner-only."""
import logging

from asgiref.sync import sync_to_async
from django.conf import settings
from telegram import Update
from telegram.ext import Application, ApplicationBuilder, CommandHandler, ContextTypes, MessageHandler, filters

from . import bot_logic
from .media import MediaError

log = logging.getLogger("elton.bot")


async def _photo(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> None:
    msg = update.effective_message
    f = msg.photo[-1] if msg.photo else msg.document      # photos arrive in several sizes: take the largest
    tg_file = await f.get_file()
    data = bytes(await tg_file.download_as_bytearray())   # memory only
    try:
        item = await sync_to_async(bot_logic.add_photo)(data)
    except MediaError:
        await msg.reply_text("I couldn't read that as an image.")
        return
    await msg.reply_text(f"#{item.id} is on its way to the tree (queued).")


def _text(fn):
    async def handler(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> None:
        arg = ctx.args[0] if ctx.args else None
        await update.effective_message.reply_text(await sync_to_async(fn)(arg))
    return handler


async def _status(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> None:
    await update.effective_message.reply_text(await sync_to_async(bot_logic.status_text)())


async def _help(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> None:
    await update.effective_message.reply_text(bot_logic.HELP)


async def _on_error(update, ctx: ContextTypes.DEFAULT_TYPE) -> None:
    log.error("handler error: %s", ctx.error, exc_info=ctx.error)


def build_application(token: str, owner_id: int, api_base: str | None = None) -> Application:
    """Every handler is behind filters.User(owner_id): anyone else is ignored silently (not even a reply)."""
    b = ApplicationBuilder().token(token)
    if api_base:
        b = b.base_url(f"{api_base}/bot").base_file_url(f"{api_base}/file/bot")
    app = b.build()
    owner = filters.User(user_id=owner_id) & filters.ChatType.PRIVATE
    app.add_handler(MessageHandler(owner & (filters.PHOTO | filters.Document.IMAGE), _photo))
    app.add_handler(CommandHandler("status", _status, filters=owner))
    app.add_handler(CommandHandler("generate", _text(bot_logic.generate), filters=owner))
    app.add_handler(CommandHandler("requeue", _text(bot_logic.requeue), filters=owner))
    app.add_handler(CommandHandler(["start", "help"], _help, filters=owner))
    app.add_error_handler(_on_error)
    return app


def run() -> None:
    if not settings.TELEGRAM_BOT_TOKEN or not settings.TELEGRAM_OWNER_ID:
        raise SystemExit("TELEGRAM_BOT_TOKEN and TELEGRAM_OWNER_ID must be set")
    # httpx logs full request URLs at INFO, and Telegram's URL contains the bot token
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpcore").setLevel(logging.WARNING)
    app = build_application(settings.TELEGRAM_BOT_TOKEN, settings.TELEGRAM_OWNER_ID, settings.TELEGRAM_API_BASE)
    log.info("bot running (owner %s)", settings.TELEGRAM_OWNER_ID)
    app.run_polling(allowed_updates=["message"], drop_pending_updates=False)
