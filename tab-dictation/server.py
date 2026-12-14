"""Single loopback origin for the microphone page, installer and local recognition."""
from __future__ import annotations

import argparse
import base64
import asyncio
import json
import logging
import math
from pathlib import Path
import re
import secrets
import struct
from urllib.parse import urlsplit

from websockets.asyncio.server import serve
from websockets.datastructures import Headers
from websockets.exceptions import ConnectionClosed
from websockets.http11 import Response

from ledger import Entry
from prepare_words import build as build_client
from timeline import Timeline, now_ms
from word_budget import HINTS, MAX_CHARS, MAX_WORDS, PromptBudget

BYTE_BUDGET = PromptBudget()

ROOT = Path(__file__).resolve().parent
HOST = "127.0.0.1"
PORT = 17860
# Preserve a warm recognizer across short reconnects and Vite module swaps.
LAZY_IDLE_SECONDS = 30
ORIGIN = f"http://{HOST}:{PORT}"
PUBLIC = {
    "/": ("index.html", "text/html"),
    "/app.js": ("app.js", "text/javascript"),
    "/meter.js": ("meter.js", "text/javascript"),
    "/polish.js": ("polish.js", "text/javascript"),
    "/reading.js": ("reading.js", "text/javascript"),
    "/reading.css": ("reading.css", "text/css"),
    "/screen.js": ("screen.js", "text/javascript"),
    "/screen.css": ("screen.css", "text/css"),
    "/style.css": ("style.css", "text/css"),
    "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json"),
    "/install.js": ("install.js", "text/javascript"),
    "/icon-192.png": ("icon-192.png", "image/png"),
    "/icon-512.png": ("icon-512.png", "image/png"),
    "/tab-dictation.user.js": ("tab-dictation.user.js", "text/javascript"),
    "/tab-dictation.dev.user.js": ("tab-dictation.dev.user.js", "text/javascript"),
    "/__vite-plugin-monkey.install.user.js": ("tab-dictation.dev.user.js", "text/javascript"),
}
SHARED_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "microphone=(self), camera=(), geolocation=()",
    "Content-Security-Policy": (
        "default-src 'none'; manifest-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
        "worker-src 'self'; connect-src 'self' ws://127.0.0.1:17860 https://*.workers.dev; "
        "frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    ),
}


def reply(status, body, content_type="application/json"):
    if not isinstance(body, bytes):
        body = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode()
    headers = Headers({**SHARED_HEADERS, "Content-Type": content_type if content_type == "image/png" else content_type + "; charset=utf-8",
                       "Content-Length": str(len(body)), "Connection": "close"})
    return Response(status, {200: "OK", 400: "Bad Request", 403: "Forbidden",
                             404: "Not Found", 410: "Gone"}[status], headers, body)


def header(request, name):
    values = request.headers.get_all(name)
    return values[0] if len(values) == 1 else ""


def vocabulary(words):
    """Bound prompt size. Never interpret markup or arbitrary page instructions."""
    result = []
    seen = set()
    remaining = MAX_CHARS
    if not isinstance(words, (tuple, list)):
        return ()
    for term in words:
        if not isinstance(term, str):
            continue
        term = term.strip()
        if not re.fullmatch(r"[\w][\w .+#-]{0,23}", term) or not any(c.isalpha() for c in term):
            continue
        if term.casefold() in seen or len(term) > remaining:
            continue
        result.append(term)
        seen.add(term.casefold())
        remaining -= len(term) + 1
        if len(result) == MAX_WORDS:
            break
    return tuple(result)


def load_native(mode, threads, existing=None):
    """Only run from the selected local microphone's startup thread."""
    from recognizer import Models
    from setup_models import ensure, VAD, SENSE, QWEN

    ensure(VAD)
    ensure(SENSE)
    if mode != "lite":
        try:
            ensure(QWEN)
            if existing is not None:
                existing.enable_precise(ROOT / "models", threads)
                return existing
            models = Models(ROOT / "models", threads, fast_only=False)
            if not models.precise:
                models.close()
                raise RuntimeError("Qwen3 ASR is missing")
            return models
        except Exception:
            if mode != "auto":
                raise
            logging.warning("Qwen3 ASR unavailable, using SenseVoice", exc_info=True)
    return existing or Models(ROOT / "models", threads, fast_only=True)


