"""Optional single-process access control for the self-hosted dictation server."""
from __future__ import annotations

from collections import deque
import hashlib
from ipaddress import ip_address, ip_network
import os
import re
import secrets
import sqlite3
import threading
from time import monotonic


_DEFAULTS = {"page": "public", "download": "private", "compute": "private"}
_LAN = tuple(map(ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7")))
_TTL = 8 * 3600


def _name(value):
    return isinstance(value, str) and bool(re.fullmatch(r"[\w.@-]{1,64}", value))


def _password(value, minimum=1):
    return (isinstance(value, str) and minimum <= len(value) <= 1024
            and not re.search(r"[\ud800-\udfff]", value))


def _digest(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=16384, r=8, p=2, dklen=32)


def _address(peer):
    if isinstance(peer, tuple) and peer:
        peer = peer[0]
    if not isinstance(peer, str):
        return None
    try:
        address = ip_address(peer)
        return getattr(address, "ipv4_mapped", None) or address
    except ValueError:
        return None


class Access:
    """Use handle() in a worker thread. Session checks never wait for scrypt."""

    def __init__(self, path, public_url="", *, private_proxy=False):
        self._admin = os.getenv("OTOJI_ADMIN_USERNAME")
        password = os.getenv("OTOJI_ADMIN_PASSWORD")
        if not _name(self._admin) or not _password(password):
            raise ValueError("Set OTOJI_ADMIN_USERNAME and OTOJI_ADMIN_PASSWORD")
        salt = secrets.token_bytes(16)
        self._credentials = (salt, _digest(password, salt))
        self._proxied = bool(public_url) and not private_proxy
        self._lock = threading.RLock()
        self._writes = threading.Lock()
        self._sessions = {}
        self._failures = deque()
        self._db = sqlite3.connect(path, check_same_thread=False)
        self._db.executescript("""
            PRAGMA foreign_keys = ON;
            CREATE TABLE IF NOT EXISTS users (
                name TEXT PRIMARY KEY, salt BLOB NOT NULL, digest BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS policies (
                resource TEXT PRIMARY KEY, audience TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS grants (
                resource TEXT REFERENCES policies(resource),
                name TEXT REFERENCES users(name) ON DELETE CASCADE,
                PRIMARY KEY (resource, name));
        """)
        with self._db:
            self._db.executemany("INSERT OR IGNORE INTO policies VALUES (?, ?)", _DEFAULTS.items())
        if self._lookup(self._admin):
            self.close()
            raise ValueError("Admin name conflicts with an existing local user")
        self._policies = self._read_policies()

    def close(self):
        self._db.close()

    def _lookup(self, name):
        return self._db.execute("SELECT salt, digest FROM users WHERE name=?", (name,)).fetchone()

    def _read_policies(self):
        policies = {key: {"audience": audience, "users": []}
                    for key, audience in self._db.execute("SELECT resource, audience FROM policies")}
        for resource, name in self._db.execute("SELECT resource, name FROM grants ORDER BY name"):
            policies[resource]["users"].append(name)
        return policies

    def _user(self, token):
        if not isinstance(token, str):
            return None
        with self._lock:
            session = self._sessions.get(token)
            if session and session[1] > monotonic():
                return session[0]
            self._sessions.pop(token, None)
            return None

    def valid(self, token):
        return self._user(token) is not None

    def is_admin(self, token):
        return self._user(token) == self._admin

    def authorize(self, token, resource, peer):
        if resource not in _DEFAULTS:
            return False
        user = self._user(token)
        policy = self._policies[resource]
        audience = policy["audience"]
        if user == self._admin or audience == "public":
            return True
        if audience == "users":
            return user in policy["users"]
        if audience == "lan":
            address = _address(peer)
            if address is None:
                return False
            if address.is_loopback:
                return not self._proxied
            return any(address in network for network in _LAN)
        return False

    def _status(self, token, peer):
        user = self._user(token)
        admin = user == self._admin
        result = {"ok": True, "username": user, "admin": admin,
                  "allowed": {key: self.authorize(token, key, peer) for key in _DEFAULTS}}
        if admin:
            result["users"] = [row[0] for row in self._db.execute("SELECT name FROM users ORDER BY name")]
            result["policies"] = {key: {"audience": policy["audience"], "users": policy["users"][:]}
                                  for key, policy in self._policies.items()}
        return result

    def _login(self, name, password, peer):
        now = monotonic()
        address = _address(peer)
        failures = self._failures
        while failures and failures[0][0] <= now - 60:
            failures.popleft()
        if (len(failures) >= 100 or sum(ip == address for _, ip, _ in failures) >= 30
                or sum(who == name for _, _, who in failures) >= 5):
            return {"ok": False, "error": "rate_limited"}
        creds = self._credentials if name == self._admin else self._lookup(name)
        # Unknown names pay the same password hashing cost.
        salt, expected = creds or self._credentials
        if not secrets.compare_digest(_digest(password, salt), expected) or not creds:
            failures.append((now, address, name))
            return {"ok": False, "error": "invalid_credentials"}
        token = secrets.token_urlsafe(32)
        with self._lock:
            self._sessions = {key: entry for key, entry in self._sessions.items() if entry[1] > now}
            self._sessions[token] = (name, now + _TTL)
        return {**self._status(token, peer), "token": token}

    def handle(self, message, peer=None):
        invalid = {"ok": False, "error": "invalid_request"}
        if not isinstance(message, dict):
            return invalid
        action, token = message.get("action"), message.get("token")
        name, password = message.get("username"), message.get("password")
        with self._writes:
            if action == "login":
                if not _name(name) or not _password(password):
                    return invalid
                return self._login(name, password, peer)
            if action == "logout":
                if isinstance(token, str):
                    with self._lock:
                        self._sessions.pop(token, None)
                return self._status(None, peer)
            if action == "status":
                return self._status(token, peer)
            if not self.is_admin(token):
                return {"ok": False, "error": "forbidden"}
            if action == "set_policy":
                resource, audience = message.get("resource"), message.get("audience")
                users = message.get("users", [])
                if (not isinstance(resource, str) or resource not in _DEFAULTS
                        or audience not in ("private", "public", "lan", "users")
                        or not isinstance(users, list) or not all(map(_name, users))):
                    return invalid
                if any(not self._lookup(user) for user in set(users)):
                    return {"ok": False, "error": "unknown_user"}
                with self._db:
                    self._db.execute("UPDATE policies SET audience=? WHERE resource=?", (audience, resource))
                    self._db.execute("DELETE FROM grants WHERE resource=?", (resource,))
                    self._db.executemany("INSERT INTO grants VALUES (?, ?)",
                                         ((resource, user) for user in set(users)))
            elif action in ("set_user", "delete_user") and _name(name) and name != self._admin:
                if action == "set_user":
                    if not _password(password, minimum=8):
                        return invalid
                    salt = secrets.token_bytes(16)
                    digest = _digest(password, salt)
                    with self._db:
                        self._db.execute("""INSERT INTO users VALUES (?, ?, ?)
                            ON CONFLICT(name) DO UPDATE SET salt=excluded.salt,digest=excluded.digest""",
                                         (name, salt, digest))
                else:
                    with self._db:
                        if not self._db.execute("DELETE FROM users WHERE name=?", (name,)).rowcount:
                            return {"ok": False, "error": "unknown_user"}
                with self._lock:
                    self._sessions = {k: v for k, v in self._sessions.items() if v[0] != name}
            else:
                return invalid
            self._policies = self._read_policies()
            return self._status(token, peer)
