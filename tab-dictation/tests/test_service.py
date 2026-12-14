import asyncio
import base64
import hashlib
import io
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

import numpy as np
from websockets.datastructures import Headers
from websockets.http11 import Request

from recognizer import Models, Recognizer, clean, join_text
from server import Hub, Session, ORIGIN, PORT, vocabulary
from setup_models import install
from timeline import Timeline, now_ms


class ServiceTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.models = SimpleNamespace(precise=True)
        self.hub = Hub(self.models, "https://voice.example.test/asr")
        self.host = f"127.0.0.1:{PORT}"
        self.session = Session(self.models)
        self.key = self.session.capability

    async def get(self, path, host=None, **headers):
        request = Request(path, Headers([("Host", host or self.host), *headers.items()]))
        return await self.hub.request(None, request)

    async def test_origin_and_host(self):
        self.assertEqual((await self.get("/", "example.test")).status_code, 403)
        self.assertEqual((await self.get("/live")).status_code, 403)
        self.assertEqual((await self.get("/live", Origin="https://other.example",
                                         Upgrade="websocket")).status_code, 403)
        self.assertIsNone(await self.get("/live", Origin=ORIGIN, Upgrade="websocket"))
        self.assertEqual((await self.get("/live", "voice.example.test",
                                         Origin=ORIGIN, Upgrade="websocket")).status_code, 404)
        self.assertIsNone(await self.get("/asr/live", "voice.example.test",
                                         Origin="https://voice.example.test", Upgrade="websocket"))
        self.hub.sessions[self.key] = self.session
        self.assertIsNone(await self.get("/live", Origin=ORIGIN, Upgrade="websocket"))

    async def test_static_allowlist_and_proxy(self):
        for path in ["/.env", "/models/file", "/../server.py", "/app.js/..", "/dir", "/%2e%2e/x"]:
            self.assertEqual((await self.get(path)).status_code, 404)
        for public_url in ["http://example.test", "https://example.test/a?q=x",
                           "https://example.test/b'", "https://name@example.test/a"]:
            with self.assertRaises(ValueError):
                Hub(self.models, public_url)
        redirect = await self.get("/asr", "voice.example.test")
        self.assertEqual(redirect.headers["Location"], "/asr/")
        home = await self.get("/asr/", "voice.example.test")
        self.assertIn("wss://voice.example.test", home.headers["Content-Security-Policy"])
        policy = home.headers["Content-Security-Policy"]
        self.assertRegex(policy, r"connect-src [^;]+ https:;")
        self.assertIn("script-src 'self';", policy)
        for path in ["engine.js", "speaker-api.js"]:
            asset = await self.get("/asr/" + path, "voice.example.test")
            self.assertEqual(asset.status_code, 200)
            self.assertTrue(asset.headers["Content-Type"].startswith("text/javascript"))
        self.assertIn('data-remote="true"', home.body.decode())
        self.assertNotIn("Access-Control-Allow-Origin", home.headers)
        self.assertEqual(home.headers["Cache-Control"], "no-store")
        user = await self.get("/asr/tab-dictation.user.js", "voice.example.test")
        self.assertIn(b"const HUB = 'https://voice.example.test/asr'", user.body)
        self.assertIn(b"@connect      voice.example.test", user.body)
        self.assertNotIn(b"__COMMON_WORDS_BLOOM__", user.body)

    async def test_installable_under_private_prefix(self):
        host = "voice.example.test"
        home = await self.get("/asr/", host)
        self.assertIn("manifest-src 'self'", home.headers["Content-Security-Policy"])
        self.assertIn(b'rel="manifest" href="./manifest.webmanifest"', home.body)
        response = await self.get("/asr/manifest.webmanifest", host)
        self.assertTrue(response.headers["Content-Type"].startswith("application/manifest+json"))
        manifest = json.loads(response.body)
        self.assertEqual(manifest["scope"], "./")
        self.assertEqual(manifest["start_url"], "./")
        for icon in manifest["icons"]:
            png = await self.get("/asr/" + icon["src"].removeprefix("./"), host)
            self.assertEqual(png.headers["Content-Type"], "image/png")
            self.assertTrue(png.body.startswith(b"\x89PNG"))
        self.assertEqual((await self.get("/asr/install.js", host)).status_code, 200)

    async def test_session_and_target_isolation(self):
        self.hub.sessions[self.key] = self.session
        self.session.timeline = Timeline(lambda: Recognizer(self.models))
        start = str(now_ms())
        auth = {"X-TD-Session": self.key}
        target = {"X-TD-Target": "a" * 32, "X-TD-Start": start,
                  "X-TD-At": start, "X-TD-Version": "0"}
        for path in ["/tick", "/release", "/stop"]:
            self.assertEqual((await self.get(path, **target)).status_code, 403)
            self.assertEqual((await self.get(path, **{"X-TD-Session": "f" * 48})).status_code, 403)
        self.assertEqual((await self.get("/tick", **auth)).status_code, 400)
        self.session.manual = ("Otoji",)
        target["X-TD-Words"] = base64.b64encode(json.dumps(["Otoji", "小茉藍"]).encode()).decode()
        denied = json.loads((await self.get("/tick", **auth, **target)).body)
        self.assertNotIn("hotwords", denied)
        self.assertEqual(denied["hotwordCount"], 1)
        self.session.context = True
        accepted = json.loads((await self.get("/tick", **auth, **target)).body)
        self.assertNotIn("hotwords", accepted)
        self.assertEqual(accepted["hotwordCount"], 2)
        self.assertEqual(accepted["manual"], 1)
        engine = self.session.timeline.targets[target["X-TD-Target"]].engine
        engine.results = ["A"]
        engine.version = 1
        self.assertEqual(json.loads((await self.get("/tick", **auth, **target)).body)["text"], "A")
        other = {**target, "X-TD-Target": "b" * 32, "X-TD-Words": "bad!"}
        fresh = json.loads((await self.get("/tick", **auth, **other)).body)
        self.assertIsNone(fresh["text"])
        self.assertNotIn("hotwords", fresh)
        self.assertEqual(fresh["hotwordCount"], 1)
        self.assertEqual((await self.get("/stop", **auth)).status_code, 200)
        self.assertEqual(engine.results, [])
        self.assertIsNone(self.session.timeline)
        self.assertEqual((await self.get("/tick", **auth, **target)).status_code, 403)

    async def test_expanded_word_list_reports_only_accepted_hints_and_manual_count(self):
        self.hub.sessions[self.key] = self.session
        self.session.timeline = Timeline(lambda: Recognizer(self.models))
        self.session.context = True
        self.session.manual = ("Manual",)
        now = str(now_ms())
        source = ["新" + chr(0x4e00 + i) for i in range(128)]
        headers = {"X-TD-Session": self.key, "X-TD-Target": "a" * 32,
                   "X-TD-Start": now, "X-TD-At": now, "X-TD-Version": "0",
                   "X-TD-Words": base64.b64encode(json.dumps(source, ensure_ascii=False).encode()).decode()}
        reply = json.loads((await self.get("/tick", **headers)).body)
        self.assertEqual(reply["manual"], 1)
        self.assertNotIn("hotwords", reply)
        accepted = list(self.session.timeline.targets[headers["X-TD-Target"]].engine.hotwords)
        self.assertEqual(reply["hotwordCount"], len(accepted))
        self.assertGreater(len(accepted), 48)
        self.assertEqual(accepted, ["Manual", *source[:len(accepted)-1]])
        self.assertEqual(reply["hintCost"], len(" ".join(accepted).encode()))
        self.assertLessEqual(reply["hintCost"], reply["hintLimit"])
        self.assertEqual(reply["hintLimit"], 544)
        self.session.context = False
        cleared = json.loads((await self.get("/tick", **headers)).body)
        self.assertNotIn("hotwords", cleared)
        self.assertEqual(cleared["hotwordCount"], 1)
        self.assertEqual(cleared["hintCost"], len("Manual"))
        self.session.stop()

    async def test_fast_only_mode_does_not_advertise_a_qwen_budget(self):
        self.models.precise = False
        self.hub.sessions[self.key] = self.session
        self.session.timeline = Timeline(lambda: Recognizer(self.models))
        now = str(now_ms())
        request = {"X-TD-Session": self.key, "X-TD-Target": "b" * 32,
                   "X-TD-Start": now, "X-TD-At": now, "X-TD-Version": "0"}
        result = json.loads((await self.get("/tick", **request)).body)
        self.assertEqual(result["hintLimit"], 0)
        self.assertEqual(result["hotwordCount"], 0)
        self.assertNotIn("hotwords", result)
        self.session.stop()

    async def test_hot_events_never_publish_private_terms(self):
        frames = []

        async def send(raw):
            frames.append(json.loads(raw))

        await self.hub.hot_events(SimpleNamespace(send=send, wait_closed=lambda: asyncio.sleep(0)))
        self.assertEqual(set(frames[0]), {"revision", "initial", "files"})

    def test_first_packet_delay_cannot_poison_the_clock(self):
        self.assertTrue(self.session.sync_clock(1000, 1900))
        self.assertEqual(self.session.clock, -900)
        self.assertTrue(self.session.sync_clock(2100, 2110))
        self.assertEqual(self.session.clock, -10)
        self.assertTrue(self.session.sync_clock(2150, 2700))
        self.assertEqual(self.session.clock, -10)
        for invalid in (None, "", float("nan"), float("inf"), 100000000000):
            self.assertFalse(self.session.sync_clock(invalid, 3000))

    def test_vocabulary_is_bounded_and_unique(self):
        self.assertEqual(vocabulary(["Otoji", "otoji", "台灣", "", 4, "<b>", "123",
                                     "two words", "bad\nname", "a" * 25]), ("Otoji", "台灣", "two words"))
        self.assertEqual(len(vocabulary([f"T{i}" for i in range(160)])), 128)
        self.assertLessEqual(len(",".join(vocabulary([f"LongName{i}" for i in range(140)]))), 1024)


