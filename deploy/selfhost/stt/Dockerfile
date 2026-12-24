FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HF_HOME=/cache/huggingface \
    HF_HUB_DISABLE_TELEMETRY=1 \
    STT_HOST=127.0.0.1 \
    STT_PORT=8081

RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        ca-certificates curl ffmpeg libgomp1 \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir "onnx-asr[cpu,hub]" \
    && groupadd --system --gid 10002 stt \
    && useradd --system --uid 10002 --gid stt --home-dir /app --shell /usr/sbin/nologin stt \
    && mkdir -p /app /cache/huggingface \
    && chown -R stt:stt /app /cache

WORKDIR /app
COPY --chmod=0444 server.py /app/server.py

USER 10002:10002

HEALTHCHECK --interval=15s --timeout=5s --start-period=180s --retries=5 \
    CMD curl -fsS http://127.0.0.1:8081/health || exit 1

CMD ["python", "/app/server.py"]
