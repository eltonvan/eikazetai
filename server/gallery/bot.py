"""Telegram bot (long polling: no inbound webhook, nothing exposed through the tunnel). Owner + owner-approved guests only."""
import logging

from asgiref.sync import sync_to_async
from django.conf import settings
from telegram import Update
from telegram.ext import Application, ApplicationBuilder, CommandHandler, ContextTypes, MessageHandler, filters

from . import bot_logic
from .media import MediaError

log = logging.getLogger("elton.bot")


def _owner(ctx: ContextTypes.DEFAULT_TYPE) -> int:
    return ctx.application.bot_data["owner"]


async def _role(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> str:
    return await sync_to_async(bot_logic.role)(update.effective_user.id, _owner(ctx))


async def _stranger(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> None:
    """Strangers get no reply at all. The owner is told once per person (rate limited) and can /allow them."""
    u = update.effective_user
    name = f"{u.full_name} (@{u.username})" if u.username else u.full_name
    log.info("ignored message from unknown user id %s", u.id)
    if await sync_to_async(bot_logic.note_stranger)(u.id, name):
        await ctx.bot.send_message(_owner(ctx), f"Someone I don't know wrote to me: {name}, id {u.id}.\n"
                                                 f"I ignored it. To let them send photos: /allow {u.id}")


async def _photo(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> None:
    role = await _role(update, ctx)
    if role == "stranger":
        return await _stranger(update, ctx)
    msg, uid = update.effective_message, update.effective_user.id
    if role == "guest" and await sync_to_async(bot_logic.guest_over_limit)(uid, settings.GUEST_DAILY_LIMIT):
        await msg.reply_text("That is enough photos for today. Come back tomorrow.")
        return
    f = msg.photo[-1] if msg.photo else msg.document      # photos arrive in several sizes: take the largest
    tg_file = await f.get_file()
    data = bytes(await tg_file.download_as_bytearray())   # memory only
    hold = role == "guest" and settings.GUEST_REVIEW
    try:
        item = await sync_to_async(bot_logic.add_photo)(data, uid, hold)
    except MediaError:
        await msg.reply_text("I couldn't read that as an image.")
        return
    if role == "owner":
        await msg.reply_text(f"#{item.id} is on its way to the tree (queued).")
    elif hold:
        await msg.reply_text("Thank you. The artist will look at it before it goes on the tree.")
        await ctx.bot.send_photo(_owner(ctx), data, caption=f"#{item.id} from guest {uid} is held back.\n/show {item.id} to publish · /hide {item.id} to drop it")
    else:
        await msg.reply_text(f"#{item.id} is on its way to the tree (queued).")
        await ctx.bot.send_message(_owner(ctx), f"#{item.id} from guest {uid} went on the tree. /hide {item.id} to remove it")


async def _unsupported(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> None:
    if await _role(update, ctx) == "stranger":
        return await _stranger(update, ctx)
    await update.effective_message.reply_text("Photos only for now: videos and other files are not supported yet.")


async def _other(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> None:
    role = await _role(update, ctx)
    if role == "stranger":
        return await _stranger(update, ctx)
    await update.effective_message.reply_text(bot_logic.HELP if role == "owner" else bot_logic.GUEST_HELP)


def _owner_text(fn, wants_owner: bool = False):
    """Owner-only command; everybody else is treated as a stranger (silence)."""
    async def handler(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> None:
        if await _role(update, ctx) != "owner":
            return await _stranger(update, ctx)
        arg = ctx.args[0] if ctx.args else None
        out = await sync_to_async(fn)(arg, _owner(ctx)) if wants_owner else await sync_to_async(fn)(arg)
        await update.effective_message.reply_text(out)
    return handler


async def _status(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> None:
    if await _role(update, ctx) != "owner":
        return await _stranger(update, ctx)
    await update.effective_message.reply_text(await sync_to_async(bot_logic.status_text)())


async def _help(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> None:
    await _other(update, ctx)


async def _on_error(update, ctx: ContextTypes.DEFAULT_TYPE) -> None:
    log.error("handler error: %s", ctx.error, exc_info=ctx.error)


def build_application(token: str, owner_id: int, api_base: str | None = None) -> Application:
    """Owner (by immutable Telegram user id) can do everything; allowed guests can post photos; everybody else gets silence."""
    b = ApplicationBuilder().token(token)
    if api_base:
        b = b.base_url(f"{api_base}/bot").base_file_url(f"{api_base}/file/bot")
    app = b.build()
    app.bot_data["owner"] = owner_id
    private = filters.ChatType.PRIVATE
    app.add_handler(MessageHandler(private & (filters.PHOTO | filters.Document.IMAGE), _photo))
    app.add_handler(MessageHandler(private & (filters.VIDEO | filters.ANIMATION | filters.VIDEO_NOTE | filters.AUDIO | filters.VOICE | filters.Document.ALL), _unsupported))
    app.add_handler(CommandHandler("status", _status, filters=private))
    app.add_handler(CommandHandler("generate", _owner_text(bot_logic.generate), filters=private))
    app.add_handler(CommandHandler("requeue", _owner_text(bot_logic.requeue), filters=private))
    app.add_handler(CommandHandler("hide", _owner_text(bot_logic.hide), filters=private))
    app.add_handler(CommandHandler("show", _owner_text(bot_logic.show), filters=private))
    app.add_handler(CommandHandler("allow", _owner_text(bot_logic.allow, wants_owner=True), filters=private))
    app.add_handler(CommandHandler("deny", _owner_text(bot_logic.deny), filters=private))
    app.add_handler(CommandHandler("guests", _owner_text(lambda _a: bot_logic.guests()), filters=private))
    app.add_handler(CommandHandler(["start", "help"], _help, filters=private))
    app.add_handler(MessageHandler(private & filters.ALL, _other))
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
