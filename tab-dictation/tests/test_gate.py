"""Exercise the HTTP gate before loading models or upgrading sockets."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from websockets.datastructures import Headers
from websockets.http11 import Request
from access import Access
from server import Hub


class GateTest(unittest.IsolatedAsyncioTestCase):
    async def test_gate(self):
        origin = "https://speech.example.test"
        public_url = origin + "/voice"
        with patch.dict(os.environ, OTOJI_ADMIN_USERNAME="test", OTOJI_ADMIN_PASSWORD="test-only-secret"):
            access = Access(":memory:", public_url, private_proxy=True)
        self.addCleanup(access.close)
        hub = Hub(None, public_url, access=access)
        token = access.handle(dict(action="login", username="test", password="test-only-secret"))["token"]

        async def get(path, **headers):
            headers["Host"] = "speech.example.test"
            return await hub.request(None, Request("/voice/" + path, Headers(headers)))

        def grant(resource, audience):
            self.assertTrue(access.handle(dict(action="set_policy", token=token, resource=resource,
                                               audience=audience))["ok"])
        upgrade = dict(Origin=origin, Upgrade="websocket")
        self.assertEqual((await get("admin", Origin="https://other.example.test", Upgrade="websocket")).status_code, 403)
        self.assertEqual((await get("live", **upgrade)).status_code, 403)
        grant("compute", "public")
        self.assertIsNone(await get("live", **upgrade))
        path = "weights/tokens.txt/0"
        self.assertEqual((await get(path)).status_code, 403)
        grant("download", "public")
        grant("compute", "private")
        with TemporaryDirectory() as folder, patch("server.ROOT", Path(folder)):
            share = Path(folder) / "models/share"
            share.mkdir(parents=True)
            (share / "tokens.txt").write_bytes(b"example")
            self.assertEqual((await get(path)).body, b"example")
            self.assertEqual((await get("weights/../secret/0")).status_code, 404)
        self.assertEqual((await get("live", **upgrade)).status_code, 403)
        grant("page", "lan")
        self.assertTrue(access.authorize(None, "page", "127.0.0.1"))
        grant("page", "private")
        self.assertIn(b"gate.js", (await get("")).body)
        self.assertEqual((await get("app.js")).status_code, 403)
        self.assertEqual((await get(path)).status_code, 403)
        self.assertIsNone(await get("admin", **upgrade))
        headers = {"X-OTOJI-Session":token}
        self.assertEqual((await get("access-session", **headers)).status_code, 403)
        headers["Sec-Fetch-Site"] = "same-origin"
        cookie = (await get("access-session", **headers)).headers["Set-Cookie"]
        for field in ("HttpOnly", "Secure", "SameSite=Strict", "Path=/voice/"):
            self.assertIn(field, cookie)
        auth = {"Cookie":cookie.split(";")[0]}
        self.assertIn(b'data-managed="true"', (await get("", **auth)).body)
        self.assertIsNone(await get("live", **auth, **upgrade))
        access.handle(dict(action="logout", token=token))
        self.assertEqual((await get("live", **auth, **upgrade)).status_code, 403)
