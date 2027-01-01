"""Local policy and integration tests. Storage calls never leave the process."""
import base64
import secrets
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from app.core.config import Settings
from app.core.security import validate
from app.main import app, settings
from app.services.storage.types import StorageObject


class SecurityTests(unittest.TestCase):
    def setUp(self):
        self.secret = secrets.token_urlsafe(24)
        gate = patch.object(settings, "access_password", self.secret)
        gate.start()
        self.addCleanup(gate.stop)
        self.client = TestClient(app, base_url="http://localhost")
        self.addCleanup(self.client.close)
        self.auth = ("admin", self.secret)

    def test_config_fails_closed(self):
        config = Settings()
        config.app_env = "production"
        config.cors_origins = "https://stock.example"
        config.database_url = "postgresql+psycopg://operator:" + secrets.token_hex(18) + "@localhost/test"
        config.minio_access_key = "operator"
        config.storage_type = "minio"
        config.minio_secret_key = secrets.token_hex(24)
        config.access_password = self.secret
        validate(config)
        for name, value in (("access_password", ""), ("minio_secret_key", "minioadmin"),
                            ("cors_origins", "*"), ("cors_origins", "http://stock.example"),
                            ("database_url", "postgresql://user:short@localhost/test"),
                            ("access_password", config.minio_secret_key)):
            with self.subTest(name=name), patch.object(config, name, value), self.assertRaises(ValueError):
                validate(config)

    def test_auth_and_origin_policy(self):
        self.assertEqual(self.client.get("/api/health").status_code, 200)
        for url in ("/api/access", "/api/account", "/api/stats/summary", "/api/storage/files/notes/sample"):
            response = self.client.get(url)
            self.assertEqual(response.status_code, 401)
            self.assertIn("Basic", response.headers["www-authenticate"])
        response = self.client.get("/api/access", auth=self.auth)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(self.client.get("/api/access", headers={"host":"untrusted.invalid"}).status_code, 400)
        response = self.client.post("/api/storage/upload", auth=self.auth,
                                    headers={"Origin":"https://untrusted.invalid"})
        self.assertEqual(response.status_code, 403)

    @patch("app.routers.storage.get_storage_service")
    def test_images(self, service):
        upload = "/api/storage/upload?folder=notes/42&filename=figure.png"
        headers = {"content-type": "image/png"}
        sample = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=")
        for url, data, expected in ((upload,b"not an image",415), (upload.replace(".png",".svg"),sample,415),
                                    (upload.replace("notes/42","archive"),sample,400),
                                    (upload,bytes(10485761),413)):
            self.assertEqual(self.client.post(url,content=data,headers=headers,auth=self.auth).status_code, expected)
        service.assert_not_called()
        store = service.return_value
        store.upload.side_effect = lambda key, **kw: StorageObject(key, "", "test")
        result = self.client.post(upload, content=sample, headers=headers, auth=self.auth)
        self.assertEqual(result.status_code, 200, result.text)
        store.download.return_value = sample, "text/plain"
        image = self.client.get(result.json()["url"], auth=self.auth)
        self.assertEqual(image.content, sample)
        self.assertEqual(image.headers["content-type"], "image/png")
        self.assertEqual(image.headers["x-content-type-options"], "nosniff")
        self.assertIn("sandbox", image.headers["content-security-policy"])

    @patch("app.routers.storage.get_storage_service", side_effect=TimeoutError("internal configuration"))
    def test_storage_outage_is_sanitized(self, _):
        result = self.client.get("/api/storage/files/notes/20250101/test.png", auth=self.auth)
        self.assertEqual(result.status_code, 502)
        self.assertNotIn("internal configuration", result.text)
