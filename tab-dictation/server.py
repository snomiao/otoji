"""Single loopback origin for the microphone page, installer and local recognition."""
from __future__ import annotations

import argparse
import base64
import asyncio
import json
import logging
import math
import os
from http.cookies import SimpleCookie, CookieError
from pathlib import Path
import re
import secrets
import struct
import sys
import time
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
# Budget for the two native recognizers, tokenization and peak decode buffers.
# The Windows service can consume ~4.6 GiB. Leave room for the OS and clients.
MIB = 1024 ** 2
COLD_QWEN = (5120 * MIB, 7168 * MIB)
COLD_LITE = (768 * MIB, 2560 * MIB)
WARM_FLOOR = (1024 * MIB, 1800 * MIB)
RESOURCE_PERIOD = 2.0


def resident_bytes():
    """Current shared process RSS, never attributed to a single session."""
    try:
        if sys.platform == "win32":
            import ctypes as c
            class Counters(c.Structure):
                _fields_ = [("cb", c.c_uint32), ("faults", c.c_uint32),
                            ("peak", c.c_size_t), ("working", c.c_size_t),
                            ("other", c.c_size_t * 6)]
            info = Counters(cb=c.sizeof(Counters))
            if c.windll.psapi.GetProcessMemoryInfo(c.c_void_p(-1), c.byref(info), info.cb):
                return info.working
        elif sys.platform.startswith("linux"):
            return int(Path("/proc/self/statm").read_text().split()[1]) * os.sysconf("SC_PAGE_SIZE")
    except (OSError, ValueError, IndexError, AttributeError):
        pass
    return None


def resource_sample():
    """Return local available RAM, commit and cumulative (idle, total) CPU ticks."""
    if sys.platform == "win32":
        import ctypes as c

        class Memory(c.Structure):
            _fields_ = [("length", c.c_uint32), ("load", c.c_uint32)] + [
                (name, c.c_uint64) for name in
                ("physical", "available", "limit", "commit", "virtual", "address", "extended")]

        api = c.windll.kernel32
        memory = Memory(length=c.sizeof(Memory))
        ok = api.GlobalMemoryStatusEx(c.byref(memory))
        idle, kernel, user = c.c_uint64(), c.c_uint64(), c.c_uint64()
        cpu = None
        if api.GetSystemTimes(c.byref(idle), c.byref(kernel), c.byref(user)):
            # Windows includes idle time in kernel time.
            cpu = idle.value, kernel.value + user.value
        return (memory.available, memory.commit, cpu) if ok else (None, None, cpu)
    if sys.platform.startswith("linux"):
        fields = dict(line.split(":", 1) for line in Path("/proc/meminfo").read_text().splitlines())
        ram = int(fields["MemAvailable"].split()[0]) * 1024
        # Container limits may be substantially lower than host free RAM.
        try:
            group = Path("/sys/fs/cgroup")
            limit = int((group / "memory.max").read_text())
            ram = min(ram, max(0, limit - int((group / "memory.current").read_text())))
        except (OSError, ValueError):
            pass
        with open("/proc/stat", encoding="ascii") as stream:
            ticks = [int(v) for v in stream.readline().split()[1:9]]
        return ram, None, (ticks[3] + ticks[4], sum(ticks))
    return None, None, None


def below(sample, floor):
    return any(value is not None and value < minimum for value, minimum in zip(sample, floor))


def sample_safely():
    try:
        return resource_sample()
    except (OSError, ValueError, KeyError, IndexError, AttributeError):
        return None, None, None


class Resources:
    """One cached, coarse sample shared by all profiles on the event loop."""

    def __init__(self):
        self.next_poll = 0
        self.sample = (None, None, None)
        self.high_cpu = False

    def status(self, warm=False, *, fresh=False):
        now = time.monotonic()
        if now >= self.next_poll:
            previous = self.sample[2]
            self.sample = sample_safely()
            self.next_poll = now + RESOURCE_PERIOD
            current = self.sample[2]
            if previous and current and current[1] > previous[1]:
                idle = current[0] - previous[0]
                self.high_cpu = 0 <= idle <= .15 * (current[1] - previous[1])
        elif fresh:
            self.sample = (*sample_safely()[:2], self.sample[2])
        return {"lowMemory": below(self.sample, WARM_FLOOR if warm else COLD_QWEN),
                "highCpu": self.high_cpu}


