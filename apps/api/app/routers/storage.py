import re
import uuid
from datetime import datetime, timezone
from pathlib import PurePosixPath

from fastapi import APIRouter, HTTPException, Query, Request, status
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from app.schemas import StorageUploadRead
from app.services.storage import get_storage_service

router = APIRouter(prefix="/api/storage", tags=["storage"])

IMAGE_TYPES = {
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
    ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp",
}
NOTE_FOLDER = r"notes(?:/[0-9]{1,20})?"
MAX_UPLOAD_BYTES = 10 * 1024 * 1024  # 10MB


def sanitize_filename(filename: str | None) -> str:
    name = PurePosixPath((filename or "file").replace("\\", "/")).name
    name = re.sub(r"[^\w.\-]+", "_", name, flags=re.UNICODE).strip("._")
    return name or "file"


def build_object_key(filename: str, folder: str = "notes") -> str:
    if not re.fullmatch(NOTE_FOLDER, folder):
        raise HTTPException(400, "无效的笔记目录")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d")
    unique = uuid.uuid4().hex[:12]
    safe_name = sanitize_filename(filename)
    return f"{folder.strip('/')}/{stamp}/{unique}_{safe_name}"


def public_file_url(key: str) -> str:
    return f"/api/storage/files/{key.lstrip('/')}"


def image_type(data: bytes) -> str:
    # Only serve recognized raster containers. Do not decode untrusted pixels in the API.
    if 0 < len(data) <= MAX_UPLOAD_BYTES:
        if (data.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
                and len(data) >= 45 and data.endswith(b"IEND\xaeB\x60\x82")):
            return "image/png"
        if len(data) > 16 and data.startswith(b"\xff\xd8\xff") and data.endswith(b"\xff\xd9"):
            return "image/jpeg"
        if len(data) > 13 and data.startswith((b"GIF87a", b"GIF89a")) and data.endswith(b";"):
            return "image/gif"
        if (data.startswith(b"RIFF") and data[8:16] in (b"WEBPVP8 ", b"WEBPVP8L", b"WEBPVP8X")
                and int.from_bytes(data[4:8], "little") + 8 == len(data)):
            return "image/webp"
        if len(data) >= 54 and data.startswith(b"BM") and int.from_bytes(data[2:6], "little") == len(data):
            return "image/bmp"
    raise HTTPException(415, "仅支持 PNG、JPEG、GIF、WebP 和 BMP 位图")


@router.post("/upload", response_model=StorageUploadRead)
async def upload_file(
    request: Request,
    folder: str = Query("notes"),
    filename: str = Query("image.png", max_length=180),
) -> StorageUploadRead:
    """上传图片：请求体为原始二进制，Content-Type 为图片 MIME。"""
    key = build_object_key(filename, folder)
    declared = request.headers.get("content-type", "").partition(";")[0].strip().lower()
    expected = IMAGE_TYPES.get(PurePosixPath(key).suffix.lower())
    if not expected or declared.replace("image/jpg", "image/jpeg") not in {expected, "application/octet-stream"}:
        raise HTTPException(415, "图片类型和扩展名不一致")
    length = request.headers.get("content-length")
    if length and (not length.isdecimal() or len(length) > 10 or int(length) > MAX_UPLOAD_BYTES):
        raise HTTPException(413, "图片大小不能超过 10MB")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, "图片大小不能超过 10MB")
        body.extend(chunk)
    data = bytes(body)
    mime = image_type(data)
    if mime != expected:
        raise HTTPException(415, "图片内容和扩展名不一致")
    try:
        storage = await run_in_threadpool(get_storage_service)
        obj = await run_in_threadpool(storage.upload,
            key=key,
            data=data,
            content_type=mime,
            size=len(data),
        )
    except Exception as exc:
        raise HTTPException(502, "图片上传失败，请检查对象存储服务") from exc

    return StorageUploadRead(
        key=obj.key,
        url=public_file_url(obj.key),
        bucket=obj.bucket,
        content_type=obj.content_type or mime,
        size=obj.size or len(data),
    )


@router.get("/files/{file_key:path}")
def download_file(file_key: str) -> Response:
    if not re.fullmatch(NOTE_FOLDER + r"/[0-9]{8}/[\w.\-]{1,210}", file_key):
        raise HTTPException(400, "无效的文件路径")
    try:
        storage = get_storage_service()
        if not storage.exists(file_key):
            raise HTTPException(404, "文件不存在")
        data, _ = storage.download(file_key)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, "图片读取失败，请检查对象存储服务") from exc
    return Response(content=data, media_type=image_type(data), headers={
        "Cache-Control": "private, no-store",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Content-Type-Options": "nosniff",
    })
