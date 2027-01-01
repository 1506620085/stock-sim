import unittest

from sqlalchemy.exc import IntegrityError, TimeoutError
from starlette.requests import Request

from app.main import trace_request


class Duplicate(Exception):
    sqlstate = "23505"


class TraceTests(unittest.IsolatedAsyncioTestCase):
    async def test_errors_are_correlated_and_sanitized(self):
        for status, error in (
            (409, IntegrityError("SQL", {"value": "private-note"}, Duplicate())),
            (503, TimeoutError("private-note")),
            (500, RuntimeError("private-note")),
        ):
            with self.subTest(status=status):
                async def fail(_):
                    raise error

                request = Request({"type": "http", "method": "POST", "path": "/api/test", "headers": []})
                with self.assertLogs("uvicorn.error", level="WARNING") as captured:
                    response = await trace_request(request, fail)
                self.assertEqual(response.status_code, status)
                request_id = response.headers["X-Request-Id"]
                self.assertIn(request_id.encode(), response.body)
                self.assertIn(request_id, captured.output[0])
                self.assertNotIn(b"private-note", response.body)
                self.assertNotIn("private-note", str(captured.output))
                self.assertIn("app;dur=", response.headers["Server-Timing"])