ORIGIN = f"http://{HOST}:{PORT}"
BROWSER_RUNTIME = {
    "/worker.js": "text/javascript",
    "/speaker-worker.js": "text/javascript",
    "/ort-wasm-simd-threaded.mjs": "text/javascript",
    "/ort-wasm-simd-threaded.asyncify.mjs": "text/javascript",
    "/ort-wasm-simd-threaded.wasm": "application/wasm",
    "/qwen-runtime.bin": "application/octet-stream",
}
SHARED_WEIGHTS = {
    "tokens.txt", "model.int8.onnx",
    "decoder_weights.q4f16.data",
    "embed_scales.f32.bin",
    "embed_tokens.int8.bin",
    "mel_filters.json",
    "prompt_config.json",
    "tokenizer.json",
    "decoder.gqa-q4f16.onnx",
    "encoder.int4f16.onnx",
}
PUBLIC = {
    "/": ("index.html", "text/html"),
    "/latency.js": ("latency.js", "text/javascript"),
    "/locations.js": ("locations.js", "text/javascript"),
    "/identity.js": ("identity.js", "text/javascript"),
    "/offline-model.js": ("offline-model.js", "text/javascript"),
    "/engine.js": ("engine.js", "text/javascript"),
    "/speaker-api.js": ("speaker-api.js", "text/javascript"),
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
        "worker-src 'self'; connect-src 'self' ws://127.0.0.1:17860 wss://otoji.org/signal/ https:; "
        "frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    ),
}


