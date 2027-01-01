from typing import BinaryIO
from urllib.parse import urlparse

import urllib3
from minio import Minio
from minio.error import S3Error

from app.services.storage.base import StorageProvider
from app.services.storage.types import StorageObject
from app.services.storage.utils import normalize_key, read_payload


def _parse_minio_endpoint(endpoint: str, use_ssl: bool) -> tuple[str, bool]:
    raw = endpoint.strip()
    if "://" not in raw:
        raw = f"http://{raw}"
    parsed = urlparse(raw)
    host = parsed.netloc or parsed.path
    secure = use_ssl or parsed.scheme == "https"
    return host, secure


class MinioStorageProvider(StorageProvider):
    def __init__(
        self,
        *,
        endpoint: str,
        access_key: str,
        secret_key: str,
        bucket: str,
        region: str = "",
        use_ssl: bool = False,
        public_endpoint: str = "",
    ) -> None:
        host, secure = _parse_minio_endpoint(endpoint, use_ssl)
        self._bucket = bucket
        self._public_endpoint = public_endpoint.strip()
        self._client = Minio(
            host,
            access_key=access_key,
            secret_key=secret_key,
            secure=secure,
            region=region or None,
            http_client=urllib3.PoolManager(
                timeout=urllib3.Timeout(connect=4, read=30),
                retries=urllib3.Retry(total=1, allowed_methods={"HEAD", "GET"}),
            ),
        )
        self._ensure_bucket()

    def _ensure_bucket(self) -> None:
        if not self._client.bucket_exists(self._bucket):
            self._client.make_bucket(self._bucket)

    def upload(
        self,
        *,
        key: str,
        data: bytes | BinaryIO,
        content_type: str | None = None,
        size: int | None = None,
    ) -> StorageObject:
        object_key = normalize_key(key)
        payload, payload_size = read_payload(data, size)
        self._client.put_object(
            self._bucket,
            object_key,
            payload,
            payload_size,
            content_type=content_type or "application/octet-stream",
        )
        return StorageObject(
            key=object_key,
            url=self.get_url(object_key),
            bucket=self._bucket,
            content_type=content_type,
            size=payload_size,
        )

    def delete(self, key: str) -> None:
        self._client.remove_object(self._bucket, normalize_key(key))

    def get_url(self, key: str, *, expires_in: int = 3600) -> str:
        from datetime import timedelta

        url = self._client.presigned_get_object(
            self._bucket,
            normalize_key(key),
            expires=timedelta(seconds=expires_in),
        )
        if not self._public_endpoint:
            return url

        signed = urlparse(url)
        public = urlparse(
            self._public_endpoint if "://" in self._public_endpoint else f"http://{self._public_endpoint}"
        )
        public_netloc = public.netloc or public.path
        if not public_netloc:
            return url
        return url.replace(f"{signed.scheme}://{signed.netloc}", f"{public.scheme or 'http'}://{public_netloc}", 1)

    def exists(self, key: str) -> bool:
        try:
            self._client.stat_object(self._bucket, normalize_key(key))
            return True
        except S3Error:
            return False

    def download(self, key: str) -> tuple[bytes, str | None]:
        object_key = normalize_key(key)
        response = None
        try:
            response = self._client.get_object(self._bucket, object_key)
            data = response.read()
            content_type = response.headers.get("Content-Type")
            return data, content_type
        finally:
            if response is not None:
                response.close()
                response.release_conn()