class DecoderTest(unittest.IsolatedAsyncioTestCase):
    async def test_on_time_refinement_wins_over_slow_first_pass(self):
        calls = []

        async def decode(audio, precise=False, hotwords=()):
            calls.append((precise, hotwords))
            if precise:
                return "corrected"
            await asyncio.sleep(.01)
            return "draft"

        r = Recognizer(SimpleNamespace(decode=decode, precise=True))
        r.hotwords = ("Otoji",)
        r.live = [np.ones(512)]
        r.results = [""]
        r._end_segment()
        r.end()
        while r.jobs:
            await asyncio.gather(*r.jobs)
        self.assertEqual(r.text, "corrected")
        self.assertTrue(r.done)
        self.assertCountEqual(calls, [(False, ()), (True, ("Otoji",))])

    async def test_prompt_recitation_is_suppressed(self):
        async def decode(audio, precise=False, hotwords=()):
            return " ".join(hotwords) if precise else "Original"
        r = Recognizer(SimpleNamespace(decode=decode, precise=True))
        r.results = [""]
        await r._final(0, None, ("one", "two", "three", "four", "five"))
        self.assertEqual(r.text, "Original")
        r.discard()
        r._publish(0, "stale")
        self.assertFalse(r.text)

    def test_stream_hotword_option_and_text_cleanup(self):
        calls = []
        stream = SimpleNamespace(set_option=lambda key, val: calls.append((key, val)),
                                 accept_waveform=lambda *args: None,
                                 result=SimpleNamespace(text="<|en|> Otoji \n Works "))
        model = SimpleNamespace(create_stream=lambda: stream, decode_stream=lambda s: None)
        self.assertEqual(Models._run(model, None, ("Otoji", "卡卡")), "Otoji Works")
        self.assertEqual(calls, [("hotwords", "Otoji,卡卡")])
        self.assertEqual(join_text(["One.", "", "Two", "你好", "世界"]), "One. Two你好世界")
        self.assertEqual(clean("<|zh|> 你 好"), "你好")


class InstallerTest(unittest.TestCase):
    def test_install_is_atomic_and_rejects_wrong_size_or_hash(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "vad"
            data = b"test"
            digest = hashlib.sha256(data).hexdigest()
            install(io.BytesIO(data), output, len(data), digest)
            for content in (b"broken", b"x", b"abcd"):
                with self.assertRaises(ValueError):
                    install(io.BytesIO(content), output, len(data), digest)
            self.assertEqual(output.read_bytes(), data)
            self.assertEqual(list(output.parent.iterdir()), [output])
