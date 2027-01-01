"""Single-operator production gate. Simulation accounts share the same operator."""
import base64
import binascii
import secrets
from urllib.parse import urlsplit

from fastapi import Request
from fastapi.responses import JSONResponse
from sqlalchemy.engine import make_url

from app.core.config import Settings


def validate(settings: Settings) -> None:
    if settings.app_env not in {"development", "test", "production"}:
        raise ValueError("APP_ENV must be development, test or production")
    if settings.trust_proxy_headers and (not settings.trusted_proxies.strip() or
                                         "*" in settings.trusted_proxies):
        raise ValueError("Configure specific TRUSTED_PROXIES")
    if settings.app_env != "production":
        return
    url = make_url(settings.database_url)
    required = {"STOCK_SIM_PASSWORD": settings.access_password, "DATABASE_URL password": url.password}
    if settings.storage_type.lower() == "minio":
        required["MINIO_SECRET_KEY"] = settings.minio_secret_key
        if not settings.minio_access_key or settings.minio_access_key == "minioadmin":
            raise ValueError("Configure MINIO_ACCESS_KEY")
    for name, value in required.items():
        if not value or len(value.strip()) < 16 or len(set(value)) < 6:
            raise ValueError(f"Configure a random secret of at least 16 characters for {name}")
    if len(set(required.values())) != len(required):
        raise ValueError("Use distinct application, database and storage secrets")
    if not settings.cors_origin_list:
        raise ValueError("Configure CORS_ORIGINS")
    for origin in settings.cors_origin_list:
        parsed = urlsplit(origin)
        if (not parsed.hostname or "*" in origin or parsed.username or parsed.path or
                parsed.query or parsed.fragment or parsed.scheme not in {"https", "http"} or
                (parsed.scheme == "http" and parsed.hostname not in {"localhost", "127.0.0.1", "::1"})):
            raise ValueError("CORS_ORIGINS must contain exact HTTPS origins or loopback URLs")


def check_access(request: Request, settings: Settings) -> JSONResponse | None:
    if request.method in {"GET", "HEAD"} and request.url.path in {"/api/health", "/api/health/db"}:
        return None
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        origin = request.headers.get("origin")
        if (origin is not None and origin not in settings.cors_origin_list) or (
            not origin and request.headers.get("sec-fetch-site") == "cross-site"
        ):
            return JSONResponse({"detail": "请求来源不受信任"}, status_code=403)
    if not settings.access_password:
        return None
    scheme, _, value = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() == "basic":
        try:
            supplied = base64.b64decode(value, validate=True)
        except (ValueError, binascii.Error):
            supplied = b""
        if secrets.compare_digest(supplied, ("admin:" + settings.access_password).encode()):
            return None
    return JSONResponse({"detail": "请先登录"}, status_code=401,
                        headers={"WWW-Authenticate": 'Basic realm="Stock Sim", charset="UTF-8"'})
