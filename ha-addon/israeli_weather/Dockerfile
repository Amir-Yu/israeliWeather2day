FROM python:3.12-alpine
RUN apk add --no-cache nodejs tzdata
WORKDIR /app
COPY app/ /app/
COPY run.sh /run.sh
RUN chmod +x /run.sh
ARG BUILD_VERSION
# Radar archive (for tuning the nowcast) is off in the add-on; /data survives rebuilds if enabled.
ENV PORT=8002 HEADLESS=1 PYTHONUNBUFFERED=1 \
    ARCHIVE_DIR=/data/radar-archive ARCHIVE_DAYS=0 \
    ADDON_VERSION=${BUILD_VERSION:-dev}
CMD ["/run.sh"]
