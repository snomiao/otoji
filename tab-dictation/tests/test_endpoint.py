"""Capture timing and per-session silence settings without native inference."""
import asyncio
import json
from types import SimpleNamespace
import unittest

from ledger import Entry
from recognizer import Recognizer, WINDOW
from server import Session
from timeline import Timeline


class Audio:
    precise = False

    def __init__(self):
        self.created = []

    def detector_for_endpoint(self, ms):
        self.created.append(ms)
        return SimpleNamespace(is_speech=lambda w: bool(w[0]),
                               min_speech_duration_samples=lambda: WINDOW,
                               min_silence_duration_samples=lambda: WINDOW)

    async def decode(self, *args):
        return "test"


VOICE = b"\1\0" * WINDOW
SILENT = bytes(WINDOW * 2)


class Endpoint(unittest.IsolatedAsyncioTestCase):
    async def test_unfocused_audio_uses_current_names_and_drops_revoked_names(self):
        model = Audio()
        model.precise = True
        session = Session(model)

        async def packets():
            yield json.dumps({"type": "vocabulary", "manual": ["竹猫星桥"], "context": False})
            session.timeline._gap_audio(16000, 16000 + WINDOW, SILENT)
            engine = session.timeline.gap.engine
            self.assertEqual(engine.hotwords, ("竹猫星桥",))
            yield json.dumps({"type": "vocabulary", "manual": ["Maple Tiger Bell"]})
            self.assertEqual(engine.hotwords, ("Maple Tiger Bell",))
            yield json.dumps({"type": "vocabulary", "manual": []})
            self.assertEqual(engine.hotwords, ())
            yield "stop"

        class Socket:
            def __aiter__(self):
                return packets()

            async def close(self):
                pass

            async def send(self, data):
                pass

        await session.run(Socket())

    async def test_preference_changes_next_segment_only(self):
        model = Audio()
        session, other = Session(model), Session(model)

        async def packets():
            engine = session.timeline.create_engine()
            engine.feed(VOICE)
            yield json.dumps({"type": "endpoint", "ms": 350})
            for bad in (True, 99, 1501, "500", 200.5):
                yield json.dumps({"type": "endpoint", "ms": bad})
            engine.feed(VOICE + SILENT)
            self.assertEqual(model.created, [200])
            engine.feed(VOICE + SILENT)
            self.assertEqual(model.created, [200, 350])
            self.assertEqual(other.endpoint_ms, 200)
            engine.end()
            await asyncio.gather(*engine.jobs)
            yield "stop"

        class Socket:
            def __aiter__(self):
                return packets()

            async def send(self, data):
                pass

            async def close(self):
                pass

        await session.run(Socket())

    async def test_focus_audio_and_completion_use_distinct_clocks(self):
        timeline = Timeline(lambda: Recognizer(Audio()))
        target = timeline.tick("a", 1000, 1000, False, 1000)
        target.entry = Entry()
        target.engine.clock_ms = lambda: 2500
        # Microphone starts after focus. A missing packet splits the batch.
        pcm = SILENT * 2 + VOICE * 2 + SILENT
        for i in range(8):
            stamp = 1040 + 20*i + (60 if i >= 5 else 0)
            timeline.frame(stamp, pcm[i*640:(i+1)*640], stamp+20)
        timeline.tick("a", 1000, 1260, True, 1300)
        await asyncio.gather(*target.engine.jobs)
        event, = timeline.log_events()
        self.assertEqual((event["focusStart"], event["focusEnd"]), (1000, 1260))
        self.assertEqual((event["speechStart"], event["speechEnd"]), (1072, 1228))
        self.assertEqual(event["recognizedAt"], 2500)
        self.assertFalse(list(timeline.log_events()))

    async def test_cumulative_log_keeps_each_sentence_capture_interval(self):
        engine = Recognizer(Audio())
        target = SimpleNamespace(start=1000, engine=engine, released=False)
        engine.feed_at(16000, VOICE + SILENT * 5 + VOICE + SILENT)
        await asyncio.gather(*engine.jobs)
        event = Entry().snapshot("a", target, False)
        self.assertEqual(event["sentences"], ["test", "test"])
        self.assertEqual(event["segments"], [{"start": 1000, "end": 1032},
                                            {"start": 1160, "end": 1224}])
        self.assertEqual((event["speechStart"], event["speechEnd"]), (1000, 1224))

    async def test_gap_has_no_focus_and_padded_tail_does_not_extend_speech(self):
        timeline = Timeline(lambda: Recognizer(Audio()), log_gaps=True)
        timeline.frame(1000, VOICE[:640], 2300)
        engine = timeline.gap.engine
        engine.end()
        await asyncio.gather(*engine.jobs)
        event, = timeline.log_events()
        self.assertEqual((event["focusStart"], event["focusEnd"]), (None, None))
        self.assertEqual((event["speechStart"], event["speechEnd"]), (1000, 1020))

class SpeakerSession(unittest.IsolatedAsyncioTestCase):
    async def test_enrollment_frames_bypass_asr_and_are_session_local(self):
        from unittest.mock import patch
        session = Session(Audio())
        session.speaker_required = True
        sent = []

        async def packets():
            for n in range(300):
                yield bytes(648)
            self.assertTrue(sent[0]["speaker"])
            self.assertEqual(sent[-1]["type"], "speaker-ready")
            engine = session.timeline.create_engine()
            self.assertTrue(await engine.verify_speaker(b"mock"))
            self.assertFalse(Session(Audio()).speaker_required)
            yield "stop"

        class Socket:
            def __aiter__(self):
                return packets()

            async def send(self, data):
                sent.append(json.loads(data))

            async def close(self):
                pass

        with patch("speaker_gate.SpeakerGate.enroll", return_value=SimpleNamespace(verify=lambda b: b == b"mock")) as enroll:
            await session.run(Socket())
            self.assertEqual(len(enroll.call_args.args[0]), 192000)
            self.assertEqual([x["type"] for x in sent], ["ready", "speaker-ready", "speaker"])

    async def test_decode_and_verify_overlap_without_preview_or_unverified_text(self):
        for allowed in [False, True]:
            verified, decoded = asyncio.Event(), asyncio.Event()

            class Parallel(Audio):
                precise = True

                async def decode(self, audio, precise=False, **kwargs):
                    await verified.wait()
                    decoded.set()
                    return "approved" if precise else "draft"

            async def verify(pcm):
                self.assertGreater(len(pcm), 0)
                verified.set()
                await decoded.wait()
                await asyncio.sleep(0)
                self.assertFalse(engine.text)
                return allowed

            engine = Recognizer(Parallel())
            engine.verify_speaker = verify
            engine.feed(VOICE * 50)
            self.assertIsNone(engine.partial)
            engine.end()
            await asyncio.wait_for(asyncio.gather(*engine.jobs), 1)
            self.assertEqual(engine.text, "approved" if allowed else "")
            self.assertEqual(engine.version, int(allowed))
