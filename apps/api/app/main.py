import logging
from time import perf_counter
from uuid import uuid4
from urllib.parse import urlsplit

from sqlalchemy.exc import IntegrityError, OperationalError, TimeoutError as PoolTimeout
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from app.core.config import get_settings
from app.core.security import check_access, validate
from app.routers import business, market_ops
from app.routers import health, instruments, ledger, notes, replay_sessions, settings as settings_router, stats, storage, trades, training, watchlist

settings = get_settings()

validate(settings)
app = FastAPI(title=settings.app_name, version=settings.app_version,
              openapi_url=None if settings.app_env == "production" else "/openapi.json")


logger = logging.getLogger("uvicorn.error")


@app.middleware("http")
async def trace_request(request: Request, call_next):
    request_id = uuid4().hex
    start = perf_counter()
    try:
        response = check_access(request, settings) or await call_next(request)
    except Exception as exc:
        # Never include the SQL, bind values, credentials or submitted notes in errors.
        code = getattr(getattr(exc, "orig", None), "sqlstate", None)
        if isinstance(exc, IntegrityError) and code in {"23503", "23505"}:
            status, detail = 409, "数据已发生变化或记录重复，请刷新后重试"
        elif isinstance(exc, (OperationalError, PoolTimeout)):
            status, detail = 503, "数据库暂时不可用，请稍后重试"
        else:
            status, detail = 500, "服务器内部错误，请稍后重试"
        logger.error("request_id=%s exception=%s sqlstate=%s", request_id, type(exc).__name__, code)
        response = JSONResponse(status_code=status, content={"detail": detail, "request_id": request_id})
    elapsed = (perf_counter() - start) * 1000
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers.setdefault("Cache-Control", "no-store")
    response.headers["X-Request-Id"] = request_id
    response.headers["Server-Timing"] = f"app;dur={elapsed:.1f}"
    log = logger.warning if elapsed >= 500 or response.status_code >= 400 else logger.info
    log("request_id=%s method=%s route=%s status=%s ms=%.1f", request_id, request.method,
        getattr(request.scope.get("route"), "path", "-"), response.status_code, elapsed)
    return response


app.add_middleware(
    TrustedHostMiddleware,
    allowed_hosts=["127.0.0.1", "localhost", *(urlsplit(origin).hostname for origin in settings.cors_origin_list)],
)

if settings.trust_proxy_headers:
    app.add_middleware(ProxyHeadersMiddleware, trusted_hosts=settings.trusted_proxies)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE"],
    allow_headers=["Authorization", "Content-Type", "X-Account-Id"],
    expose_headers=["X-Request-Id", "Server-Timing"],
)

@app.get("/api/access", include_in_schema=False)
def access():
    return {"authenticated": True}


app.include_router(health.router)
app.include_router(business.router)
app.include_router(market_ops.router)
app.include_router(instruments.router)
app.include_router(watchlist.router)
app.include_router(replay_sessions.router)
app.include_router(trades.router)
app.include_router(ledger.router)
app.include_router(training.router)
app.include_router(stats.router)
app.include_router(notes.router)
app.include_router(storage.router)
app.include_router(settings_router.router)
