"""Resource-aware model starts and pressure reports without real model loads."""
import asyncio
from concurrent.futures import Future
import json
import struct
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from websockets.datastructures import Headers
from websockets.http11 import Request

from recognizer import Models
from server import Hub, MIB, PORT, Resources, Session, load_native
from setup_models import QWEN, SENSE, VAD
from timeline import now_ms


def sample(ram=8192, commit=8192, cpu=None):
    return ram * MIB, commit * MIB, cpu


def fake(precise):
    return SimpleNamespace(precise=precise, decode=Mock(), detector=Mock(), close=Mock())


class ResourceTests(unittest.IsolatedAsyncioTestCase):
    async def test_health_only_exposes_flags_and_cpu_never_forces_lite(self):
        hub = Hub(None, load_models=Mock(return_value=fake(True)), model_selection=True)
        request = Request("/health", Headers({"Host": f"127.0.0.1:{PORT}"}))
        with patch("server.resource_sample", return_value=sample(cpu=(100, 200))) as read:
            initial = json.loads((await hub.request(None, request)).body)["resources"]
            self.assertEqual(initial, {"lowMemory": False, "highCpu": False})
            read.return_value = sample(cpu=(105, 300))
            hub.resources.next_poll = 0
            latest = json.loads((await hub.request(None, request)).body)["resources"]
            self.assertEqual(latest, {"lowMemory": False, "highCpu": True})
            self.assertTrue((await hub.prepare("auto")).precise)
            hub.load_models.assert_called_once_with("auto", None)

    async def test_low_ram_or_commit_loads_lite_once_without_qwen_download(self):
        for reading in (sample(ram=2000), sample(commit=3500)):
            loader = Mock(return_value=fake(None))
            hub = Hub(None, load_models=loader, model_selection=True)
            with patch("server.resource_sample", return_value=reading):
                sessions = await asyncio.gather(hub.prepare("auto"), hub.prepare("auto"))
                self.assertFalse(any(m.precise for m in sessions))
                loader.assert_called_once_with("lite", None)
                with patch("setup_models.ensure") as ensure, patch("recognizer.Models") as make:
                    load_native("auto", 2, check_memory=True)
                    self.assertEqual([call.args[0] for call in ensure.call_args_list], [VAD, SENSE])
                    self.assertTrue(make.call_args.kwargs["fast_only"])

    async def test_low_memory_does_not_replace_an_active_model(self):
        model = fake(True)
        hub = Hub(model, model_selection=True, load_models=Mock())
        hub.sessions["active"] = Session(model)
        with patch("server.resource_sample", return_value=sample(ram=600)):
            self.assertFalse((await hub.prepare("auto")).precise)
            self.assertTrue(hub.sessions["active"].models.precise)
            self.assertIs(hub.models, model)
            hub.load_models.assert_not_called()
            model.close.assert_not_called()

    def test_recheck_after_download_and_do_not_silently_switch_explicit_model(self):
        with patch("server.resource_sample", side_effect=[sample(), sample(), sample(commit=3000)]), \
                patch("setup_models.ensure") as ensure, patch("recognizer.Models") as make:
            load_native("auto", 2, check_memory=True)
            self.assertEqual([call.args[0] for call in ensure.call_args_list], [VAD, SENSE, QWEN])
            self.assertTrue(make.call_args.kwargs["fast_only"])
        with patch("server.resource_sample", return_value=sample(commit=3000)), \
                patch("setup_models.ensure") as ensure, self.assertRaises(MemoryError):
            try:
                load_native("qwen", 2, check_memory=True)
            finally:
                ensure.assert_not_called()
        with patch("server.resource_sample", return_value=sample(commit=500)), self.assertRaises(MemoryError):
            load_native("auto", 2, check_memory=True)

    async def test_cancelled_client_waits_for_native_future_before_idle_release(self):
        model = Models.__new__(Models)
        model._pending = set()
        model.fast, model.precise = object(), None
        model.quick_pool, model.final_pool = Mock(), Mock()
        job = Future()
        job.set_running_or_notify_cancel()
        model.quick_pool.submit.return_value = job
        task = asyncio.create_task(model.decode(b""))
        await asyncio.sleep(0)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        hub = Hub(None, load_models=Mock())
        hub.models = model
        deadline = asyncio.get_running_loop().time() + 30
        with patch("server.resource_sample", return_value=sample(commit=2000)):
            hub.check_idle(deadline)
            self.assertIs(hub.models, model)
            hub.cancel_idle_release()
            job.set_result("done")
            hub.check_idle(deadline)
            self.assertIsNone(hub.models)
            model.quick_pool.shutdown.assert_called_once()

    async def test_ready_and_changed_resources_only(self):
        events = []
        model = fake(None)
        quiet = {"lowMemory": False, "highCpu": False, "model": "lite"}
        busy = {**quiet, "highCpu": True}
        session = Session(model, Mock(side_effect=[quiet, busy, busy]))

        class Socket:
            async def send(self, data):
                events.append(json.loads(data))

            async def close(self):
                pass

            async def __aiter__(self):
                stamp = now_ms()
                for offset in (0, 250):
                    yield struct.pack("<d", stamp + offset) + bytes(640)
                yield "stop"

        await session.run(Socket())
        self.assertEqual(events[0]["resources"], quiet)
        self.assertEqual([e for e in events if e["type"] == "resources"], [{"type": "resources", **busy}])

    def test_probe_failure_does_not_break_session_start(self):
        with patch("server.resource_sample", side_effect=OSError):
            self.assertEqual(Resources().status(), {"lowMemory": False, "highCpu": False})


class OfflineSocketTest(unittest.IsolatedAsyncioTestCase):
    async def test_session_scoped_suggestion_and_revocation(self):
        events = []
        done = asyncio.Event()
        session = Session(SimpleNamespace(precise=False),model_lock=asyncio.Lock())

        class Socket:
            async def send(self, data):
                events.append(json.loads(data))
                if events[-1].get('id') == 2:
                    done.set()

            async def close(self):
                pass

            async def __aiter__(self):
                yield json.dumps({'type':'local-polish','id':1,'body':{}})
                yield json.dumps({'type':'polish','enabled':True})
                yield json.dumps({'type':'local-polish','id':2,'body':{'text':'synthetic'}})
                await asyncio.wait_for(done.wait(),2)
                yield json.dumps({'type':'local-polish','id':3,'body':{}})
                yield json.dumps({'type':'polish','enabled':False})
                await asyncio.sleep(0)
                yield 'stop'

        with patch('offline_polish.suggest',return_value={'text':'Synthetic.', 'model':'mock'}) as suggest:
            await session.run(Socket())
            suggest.assert_called_once()
        self.assertEqual(events[1]['error'],'busy')
        self.assertEqual(events[2],{'type':'local-polish','id':2,'text':'Synthetic.','model':'mock'})
        self.assertEqual(len(events),3)