def reply(status, body, content_type="application/json"):
    if not isinstance(body, bytes):
        body = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode()
    headers = Headers({**SHARED_HEADERS, "Content-Type": content_type if content_type in ("image/png", "application/wasm", "application/octet-stream") else content_type + "; charset=utf-8",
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


def load_native(mode, threads, existing=None, *, check_memory=False):
    """Only run from the selected local microphone's startup thread."""
    from recognizer import Models
    from setup_models import ensure, VAD, SENSE, QWEN

    def check():
        if not check_memory:
            return mode
        sample = sample_safely()
        if existing is None and below(sample, COLD_LITE):
            raise MemoryError("Insufficient headroom for SenseVoice")
        if mode != "lite" and below(sample, COLD_QWEN):
            if mode == "qwen":
                raise MemoryError("Insufficient headroom for Qwen3")
            return "lite"
        return mode

    check()
    ensure(VAD)
    ensure(SENSE)
    if check() != "lite":
        try:
            ensure(QWEN)
            # Downloads can take minutes. Recheck immediately before allocation.
            if check() == "lite":
                return existing or Models(ROOT / "models", threads, fast_only=True)
            if existing is not None:
                existing.enable_precise(ROOT / "models", threads)
                return existing
            models = Models(ROOT / "models", threads, fast_only=False)
            if not models.precise:
                models.close()
                raise RuntimeError("Qwen3 ASR is missing")
            return models
        except MemoryError:
            raise
        except Exception:
            if mode != "auto":
                raise
            logging.warning("Qwen3 ASR unavailable, using SenseVoice", exc_info=True)
    check()
    return existing or Models(ROOT / "models", threads, fast_only=True)


class SenseOnly:
    """Pin this session to the fast lane even if another profile adds Qwen."""
    precise = None
    prompt = None

    def __init__(self, models):
        self.detector = models.detector
        if hasattr(models, 'detector_for_endpoint'):
            self.detector_for_endpoint = models.detector_for_endpoint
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

    def __init__(self, models, resources=None, model_lock=None):
        self.models = models
        self.resources = resources
        self.model_lock = model_lock
        self.suggestions = set()
        self.polish_epoch = 0
        self.manual = ()
        self.context = False
        self.polish = False
        self.speaker_required = False
        self.endpoint_ms = 200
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

    async def local_suggestion(self, ws, request, epoch):
        """Serialize optional inference with model loads, never with the PCM loop."""
        result = {"error": "unavailable"}
        def active():
            return self.socket is ws and self.polish and epoch == self.polish_epoch
        try:
            from offline_polish import suggest
            async with self.model_lock:
                if not active():
                    return
                result = await asyncio.to_thread(suggest, request.get("body"), sample_safely)
        except Exception:
            pass  # Keep model diagnostics, prompts and text out of service logs.
        if active():
            try:
                await ws.send(json.dumps({"type":"local-polish", "id":request["id"], **result}))
            except ConnectionClosed:
                pass

    async def run(self, ws):
        self.socket = ws
        last_status = 0
        try:
            from recognizer import Recognizer
            enrollment = bytearray()
            gate = None
            verify_lock = asyncio.Lock()

            async def verify(pcm):
                async def score():
                    async with verify_lock:
                        return gate is not None and await asyncio.to_thread(gate.verify, pcm)
                try:
                    accepted = await asyncio.wait_for(score(), timeout=8) is True
                except Exception:
                    accepted = False
                if self.socket is not ws:
                    return False
                await ws.send(json.dumps({"type": "speaker", "ok": accepted}))
                return accepted


            def create_engine():
                engine = Recognizer(self.models)
                # Log-only intervals have no /tick to install session hints.
                if self.models.precise and self.manual:
                    self.set_hints(engine)
                if self.speaker_required:
                    engine.verify_speaker = verify
                engine.endpoint = lambda: self.endpoint_ms
                engine.clock_ms = lambda: now_ms() + self.clock
                return engine

            self.timeline = Timeline(create_engine, log_gaps=True)
            ready = {"type": "ready", "key": self.capability,
                     "vocabulary": bool(self.models.precise), "timing": True}
            if self.speaker_required:
                ready["speaker"] = True
            reported = None
            if self.resources:
                reported = ready["resources"] = self.resources()
            await ws.send(json.dumps(ready))
            async for packet in ws:
                if getattr(self, "permitted", None) and not self.permitted():
                    await ws.close(1008, "access expired")
                    break
                if packet == "stop":
                    break
                if ws is not self.socket:
                    return
                if isinstance(packet, str):
                    try:
                        prefs = json.loads(packet)
                        if isinstance(prefs, dict) and prefs.get("type") == "endpoint":
                            ms = prefs.get("ms")
                            if type(ms) is int and 100 <= ms <= 1500:
                                self.endpoint_ms = ms
                            continue
                        if isinstance(prefs, dict) and prefs.get("type") == "clock":
                            self.sync_clock(prefs.get("at"), now_ms())
                            continue
                        if isinstance(prefs, dict) and prefs.get("type") == "polish":
                            self.polish_epoch += 1
                            self.polish = prefs.get("enabled") is True
                            if not self.polish:
                                for target in self.timeline.targets.values():
                                    if target.entry:
                                        target.entry.context = ()
                            continue
                        if isinstance(prefs, dict) and prefs.get("type") == "local-polish":
                            ticket = prefs.get("id")
                            if type(ticket) is not int or not 0 < ticket < 2**31:
                                continue
                            if not self.polish or self.model_lock is None or len(self.suggestions) >= 4:
                                await ws.send(json.dumps({"type":"local-polish", "id":ticket, "error":"busy"}))
                                continue
                            task = asyncio.create_task(self.local_suggestion(ws, prefs, self.polish_epoch))
                            self.suggestions.add(task)
                            task.add_done_callback(self.suggestions.discard)
                            continue
                        if isinstance(prefs, dict) and prefs.get("type") == "vocabulary":
                            self.manual = vocabulary(prefs.get("manual"))
                            self.context = prefs.get("context") is True
                            private = {word.casefold() for word in self.manual}
                            if self.models.precise and self.timeline.gap:
                                self.set_hints(self.timeline.gap.engine)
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
                if self.speaker_required and gate is None:
                    # Enrollment frames are consumed only by this session and
                    # can never become ASR input, a wake command or a draft.
                    enrollment.extend(packet[8:])
                    if len(enrollment) == 6 * 16000 * 2:
                        try:
                            from speaker_gate import SpeakerGate
                            gate = await asyncio.wait_for(
                                asyncio.to_thread(SpeakerGate.enroll, bytes(enrollment)), timeout=110)
                            if gate is None:
                                raise ValueError("missing speaker")
                        except Exception:
                            await ws.send(json.dumps({"type": "speaker-error"}))
                            return
                        finally:
                            enrollment.clear()
                        await ws.send(json.dumps({"type": "speaker-ready"}))
                    continue
                now = now_ms()
                stamp = struct.unpack_from("<d", packet)[0]
                if not self.sync_clock(stamp + 20, now):
                    continue
                now += self.clock
                self.timeline.frame(stamp, packet[8:], now)
                if now - last_status >= 160:
                    last_status = now
                    active_timeline = self.timeline
                    if self.resources:
                        resource_state = self.resources()
                        if resource_state != reported:
                            reported = resource_state
                            await ws.send(json.dumps({"type": "resources", **reported}))
                            if ws is not self.socket:
                                return
                    for msg in active_timeline.log_events(self.polish):
                        if ws is not self.socket:
                            return
                        await ws.send(json.dumps(msg, ensure_ascii=False))
                    current = [(key, t) for key, t in active_timeline.targets.items() if
                               not t.mode and not t.released and not t.engine.closed and now - t.confirmed < 600]
                    # Include unclaimed notes and pending refinements, even
                    # after the originating editor has lost focus.
                    pending = any(t.engine.live or getattr(t.engine, "jobs", ())
                                  for rows in (active_timeline.targets, active_timeline.gaps)
                                  for t in rows.values())
                    await ws.send(json.dumps({"type": "status", "target": bool(current),
                                              "through": stamp, "pending": pending,
                                              "route": max(current, key=lambda pair: pair[1].start)[0] if current else "",
                                              "speech": any(t.engine.live for _, t in current)}))
        except ConnectionClosed:
            pass
        finally:
            if ws is self.socket:
                self.stop()


class Hub:
    def __init__(self, models, public_url="", port=PORT, *, load_models=None, dev=False, precise=True,
                 model_selection=False, release_idle=True, access=None):
        self.access = access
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
        self.resources = Resources()

    def pressure(self, *, fresh=False):
        return self.resources.status(bool(self.models and self.models.precise), fresh=fresh)

    def effective_mode(self, mode):
        if self.model_selection and mode == "auto" and self.pressure(fresh=True)["lowMemory"]:
            return "lite"
        return mode

    def cancel_idle_release(self):
        if self.idle_release is not None:
            self.idle_release.cancel()
            self.idle_release = None

    def check_idle(self, deadline):
        self.idle_release = None
        if not self.lazy or self.sessions or self.loading or self.models is None:
            return
        loop = asyncio.get_running_loop()
        remaining = deadline - loop.time()
        # A canceled coroutine cannot cancel an already running native decode.
        # Keep its weights reusable until the worker actually exits.
        busy = getattr(self.models, "decoding", False) is True or self.model_lock.locked()
        if busy or (remaining > 0 and not self.pressure(fresh=True)["lowMemory"]):
            self.idle_release = loop.call_later(
                RESOURCE_PERIOD if busy else min(remaining, RESOURCE_PERIOD), self.check_idle, deadline)
        else:
            self.release_idle_models()

    def release_idle_models(self):
        self.idle_release = None
        if not self.lazy or self.sessions or self.loading or self.models is None:
            return
        models, self.models = self.models, None
        models.close()

    def access_context(self, conn, request):
        external = bool(self.external.netloc and header(request, "Host") == self.external.netloc)
        name = "__Secure-otoji_access" if external else "otoji_access_" + str(self.port)
        jar = SimpleCookie()
        try:
            jar.load(header(request, "Cookie"))
        except CookieError:
            jar.clear()
        return name, jar[name].value if name in jar else "", getattr(conn, "remote_address", None)

    async def admin(self, ws):
        _, cookie, peer = self.access_context(ws, ws.request)
        async for raw in ws:
            try:
                msg = json.loads(raw) if isinstance(raw, str) else None
            except (ValueError, RecursionError):
                msg = None
            if not isinstance(msg, dict):
                await ws.close(1008)
                return
            if not msg.get("token"):
                msg["token"] = cookie
            result = await asyncio.to_thread(self.access.handle, msg, peer)
            await ws.send(json.dumps(result, ensure_ascii=False))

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
        if self.access:
            name, token, peer = self.access_context(conn, request)
            if path == "/admin":
                if header(request, "Origin") == origin and header(request, "Upgrade").lower() == "websocket":
                    return None
                return reply(403, {"error": "same origin required"})
            if path == "/access-session":
                value = header(request, "X-OTOJI-Session")
                if (header(request, "Sec-Fetch-Site") != "same-origin" or
                        (value != "logout" and not self.access.valid(value))):
                    return reply(403, {"error": "invalid session"})
                response = reply(200, {"ok": True})
                attrs = "; Secure" if external else ""
                if value == "logout":
                    value = ""
                    attrs += "; Max-Age=0"
                response.headers["Set-Cookie"] = f"{name}={value}; Path={prefix}/; HttpOnly; SameSite=Strict{attrs}"
                return response
            if path == "/gate.js":
                return reply(200, (ROOT / "public/gate.js").read_bytes(), "text/javascript")
            def allowed(resource):
                return self.access.authorize(token, resource, peer)
            if not allowed("page"):
                if path == "/":
                    response = reply(200, (ROOT / "public/gate.html").read_bytes(), "text/html")
                    del response.headers["Content-Security-Policy"]
                    response.headers["Content-Security-Policy"] = (
                        "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; "
                        "frame-ancestors 'none'; base-uri 'none'; form-action 'none'; "
                        "connect-src 'self' " + ("wss://" if external else "ws://") + host)
                    return response
                return reply(403, {"error": "page restricted"})
            if path in ("/live", "/local-models") and not allowed("compute"):
                return reply(403, {"error": "compute restricted"})
            if path.startswith("/weights/"):
                if not allowed("download"):
                    return reply(403, {"error": "download restricted"})
                match = re.fullmatch(r"/weights/([a-z0-9_.-]+)/([0-9]{1,4})", path)
                if not match or match[1] not in SHARED_WEIGHTS:
                    return reply(404, {"error": "unknown model file"})
                # Never serve arbitrary paths, server checkpoints or private word lists.
                file = ROOT / "models" / "share" / match[1]
                def chunk():
                    with file.open("rb") as stream:
                        stream.seek(int(match[2]) * 1048576)
                        return stream.read(1048576)
                try:
                    data = await asyncio.to_thread(chunk)
                except OSError:
                    data = None
                if not data:
                    return reply(404, {"error": "model unavailable"})
                return reply(200, data, "application/octet-stream")
        if path == "/live" or (self.dev and path == "/__hot"):
            if (header(request, "Origin") != origin or
                    header(request, "Upgrade").lower() != "websocket"):
                return reply(403, {"error": "local microphone page only"})
            if path == "/__hot":
                return None
            query = request.path.partition("?")[2]
            if self.model_selection and query not in ("", "model=lite", "model=qwen", "speaker=1",
                                                       "model=lite&speaker=1", "model=qwen&speaker=1"):
                return reply(400, {"error": "unknown model"})
            return None
        if path in BROWSER_RUNTIME:
            asset = ROOT / ".run" / "offline" / path[1:]
            if not asset.is_file():
                return reply(404, {"error": "browser runtime not installed"})
            response = reply(200, await asyncio.to_thread(asset.read_bytes), BROWSER_RUNTIME[path])
            del response.headers["Content-Security-Policy"]
            response.headers["Content-Security-Policy"] = (
                "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' blob:; "
                "worker-src 'self' blob:; connect-src 'self' blob:; frame-ancestors 'none'")
            return response
        if path in PUBLIC:
            name, mime = PUBLIC[path]
            loader = name == "tab-dictation.dev.user.js"
            file = ROOT / ("dist" if loader else "public") / name
            if name == "engine.js":
                file = ROOT / "browser" / name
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
            if name == "index.html":
                version = re.search(rb"^// @version\s+([\d.]+)", (ROOT / "client.user.js").read_bytes(), re.M)[1]
                updated = max(p.stat().st_mtime_ns for p in (
                    *ROOT.glob("*.py"), *ROOT.glob("*.js"), *file.parent.glob("*.js"),
                    *file.parent.glob("*.css"), file)) // 1_000_000
                body = body.replace(b"<html ", b'<html data-version="' + version +
                                    b'" data-updated-at="' + str(updated).encode() + b'" ', 1)
            if self.dev and name == "index.html":
                body = body.replace(b"<html ", b'<html data-dev="true" ', 1)
            if self.access and name == "index.html" and self.external.netloc:
                mode = b"private" if not self.access._proxied else b"proxy"
                body = body.replace(b"<html ", b'<html data-ingress="' + mode + b'" ', 1)
            if self.access and name == "index.html":
                body = body.replace(b"<html ", b'<html data-managed="true" ', 1)
            if external and name == "index.html":
                body = body.replace(b"<html ", b'<html data-remote="true" ', 1)
            if name == "index.html" and not (ROOT / "dist/tab-dictation.dev.user.js").is_file():
                body = body.replace(b'id="dev"', b'id="dev" hidden')
            response = reply(200, body, mime)
            if external or self.port != PORT:
                del response.headers["Content-Security-Policy"]
                response.headers["Content-Security-Policy"] = SHARED_HEADERS["Content-Security-Policy"].replace(
                    "ws://127.0.0.1:17860", ("wss://" if external else "ws://") + host)
            return response
        if path == "/local-models":
            if header(request, "X-TD-Dashboard") != "1":
                return reply(403, {"error":"dashboard only"})
            from offline_polish import available_models
            return reply(200, {"models": await asyncio.to_thread(available_models)})
        if path == "/health":
            return reply(200, {"ok": True, "resources": self.pressure(), "service": "tab-dictation",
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
            mode = self.effective_mode(mode)
            if not self.available(mode):
                args = (mode, self.models) if self.model_selection else ()
                loading = asyncio.create_task(asyncio.to_thread(self.load_models, *args))
                try:
                    self.models = await asyncio.shield(loading)
                except asyncio.CancelledError:
                    # A canceled connection must not release the loader lock
                    # before the native constructor exits.
                    self.models = await loading
                    self.precise = bool(self.models.precise)
                    raise
                self.precise = bool(self.models.precise)
            return self.selected(mode)

    async def live(self, ws):
        if self.access and ws.request.path.split("?", 1)[0].endswith("/admin"):
            return await self.admin(ws)
        if self.dev and ws.request.path.split("?", 1)[0].endswith("/__hot"):
            return await self.hot_events(ws)
        mode = "auto"
        query = ws.request.path.partition("?")[2] if self.model_selection or getattr(ws, "request", None) else ""
        speaker = "speaker=1" in query.split("&")
        if self.model_selection:
            query = query.removesuffix("&speaker=1")
            mode = {"model=lite": "lite", "model=qwen": "qwen"}.get(query, "auto")
        mode = self.effective_mode(mode)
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
                except MemoryError:
                    await ws.send(json.dumps({"type": "model-error", "lowMemory": True}))
                    return
                except Exception:
                    logging.exception("Cannot prepare speech models")
                    await ws.send(json.dumps({"type": "model-error"}))
                    return
            # Snapshot RSS at session start so minor fluctuations do not flood the status stream.
            rss = resident_bytes()
            def resources():
                result = {**self.pressure(), "model": "qwen" if models.precise else "lite"}
                if rss:
                    result["memoryBytes"] = rss
                return result

            session = Session(models, resources, self.model_lock)
            session.speaker_required = speaker
            token = session.capability
            self.sessions[token] = session
            self.loading -= 1
            if self.access:
                _, credential, peer = self.access_context(ws, ws.request)
                session.permitted = lambda: all(self.access.authorize(credential, r, peer)
                                                for r in ("page", "compute"))
            await session.run(ws)
        except ConnectionClosed:
            pass
        finally:
            if token is None:
                self.loading -= 1
            else:
                self.sessions.pop(token, None)
            if self.lazy and self.models is not None and not self.sessions and not self.loading:
                loop = asyncio.get_running_loop()
                self.idle_release = loop.call_later(
                    min(LAZY_IDLE_SECONDS, RESOURCE_PERIOD), self.check_idle, loop.time() + LAZY_IDLE_SECONDS)


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--threads", type=int, default=3)
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--fast-only", action="store_true", help="Use SenseVoice only to reduce memory use")
    parser.add_argument("--public-url", default="", help="Trusted HTTPS reverse proxy including path")
    parser.add_argument("--dev", action="store_true", help="Enable the private Vite update channel")
    parser.add_argument("--lazy", action="store_true", help="Release models after 30 idle seconds")
    parser.add_argument("--private-proxy", action="store_true",
                        help="Trust loopback ingress as LAN only behind an exclusively private reverse proxy")
    args = parser.parse_args()
    if args.private_proxy and not args.public_url:
        parser.error("--private-proxy requires a private --public-url")
    build_client()
    def load_models(mode="lite", existing=None):
        return load_native(mode, args.threads, existing, check_memory=True)

    access = None
    database = ROOT / ".run" / "access.sqlite3"
    if database.exists() or args.private_proxy or "OTOJI_ADMIN_USERNAME" in os.environ or "OTOJI_ADMIN_PASSWORD" in os.environ:
        from access import Access
        database.parent.mkdir(exist_ok=True)
        access = Access(database, public_url=args.public_url, private_proxy=args.private_proxy)
    hub = Hub(None, args.public_url, args.port, load_models=load_models, dev=args.dev, access=access,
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
