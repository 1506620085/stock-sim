"""Offline invariants for both Compose variants. No Docker daemon or real credentials."""
from pathlib import Path
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[3]


class DeploymentTests(unittest.TestCase):
    def test_deployment_profiles(self):
        for name in ("allinone", "external"):
            with self.subTest(mode=name):
                config = yaml.safe_load((ROOT / f"docker-compose.{name}.yml").read_text(encoding="utf-8"))
                services = config["services"]
                ports = [port for service in services.values() for port in service.get("ports", [])]
                self.assertEqual(ports, ["127.0.0.1:${WEB_PORT:-8080}:80"])
                backend = services["api" if name == "external" else "app"]
                env = backend["environment"]
                self.assertEqual(env["APP_ENV"], "production")
                self.assertIn(":?", env["STOCK_SIM_PASSWORD"])
                self.assertIn("POSTGRES_PASSWORD:?", env["DATABASE_URL"])
                for service in services.values():
                    self.assertTrue((ROOT / service["build"]["dockerfile"]).is_file())
                    self.assertIn("/api/health/db", " ".join(service["healthcheck"]["test"]))
                nginx = (ROOT / "docker" / name / "nginx.conf").read_text(encoding="utf-8")
                for directive in ("auth_request /_access;", "internal;", "limit_req zone=",
                                  "Content-Security-Policy", "server_tokens off;"):
                    self.assertIn(directive, nginx)
                self.assertEqual(nginx.count("{"), nginx.count("}"))

    def test_build_context(self):
        excludes = (ROOT / ".dockerignore").read_text().splitlines()
        for pattern in ("**/.env", "**/.env.*", "**/.venv*", "**/*.dump", "**/*.key"):
            self.assertIn(pattern, excludes)

