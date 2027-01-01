# 模式 B：API 镜像（复用外部 postgres / minio）
# 构建上下文必须是仓库根目录

FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY apps/api/requirements.txt .
RUN pip install -r requirements.txt

COPY apps/api/app /app/app
COPY apps/api/alembic.ini /app/
COPY docker/external/api-entrypoint.sh /entrypoint.sh
RUN sed -i 's/\r$//' /entrypoint.sh && chmod +x /entrypoint.sh

RUN useradd --create-home --uid 10001 stockapi
USER stockapi
EXPOSE 8000

HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
  CMD curl -fsS http://127.0.0.1:8000/api/health/db || exit 1

ENTRYPOINT ["/entrypoint.sh"]