class SenseOnly:
    """Pin this session to the fast lane even if another profile adds Qwen."""
    precise = None
    prompt = None

    def __init__(self, models):
        self.detector = models.detector
        self.decode = models.decode


def hotword_spans(text, words):
    """UTF-16 offsets only. Include one term of context before the 240-unit preview."""
    start = max(0, len(text) - 265)
    pattern = "|".join(
        (r"(?<![a-z0-9])" if w[0].isascii() and w[0].isalnum() else "") +
        re.escape(w) +
        (r"(?![a-z0-9])" if w[-1].isascii() and w[-1].isalnum() else "")
        for w in sorted(filter(bool, words), key=len, reverse=True))
    if not pattern:
        return []
    offsets = [len(text[:start].encode("utf-16-le")) // 2]
    for char in text[start:]:
        offsets.append(offsets[-1] + (2 if ord(char) > 0xffff else 1))
    return [[offsets[m.start()-start], offsets[m.end()-start]]
            for m in re.compile(pattern, re.I).finditer(text, start)]


class Session:
    """One microphone owns all audio, preferences, focus history and replies."""

    def __init__(self, models):
        self.models = models
        self.manual = ()
        self.context = False
        self.polish = False
        self.clock = 0
        self.synced = False
        self.timeline = None
        self.socket = None
        self.capability = secrets.token_hex(24)

    def stop(self):
        self.manual = ()
        self.context = False
        self.polish = False
        self.capability = ""
        if self.timeline:
            self.timeline.close()
        self.timeline = None
        if self.socket:
            asyncio.create_task(self.socket.close())
        self.socket = None

    def query(self, path, request):
        if path == "/stop":
            self.stop()
            return reply(200, {"stopped": True})
        key = header(request, "X-TD-Target")
        if not re.fullmatch("[0-9a-f]{32}", key):
            return reply(400, {"error": "target required"})
        try:
            start, at, since = [int(header(request, "X-TD-" + name))
                                for name in ("Start", "At", "Version")]
            mode = header(request, "X-TD-Mode")
            target = self.timeline.tick(key, start, at, path == "/release", now_ms() + self.clock, mode=mode)
            if mode:
                return reply(200, target.snapshot(since))
            get = lambda name: header(request, name)
            if target.entry is None:
                target.entry = Entry.read(get)
            target.entry.acknowledge(get, self.polish)
            if not self.context:
                target.entry.context = ()
            if target.entry.context:
                private = {word.casefold() for word in self.manual}
                target.entry.context = tuple(w for w in target.entry.context if w.casefold() not in private)
            engine = target.engine
            if not target.released and self.models.precise:
                raw = header(request, "X-TD-Words")
                if self.context and raw and len(raw) <= 2400:
                    try:
                        words = json.loads(base64.b64decode(raw, validate=True))
                        engine.page_words = vocabulary(words)
                    except (ValueError, TypeError):
                        engine.page_words = ()
                self.set_hints(engine)
            result = target.snapshot(since)
            target.entry.remember(result)
            if result.get("text") and engine.hotwords:
                result["hotwordSpans"] = hotword_spans(result["text"], engine.hotwords)
            return reply(200, dict(result, hotwordCount=len(engine.hotwords), polish=self.polish,
                                   manual=engine.word_source, hintCost=engine.hint_cost,
                                   hintLimit=HINTS if self.models.precise else 0,
                                   finalLength=getattr(engine, "final_length", None),
                                   speech=bool(engine.live), refining=bool(engine.jobs) and not engine.live))
        except OverflowError:
            self.stop()
            return reply(403, {"error": "session ended"})
        except ValueError:
            return reply(410, {"error": "target expired"})

    def sync_clock(self, stamp, now):
        # A cold browser or congested link can delay the first packet. Use the
        # best observed lower bound on the client's clock as fresher packets
        # arrive. Otherwise one late packet can invalidate every later tick.
        if not isinstance(stamp, (int, float)) or abs(stamp - now) >= 86_400_000 or not math.isfinite(stamp):
            return False
        delta = round(stamp) - now
        if not self.synced or delta > self.clock:
            self.clock = delta
            self.synced = True
        return True

    def set_hints(self, engine):
        page = engine.page_words if self.context else ()
        if engine.word_input == (self.manual, page):
            return
        terms = vocabulary([*self.manual, *page])
        budget = getattr(self.models, "prompt", None) or BYTE_BUDGET
        engine.hotwords, engine.word_source, engine.hint_cost = budget.fit(terms, len(self.manual))
        engine.word_input = (self.manual, page)

    async def run(self, ws):
        self.socket = ws
        last_status = 0
        try:
            from recognizer import Recognizer
            self.timeline = Timeline(lambda: Recognizer(self.models), log_gaps=True)
            await ws.send(json.dumps({"type": "ready", "key": self.capability,
                                      "vocabulary": bool(self.models.precise), "timing": True}))
            async for packet in ws:
                if packet == "stop":
                    break
                if ws is not self.socket:
                    return
                if isinstance(packet, str):
                    try:
                        prefs = json.loads(packet)
                        if isinstance(prefs, dict) and prefs.get("type") == "clock":
                            self.sync_clock(prefs.get("at"), now_ms())
                            continue
                        if isinstance(prefs, dict) and prefs.get("type") == "polish":
                            self.polish = prefs.get("enabled") is True
                            if not self.polish:
                                for target in self.timeline.targets.values():
                                    if target.entry:
                                        target.entry.context = ()
                            continue
                        if isinstance(prefs, dict) and prefs.get("type") == "vocabulary":
                            self.manual = vocabulary(prefs.get("manual"))
                            self.context = prefs.get("context") is True
                            private = {word.casefold() for word in self.manual}
                            for target in self.timeline.targets.values():
                                if not target.mode:
                                    if not self.context:
                                        target.engine.page_words = ()
                                    if self.models.precise and (not target.released or not self.context):
                                        self.set_hints(target.engine)
                                if target.entry:
                                    target.entry.context = tuple(w for w in target.entry.context
                                                                 if self.context and w.casefold() not in private)
                            continue
                    except ValueError:
                        pass
                if not isinstance(packet, bytes) or len(packet) != 648:
                    await ws.close(1003, "expected 20ms of 16kHz mono PCM16LE")
                    return
                now = now_ms()
                stamp = struct.unpack_from("<d", packet)[0]
                if not self.sync_clock(stamp + 20, now):
                    continue
                now += self.clock
                self.timeline.frame(stamp, packet[8:], now)
                if now - last_status >= 160:
                    last_status = now
                    active_timeline = self.timeline
                    for msg in active_timeline.log_events(self.polish):
                        if ws is not self.socket:
                            return
                        await ws.send(json.dumps(msg, ensure_ascii=False))
                    current = [(key, t) for key, t in active_timeline.targets.items() if
                               not t.mode and not t.released and not t.engine.closed and now - t.confirmed < 600]
                    await ws.send(json.dumps({"type": "status", "target": bool(current),
                                              "route": max(current, key=lambda pair: pair[1].start)[0] if current else "",
                                              "speech": any(t.engine.live for _, t in current)}))
        except ConnectionClosed:
            pass
        finally:
            if ws is self.socket:
                self.stop()


class Hub:
    def __init__(self, models, public_url="", port=PORT, *, load_models=None, dev=False, precise=True,
                 model_selection=False, release_idle=True):
        self.port = port
        self.models = models
        self.load_models = load_models
        self.lazy = release_idle and models is None and load_models is not None
        self.model_selection = model_selection
        self.idle_release = None
        self.dev = dev
        self.precise = bool(models.precise) if models is not None else precise
        self.external = urlsplit(public_url.rstrip("/"))
        if public_url and (self.external.scheme != "https" or
                not re.fullmatch(r"[a-z0-9.-]+(?::[0-9]+)?", self.external.netloc) or
                not re.fullmatch(r"(?:/[a-zA-Z0-9_-]+)*", self.external.path) or
                self.external.query or self.external.fragment):
            raise ValueError("Expected an HTTPS origin and optional path prefix")
        self.sessions = {}
        self.loading = 0
        self.model_lock = asyncio.Lock()

    def cancel_idle_release(self):
        if self.idle_release is not None:
            self.idle_release.cancel()
            self.idle_release = None

    def release_idle_models(self):
        self.idle_release = None
        if not self.lazy or self.sessions or self.loading or self.models is None:
            return
        models, self.models = self.models, None
        models.close()

    async def request(self, conn, request):
        host = header(request, "Host")
        path = request.path.split("?", 1)[0]
        external = self.external.netloc and host == self.external.netloc
        if external:
            origin = "https://" + host
            prefix = self.external.path
            if prefix and path == prefix:
                return Response(308, "Permanent Redirect", Headers({"Location": prefix + "/",
                                "Content-Length": "0", "Connection": "close"}), b"")
            if not path.startswith(prefix + "/"):
                return reply(404, {"error": "unknown path"})
            path = path[len(prefix):]
        elif host == f"{HOST}:{self.port}":
            origin = "http://" + host
            prefix = ""
        else:
            return reply(403, {"error": "invalid host"})
        if path == "/live" or (self.dev and path == "/__hot"):
            if (header(request, "Origin") != origin or
                    header(request, "Upgrade").lower() != "websocket"):
                return reply(403, {"error": "local microphone page only"})
            if path == "/__hot":
                return None
            if self.model_selection and request.path.partition("?")[2] not in ("", "model=lite", "model=qwen"):
                return reply(400, {"error": "unknown model"})
            return None
        if path in PUBLIC:
            name, mime = PUBLIC[path]
            loader = name == "tab-dictation.dev.user.js"
            file = ROOT / ("dist" if loader else "public") / name
            if name == "tab-dictation.user.js":
                file = build_client()
            if not file.is_file():
                return reply(404, {"error": "Run bun run build to create the optional developer loader"})
            body = file.read_bytes()
            if loader:
                body = body.replace(b"__TAB_DICTATION_BASE__", (origin + prefix).encode())
            if name.endswith(".user.js"):
                source = body.decode().replace("const HUB = '" + ORIGIN + "'",
                                               "const HUB = '" + origin + prefix + "'")
                body = source.replace("@connect      127.0.0.1",
                                      "@connect      " + (self.external.hostname if external else HOST)).encode()
            if self.dev and name == "index.html":
                body = body.replace(b"<html ", b'<html data-dev="true" ', 1)
            if external and name == "index.html":
                body = body.decode().replace("仅在本机识别", "私网设备识别").encode()
            if name == "index.html" and not (ROOT / "dist/tab-dictation.dev.user.js").is_file():
                body = body.replace(b'id="dev"', b'id="dev" hidden')
            response = reply(200, body, mime)
            if external or self.port != PORT:
                del response.headers["Content-Security-Policy"]
                response.headers["Content-Security-Policy"] = SHARED_HEADERS["Content-Security-Policy"].replace(
                    "ws://127.0.0.1:17860", ("wss://" if external else "ws://") + host)
            return response
        if path == "/health":
            return reply(200, {"ok": True, "service": "tab-dictation",
                               "model": "SenseVoice + Qwen3 ASR" if self.precise else "SenseVoice",
                               "active": bool(self.sessions or self.loading),
                               "activeSessions": len(self.sessions), "multiSession": True,
                               "vocabulary": self.precise,
                               "modelSelection": self.model_selection,
                               "loaded": self.models is not None, "dev": self.dev,
                               "loader": (ROOT / "dist/tab-dictation.dev.user.js").is_file()})
        if path not in ("/tick", "/release", "/stop"):
            return reply(404, {"error": "unknown path"})
        # Only the isolated script manager receives the in-memory session key.
        # No ordinary page gets a CORS grant or a credential in its URL.
        token = header(request, "X-TD-Session")
        session = self.sessions.get(token) if re.fullmatch("[0-9a-f]{48}", token) else None
        if session is None or not session.timeline:
            return reply(403, {"error": "session ended"})
        return session.query(path, request)

    async def hot_events(self, ws):
        # Only the trusted dev dashboard may subscribe. The Vite hook writes
        # file revisions atomically, never executable source or URLs.
        revisions = ROOT / ".run" / "vite-hot.json"
        seen = None
        versions = {}
        try:
            while True:
                stamp = revisions.stat().st_mtime_ns if revisions.is_file() else 0
                if stamp != seen:
                    try:
                        current = json.loads(revisions.read_text("utf-8")) if stamp else {}
                        files = [name for name, rev in current.items() if versions.get(name) != rev]
                        await ws.send(json.dumps({"revision": str(stamp), "files": files,
                                                  "initial": seen is None}))
                        versions, seen = current, stamp
                    except (ValueError, OSError, AttributeError):
                        pass  # The next valid save repairs an interrupted edit.
                try:
                    await asyncio.wait_for(ws.wait_closed(), timeout=.45)
                    return
                except TimeoutError:
                    pass
        except ConnectionClosed:
            pass

    def available(self, mode):
        return self.models is not None and (
            not self.model_selection or mode == "lite" or bool(self.models.precise))

    def selected(self, mode):
        if self.model_selection and (mode == "lite" or not self.models.precise):
            return SenseOnly(self.models)
        return self.models

    async def prepare(self, mode):
        # The lock covers the installer and model construction only. Existing
        # microphones and their per-target VADs continue to run independently.
        async with self.model_lock:
            if not self.available(mode):
                args = (mode, self.models) if self.model_selection else ()
                self.models = await asyncio.to_thread(self.load_models, *args)
                self.precise = bool(self.models.precise)
            return self.selected(mode)

    async def live(self, ws):
        if self.dev and ws.request.path.split("?", 1)[0].endswith("/__hot"):
            return await self.hot_events(ws)
        mode = "auto"
        if self.model_selection:
            query = ws.request.path.partition("?")[2]
            mode = {"model=lite": "lite", "model=qwen": "qwen"}.get(query, "auto")
        self.cancel_idle_release()
        self.loading += 1
        token = None
        try:
            if self.available(mode):
                models = self.selected(mode)
            else:
                message = json.dumps({"type": "loading", "model": mode if self.model_selection else "lite"})
                await ws.send(message)
                pending = asyncio.create_task(self.prepare(mode))
                while not pending.done():
                    await asyncio.wait({pending}, timeout=30)
                    if not pending.done():
                        try:
                            await ws.send(message)
                        except ConnectionClosed:
                            break
                try:
                    models = await pending
                except Exception:
                    logging.exception("Cannot prepare speech models")
                    await ws.send(json.dumps({"type": "model-error"}))
                    return
            session = Session(models)
            token = session.capability
            self.sessions[token] = session
            self.loading -= 1
            await session.run(ws)
        except ConnectionClosed:
            pass
        finally:
            if token is None:
                self.loading -= 1
            else:
                self.sessions.pop(token, None)
            if self.lazy and self.models is not None and not self.sessions and not self.loading:
                self.idle_release = asyncio.get_running_loop().call_later(
                    LAZY_IDLE_SECONDS, self.release_idle_models)


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--threads", type=int, default=3)
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--fast-only", action="store_true", help="Use SenseVoice only to reduce memory use")
    parser.add_argument("--public-url", default="", help="Trusted HTTPS reverse proxy including path")
    parser.add_argument("--dev", action="store_true", help="Enable the private Vite update channel")
    parser.add_argument("--lazy", action="store_true", help="Release models after 30 idle seconds")
    args = parser.parse_args()
    build_client()
    def load_models(mode="lite", existing=None):
        return load_native(mode, args.threads, existing)

    hub = Hub(None, args.public_url, args.port, load_models=load_models, dev=args.dev,
              precise=not args.fast_only, model_selection=not args.fast_only, release_idle=args.lazy)
    async with serve(hub.live, HOST, args.port, process_request=hub.request,
                     max_size=4096, compression=None, ping_interval=10, ping_timeout=15,
                     server_header=None):
        print(f"Tab Dictation ready at http://{HOST}:{args.port}/", flush=True)
        await asyncio.Future()


if __name__ == "__main__":
    logging.basicConfig(level=logging.WARNING)
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
