#!/bin/sh
set -eu

echo "[api] waiting for database migrations..."
python -c "from app.core.config import get_settings; from app.core.security import validate; validate(get_settings())"
alembic upgrade head
echo "[api] migrations applied"

exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --no-proxy-headers --no-access-log
