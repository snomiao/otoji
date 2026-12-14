"""Offline access checks. Neither a microphone nor model files are needed."""
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from access import Access


class AccessTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "access.sqlite"
        env = patch.dict(os.environ, OTOJI_ADMIN_USERNAME="owner",
                         OTOJI_ADMIN_PASSWORD="test-owner-pass")
        env.start()
        self.addCleanup(env.stop)
        self.open()

    def open(self, url=""):
        self.service = Access(self.path, public_url=url)
        self.addCleanup(self.service.close)
        self.token = self.login("owner", "test-owner-pass")

    def login(self, name="小明", password="test-client-pass"):
        return self.service.handle({"action": "login", "username": name, "password": password})["token"]

    def admin(self, action, **fields):
        return self.service.handle({"action": action, "token": self.token, **fields})

    def create(self):
        self.assertTrue(self.admin("set_user", username="小明", password="test-client-pass")["ok"])
        return self.login()

    def test_defaults_no_fallback(self):
        anon = self.service.handle({"action": "status"})
        self.assertEqual(anon["allowed"], {"page": True, "download": False, "compute": False})
        self.assertNotIn("users", anon)
        self.assertNotIn("policies", anon)
        self.assertTrue(self.service.is_admin(self.token))
        self.assertTrue(all(self.admin("status")["allowed"].values()))
        self.assertFalse(self.service.authorize(self.token, "other", None))
        with patch.dict(os.environ, OTOJI_ADMIN_PASSWORD=""):
            with self.assertRaises(ValueError):
                Access(self.path)

    def test_durable_independent_grants(self):
        user = self.create()
        self.admin("set_policy", resource="page", audience="private")
        self.admin("set_policy", resource="compute", audience="users", users=["小明"])
        self.admin("set_policy", resource="download", audience="public")
        self.service.close()
        self.open()
        self.assertFalse(self.service.valid(user))
        with sqlite3.connect(self.path) as db:
            self.assertNotIn("test-client-pass", str(db.execute("SELECT * FROM users").fetchall()))
        db.close()
        status = self.service.handle({"action": "status", "token": self.login()})
        self.assertEqual(status["allowed"], {"page": False, "compute": True, "download": True})
        self.assertNotIn("policies", status)
        self.assertFalse(self.service.authorize(None, "compute", "192.168.1.1"))
        self.assertTrue(self.service.authorize(None, "download", None))

    def test_lan(self):
        self.admin("set_policy", resource="page", audience="lan")
        self.assertTrue(self.service.authorize(None, "page", ("127.0.0.1", 123)))
        self.service.close()
        self.open("https://host.example/otoji/")
        for peer in (None, ("::1", 123), "::ffff:127.0.0.1", "127.0.0.1", "203.0.113.2",
                     "100.64.1.1", "0.0.0.0", {"X-Forwarded-For": "192.168.1.1"}):
            self.assertFalse(self.service.authorize(None, "page", peer))
        for peer in (("10.0.0.1", 123), "172.31.0.1", "192.168.1.1", "::ffff:10.0.0.1", "fd00::1"):
            self.assertTrue(self.service.authorize(None, "page", peer))

    def test_revoke_and_no_grant_reuse(self):
        user = self.create()
        self.admin("set_policy", resource="download", audience="users", users=["小明"])
        self.admin("set_user", username="小明", password="another-password")
        self.assertFalse(self.service.valid(user))
        new = self.login(password="another-password")
        self.assertTrue(self.service.authorize(new, "download", None))
        self.admin("delete_user", username="小明")
        self.assertFalse(self.service.valid(new))
        self.assertFalse(self.service.authorize(self.create(), "download", None))

    def test_admin_only_and_validation(self):
        user = self.create()
        for action in ["set_user", "delete_user", "set_policy"]:
            self.assertEqual(self.service.handle({"action": action, "token": user})["error"], "forbidden")
        self.assertFalse(self.admin("delete_user", username="owner")["ok"])
        self.assertFalse(self.admin("set_policy", resource="page", audience="users", users=["missing"])["ok"])
        self.assertFalse(self.admin("set_policy", resource=[], audience="public")["ok"])
        self.assertFalse(self.admin("set_user", username="bad", password="short")["ok"])
        self.assertFalse(self.admin("set_user", username="bad", password="malformed\ud800")["ok"])
        self.assertTrue(self.service.authorize(None, "page", None))

    def test_throttle_logout_and_expiry(self):
        request = {"action": "login", "username": "owner", "password": "bad"}
        for _ in range(5):
            self.assertEqual(self.service.handle(request)["error"], "invalid_credentials")
        self.assertEqual(self.service.handle(request)["error"], "rate_limited")
        self.admin("logout")
        self.assertFalse(self.service.valid(self.token))
        with patch("access.monotonic", return_value=10**10) as clock:
            token = self.login("owner", "test-owner-pass")
            self.assertTrue(self.service.valid(token))
            clock.return_value += 8 * 3600
            self.assertFalse(self.service.valid(token))
