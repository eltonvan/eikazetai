# Build context = repo root:  docker build -f deploy/Dockerfile .
FROM node:22-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build            # tsc --noEmit && vite build -> dist/index.html (single file)

FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1
RUN useradd --system --uid 10001 --home-dir /nonexistent --shell /usr/sbin/nologin elton \
 && mkdir /data /backups && chown elton /data /backups
WORKDIR /app
COPY server/requirements.txt ./
RUN pip install -r requirements.txt
COPY server/ ./
COPY --from=web /web/dist /app/web-dist
ENV WEB_DIST=/app/web-dist DATA_DIR=/data
USER elton
EXPOSE 8787
VOLUME /data
# ONE worker: the SQLite file is shared with the bot and backup containers. --timeout-graceful-shutdown because open SSE
# streams would otherwise keep the process alive after SIGTERM.
CMD ["sh", "-c", "python manage.py migrate --noinput && exec uvicorn elton.asgi:application --host 0.0.0.0 --port 8787 --workers 1 --timeout-graceful-shutdown 5"]
