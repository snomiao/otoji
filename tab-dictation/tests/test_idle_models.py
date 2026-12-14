"""A lazy microphone reconnects while warm and unloads only when idle."""
import asyncio
import json
import unittest
from unittest.mock import Mock, patch
from types import SimpleNamespace

from recognizer import Models
from server import Hub, load_native
from setup_models import VAD, SENSE, QWEN


class Socket:
    def __init__(self, path="/live"):
        self.request = SimpleNamespace(path=path)
        self.events = []
        self.ready = asyncio.Event()
        self.done = asyncio.Event()

    async def send(self, raw):
        event = json.loads(raw)["type"]
        self.events.append(event)
        if event == "ready":
            self.ready.set()

    async def close(self, *_):
        self.done.set()

    async def __aiter__(self):
        await self.done.wait()
        yield "stop"


class IdleModelTests(unittest.IsolatedAsyncioTestCase):
    async def connect(self, hub, path="/live"):
        socket = Socket(path)
        task = asyncio.create_task(hub.live(socket))
        await asyncio.wait_for(socket.ready.wait(), 3)
        return socket, task

    @staticmethod
    async def end(socket, task):
        await socket.close()
        await asyncio.wait_for(task, 3)

    async def test_reconnect_cancels_idle_release_then_a_real_timeout_unloads(self):
        models = [SimpleNamespace(precise=True, close=Mock()) for _ in range(2)]
        load = Mock(side_effect=models)
        hub = Hub(None, load_models=load)
        first, task = await self.connect(hub)
        self.assertEqual(first.events, ["loading", "ready"])
        await self.end(first, task)
        timer = hub.idle_release
        self.assertIsNotNone(timer)
        self.assertFalse(hub.capability)
        self.assertIsNone(hub.timeline)
        self.assertIsNone(hub.socket)
        self.assertIs(hub.models, models[0])
        second, task = await self.connect(hub)
        self.assertTrue(timer.cancelled())
        self.assertEqual(second.events, ["ready"])
        self.assertEqual(load.call_count, 1)
        hub.release_idle_models()
        self.assertIs(hub.models, models[0])
        models[0].close.assert_not_called()
        with patch("server.LAZY_IDLE_SECONDS", 0):
            await self.end(second, task)
            await asyncio.sleep(0)
            await asyncio.sleep(0)
        self.assertIsNone(hub.idle_release)
        self.assertIsNone(hub.models)
        models[0].close.assert_called_once_with()
        hub.release_idle_models()
        models[0].close.assert_called_once_with()
        third, task = await self.connect(hub)
        self.assertEqual(third.events, ["loading", "ready"])
        self.assertIs(hub.models, models[1])
        await self.end(third, task)
        hub.cancel_idle_release()
        hub.release_idle_models()

    async def test_model_switch_only_when_idle(self):
        lite = SimpleNamespace(precise=None, close=Mock())
        qwen = SimpleNamespace(precise=True, close=Mock())
        load = Mock(side_effect=[lite, qwen])
        hub = Hub(None, load_models=load, model_selection=True)
        first = await self.connect(hub, "/live?model=lite")
        load.assert_called_once_with("lite")
        await hub.live(Socket("/live?model=qwen"))
        self.assertIs(hub.models, lite)
        lite.close.assert_not_called()
        await self.end(*first)
        await self.end(*await self.connect(hub, "/live?model=lite"))
        self.assertEqual(load.call_count, 1)
        await self.end(*await self.connect(hub, "/live?model=qwen"))
        lite.close.assert_called_once_with()
        load.assert_called_with("qwen")
        self.assertIs(hub.models, qwen)
        hub.cancel_idle_release()
        hub.release_idle_models()

    def test_native_downloads_only_required_assets_and_respects_explicit_choice(self):
        with patch("setup_models.ensure") as ensure, patch("recognizer.Models") as make:
            load_native("lite", 2)
            self.assertEqual([a.args[0] for a in ensure.call_args_list], [VAD, SENSE])
            self.assertTrue(make.call_args.kwargs["fast_only"])
            ensure.reset_mock()
            load_native("qwen", 2)
            self.assertEqual([a.args[0] for a in ensure.call_args_list], [VAD, SENSE, QWEN])
            self.assertFalse(make.call_args.kwargs["fast_only"])
            ensure.side_effect = [None, None, OSError("offline")] * 2
            with self.assertRaises(OSError):
                load_native("qwen", 2)
            with self.assertLogs(level="WARNING"):
                load_native("auto", 2)
            self.assertTrue(make.call_args.kwargs["fast_only"])

    async def test_eager_service_keeps_the_model(self):
        models = SimpleNamespace(precise=True, close=Mock())
        hub = Hub(models, load_models=Mock())
        await self.end(*await self.connect(hub))
        self.assertIsNone(hub.idle_release)
        hub.release_idle_models()
        self.assertIs(hub.models, models)
        models.close.assert_not_called()

    async def test_model_release_drops_both_native_references_and_closes_pools(self):
        models = Models.__new__(Models)
        models.fast, models.precise = object(), object()
        models.quick_pool, models.final_pool = Mock(), Mock()
        models.close()
        self.assertIsNone(models.fast)
        self.assertIsNone(models.precise)
        for pool in models.quick_pool, models.final_pool:
            pool.shutdown.assert_called_once_with(wait=False, cancel_futures=True)
