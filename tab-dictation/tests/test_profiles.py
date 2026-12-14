"""Exercise real loopback WebSockets and HTTP without model files or microphones."""
import asyncio
import json
import struct
import unittest
from unittest.mock import Mock

from websockets.asyncio.client import connect
from websockets.asyncio.server import serve

from server import HOST, Hub
from timeline import now_ms


class AudioProbe:
    precise = True

    def __init__(self):
        self.close = Mock()

    def detector(self):
        class Detector:
            def is_speech(self, samples):
                return bool(abs(samples).max() > .01)
        return Detector()

    async def decode(self, audio, precise=False, hotwords=()):
        await asyncio.sleep(0)
        name = "positive" if audio.sum() > 0 else "negative"
        return name + (" " + hotwords[0] if precise and hotwords else "")


class Profiles(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.model = AudioProbe()
        self.load = Mock(return_value=self.model)
        self.hub = Hub(None, load_models=self.load)
        server = await self.enterAsyncContext(serve(
            self.hub.live, HOST, 0, process_request=self.hub.request, compression=None))
        self.port = self.hub.port = server.sockets[0].getsockname()[1]
        self.host = f"{HOST}:{self.port}"

    async def get(self, path, token="", start=0, at=0):
        reader, writer = await asyncio.open_connection(HOST, self.port)
        try:
            request = (f"GET /{path} HTTP/1.1\r\nHost: {self.host}\r\n"
                       f"X-TD-Session: {token}\r\nX-TD-Target: {'a' * 32}\r\n"
                       f"X-TD-Start: {start}\r\nX-TD-At: {at}\r\nX-TD-Version: 0\r\n\r\n")
            writer.write(request.encode())
            await writer.drain()
            head, body = (await asyncio.wait_for(reader.read(), 3)).split(b"\r\n\r\n")
            return int(head.split()[1]), json.loads(body)
        finally:
            writer.close()
            await writer.wait_closed()

    async def profile(self):
        ws = await self.enterAsyncContext(connect(
            "ws://" + self.host + "/live", origin="http://" + self.host, proxy=None))
        while True:
            event = json.loads(await asyncio.wait_for(ws.recv(), 3))
            if event["type"] == "ready":
                return ws, event["key"]
            self.assertEqual(event["type"], "loading")

    async def speak(self, profile, name, sample, offset):
        ws, token = profile
        start = now_ms() + offset
        await ws.send(json.dumps({"type": "vocabulary", "manual": [name]}))
        # Same focus id in both profiles, unrelated device clocks and audio.
        for index in range(10):
            await ws.send(struct.pack("<d320h", start + 20 * index,
                                      *([sample if index < 6 else 0] * 320)))
        for _ in range(2):
            msg = json.loads(await asyncio.wait_for(ws.recv(), 3))
            self.assertEqual(msg["type"], "status")
        self.assertEqual((await self.get("tick", token, start, start))[0], 200)
        for _ in range(20):
            status, body = await self.get("release", token, start, start + 200)
            self.assertEqual(status, 200)
            if body["done"]:
                return body["text"]
            await asyncio.sleep(.01)
        self.fail("No final result")

    async def test_two_profiles_same_target_independent_audio_stop_and_reconnect(self):
        first, second = await asyncio.gather(self.profile(), self.profile())
        self.assertNotEqual(first[1], second[1])
        self.assertEqual(self.load.call_count, 1)
        status, health = await self.get("health")
        self.assertTrue(health["multiSession"])
        self.assertEqual(health["activeSessions"], 2)
        results = await asyncio.gather(self.speak(first, "Amber", 9000, 0),
                                       self.speak(second, "Violet", -9000, 30000))
        self.assertEqual(results, ["positive Amber", "negative Violet"])
        self.assertEqual((await self.get("stop", "0" * 48))[0], 403)
        self.assertEqual((await self.get("stop", first[1]))[0], 200)
        await asyncio.wait_for(first[0].wait_closed(), 3)
        self.assertEqual((await self.get("tick", first[1]))[0], 403)
        self.assertEqual((await self.get("health"))[1]["activeSessions"], 1)
        self.assertIsNone(self.hub.idle_release)
        self.model.close.assert_not_called()
        third = await self.profile()
        self.assertNotEqual(first[1], third[1])
        self.assertEqual(self.hub.sessions[third[1]].manual, ())
        self.assertEqual(self.hub.sessions[second[1]].manual, ("Violet",))
        self.assertEqual((await self.get("stop", second[1]))[0], 200)
        self.assertEqual(await self.speak(third, "Indigo", 6000, -30000), "positive Indigo")
        await third[0].close()
        await asyncio.sleep(.02)
        self.assertFalse(self.hub.sessions)
        self.assertIsNotNone(self.hub.idle_release)
        self.hub.cancel_idle_release()
        self.hub.release_idle_models()
        self.model.close.assert_called_once_with()
