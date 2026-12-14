"""Exercise the delivery protocol without a microphone, native model or open socket."""
import base64
import json
import struct
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from websockets.datastructures import Headers
from websockets.http11 import Request

from ledger import Entry
from server import Hub, Session, ORIGIN, hotword_spans
from timeline import FRAME, MAX_GAP, SAMPLES_MS, Timeline

A, B, C = (char * 32 for char in "abc")
META = {"Site": "editor.example.test", "Tab": "1" * 16, "Page": "2" * 32, "Field": "textarea"}
PCM = struct.pack(f"<{FRAME}h", *range(FRAME))


def pcm(start, end):
    """Exact sample bytes for a half-open millisecond interval in one frame."""
    return PCM[start * SAMPLES_MS * 2:end * SAMPLES_MS * 2]


def encode(items):
    return base64.b64encode(json.dumps(items, ensure_ascii=False).encode()).decode()


class Probe:
    """Collect actual PCM and let the test schedule recognizer completions."""
    def __init__(self, models=None):
        self.data = bytearray()
        self.results = []
        self.hotwords = self.page_words = ()
        self.word_input = None
        self.version = self.word_source = self.hint_cost = 0
        self.closed = self.failed = self.live = self.jobs = False

    @property
    def text(self):
        return " ".join(self.results)

    @property
    def done(self):
        return self.closed and not self.jobs

    def publish(self, *sentences):
        self.results = list(sentences)
        self.version += 1

    def feed(self, data):
        assert not self.closed
        self.data.extend(data)

    def end(self):
        self.closed = True

    def discard(self):
        self.end()
        self.data.clear()
        self.results.clear()


def recover(timeline):
    # Retire the first physical frame after the grace period for focus reports.
    now = 1020 + MAX_GAP + 60
    timeline.frame(now - 20, PCM, now)
    return [bytes(gap.engine.data) for gap in timeline.gaps.values()]


def fill_target_slots(timeline):
    for i in range(80):
        target = timeline.tick(f"{i:032x}", 1000 + i, 1000 + i, False, 1000 + i)
        # Keep a pending result. Empty closed targets can legitimately be evicted.
        target.engine.publish("Earlier delivery")


class DeliveryTimelineTest(unittest.TestCase):
    def test_hotword_spans(self):
        words = ["Sky", "Sky Blue", "C++", "天空"]
        self.assertEqual(hotword_spans("🌞sky blue天空 C++ skyline", words),
                         [[2, 10], [10, 12], [13, 16]])


    def test_only_unclaimed_samples_go_to_private_log(self):
        t = Timeline(Probe, log_gaps=True)
        t.frame(1000, PCM, 1020)
        left = t.tick(A, 1003, 1006, True, 1020)
        t.tick(B, 1009, 1015, True, 1020, mode="sensitive")
        right = t.tick(C, 1018, 1020, True, 1020)
        t.frame(2220, PCM, 2240)
        self.assertFalse(t.gaps)
        self.assertEqual(recover(t), [pcm(0, 3), pcm(6, 9), pcm(15, 18)])
        self.assertEqual(left.engine.data, pcm(3, 6))
        self.assertEqual(right.engine.data, pcm(18, 20))
        self.assertFalse(t.gaps.keys() & t.targets.keys())
        for gap in t.gaps.values():
            gap.engine.publish("log only")
        events = list(t.log_events())
        self.assertEqual([event["start"] for event in events], [1000, 1006, 1015])
        self.assertTrue(all(event["reason"] == "no-target" and not event["delivered"]
                            and event["done"] for event in events))
        self.assertFalse(t.gaps)
        self.assertFalse(list(t.log_events()))

    def test_opt_out_and_session_teardown(self):
        for enabled in (False, True):
            with self.subTest(log_gaps=enabled):
                t = Timeline(Probe, log_gaps=enabled)
                t.frame(1000, PCM, 1020)
                self.assertEqual(recover(t), [PCM] if enabled else [])
                engines = [gap.engine for gap in t.gaps.values()]
                t.close()
                self.assertFalse(t.targets or t.gaps or t.frames or list(t.log_events()))
                self.assertTrue(all(engine.done and not engine.data for engine in engines))

    def test_missing_heartbeat_never_exposes_a_protected_interval(self):
        for mode in ("sensitive", "paused"):
            with self.subTest(mode=mode):
                t = Timeline(Probe, log_gaps=True)
                t.tick(A, 1000, 1000, False, 1000, mode=mode)
                t.frame(1000, PCM, 1020)
                self.assertFalse(recover(t))
                t.frame(3520, PCM, 3540)
                self.assertFalse(t.gaps or list(t.log_events()))
                if mode == "sensitive":
                    t.tick(A, 1000, 3540, True, 3540, mode=mode)
                else:
                    t.tick(B, 3540, 3540, True, 3540)
                t.frame(3540, PCM, 3560)
                t.frame(4800, PCM, 4820)
                self.assertEqual([gap.start for gap in t.gaps.values()], [3540])

    def test_late_first_protected_notification_blocks_until_release(self):
        for mode in ("paused", "sensitive"):
            with self.subTest(mode=mode):
                t = Timeline(Probe, log_gaps=True)
                t.frame(1000, PCM, 1020)
                # A normal input is too late to claim these samples. A protected
                # field still needs to block both retained and subsequent audio.
                with self.assertRaises(ValueError):
                    t.tick(B, 1000, 1000, False, 2240)
                protected = t.tick(A, 1000, 1000, False, 2240, mode=mode)
                self.assertNotIsInstance(protected.engine, Probe)
                t.frame(2240, PCM, 2260)
                t.frame(3520, PCM, 3540)
                self.assertFalse(t.gaps or list(t.log_events()))
                t.tick(A, 1000, 3525, True, 3540, mode=mode)
                t.frame(4780, PCM, 4800)
                gap, = t.gaps.values()
                self.assertEqual((gap.start, gap.engine.data), (3525, pcm(5, 20)))

    def test_first_late_release_masks_only_the_protected_samples(self):
        t = Timeline(Probe, log_gaps=True)
        t.frame(1000, PCM, 1020)
        t.tick(A, 1000, 1007, True, 2240, mode="paused")
        self.assertEqual(recover(t), [pcm(7, 20)])

    def test_late_protected_release_after_switch_masks_the_correct_prefix(self):
        for first_tick in (True, False):
            with self.subTest(first_tick=first_tick):
                t = Timeline(Probe, log_gaps=True)
                if first_tick:
                    t.tick(A, 1000, 1000, False, 1000, mode="sensitive")
                t.frame(1000, PCM, 1020)
                destination = t.tick(B, 1015, 1020, True, 1020)
                if first_tick:
                    t.tick(A, 1000, 1010, True, 1020, mode="sensitive")
                else:
                    with self.assertRaises(ValueError):
                        t.tick(A, 1000, 1010, True, 1020, mode="sensitive")
                self.assertEqual(destination.engine.data, pcm(15, 20))
                self.assertEqual(recover(t), [pcm(10, 15)])

    def test_very_late_protection_covers_retained_audio_until_next_focus_or_release(self):
        for release in (False, True):
            with self.subTest(release=release):
                t = Timeline(Probe, log_gaps=True)
                t.frame(2100, PCM, 2120)
                first = t.tick(B, 2108, 2112, True, 2120)
                second = t.tick(C, 2117, 2120, True, 2120)
                # The notification itself predates retention, but its interval
                # overlaps retained audio. The later 2112..2117 gap stays loggable.
                with self.assertRaises(ValueError):
                    t.tick(A, 1000, 1000, False, 3040, mode="sensitive")
                if release:
                    with self.assertRaises(ValueError):
                        t.tick(A, 1000, 2104, True, 3050, mode="sensitive")
                t.frame(3380, PCM, 3400)
                self.assertEqual(first.engine.data, pcm(8, 12))
                self.assertEqual(second.engine.data, pcm(17, 20))
                expected = ([pcm(4, 8)] if release else []) + [pcm(12, 17)]
                self.assertEqual([gap.engine.data for gap in t.gaps.values()], expected)

    def test_exhausted_target_slots_stop_pcm_instead_of_losing_a_mask(self):
        t = Timeline(Probe, log_gaps=True)
        fill_target_slots(t)
        with self.assertRaises(OverflowError):
            t.tick(A, 1100, 1100, False, 1100, mode="paused")
        t.frame(1100, PCM, 1120)
        t.frame(2360, PCM, 2380)
        self.assertFalse(t.frames or t.gaps)

    def test_protection_confirmed_before_delayed_pcm_survives_overlapping_focus(self):
        for released in (False, True):
            with self.subTest(released=released):
                t = Timeline(Probe, log_gaps=True)
                t.tick(A, 1000, 1010, released, 1010, mode="sensitive")
                destination = t.tick(B, 1005, 1020, True, 1020)
                t.tick(A, 1000, 1003, True, 1020, mode="sensitive")
                t.frame(1000, PCM, 1020)
                self.assertEqual(destination.engine.data, pcm(10, 20))
                self.assertFalse(recover(t))

    def test_out_of_order_late_reports_cannot_unmask_a_confirmed_prefix(self):
        for first_release in (False, True):
            with self.subTest(first_release=first_release):
                t = Timeline(Probe, log_gaps=True)
                t.frame(1000, PCM, 1020)
                destination = t.tick(B, 1015, 1020, True, 1020)
                for at, release in [(1014, first_release), (1005, True), (1001, False)]:
                    with self.assertRaises(ValueError):
                        t.tick(A, 1000, at, release, 1020, mode="paused")
                self.assertEqual(destination.engine.data, pcm(15, 20))
                self.assertEqual(recover(t), [pcm(14, 15)])

    def test_older_release_cannot_shorten_a_confirmed_mask(self):
        t = Timeline(Probe, log_gaps=True)
        t.frame(1000, PCM, 1020)
        for at in (1015, 1015, 1005):
            t.tick(A, 1000, at, True, 1020, mode="paused")
        self.assertEqual(recover(t), [pcm(15, 20)])


class ReceiptTest(unittest.TestCase):
    def test_ack_uses_sent_utf16_prefix_and_does_not_regress(self):
        entry = Entry()

        def ack(version, length, reason="written"):
            headers = {"X-TD-Reason": reason, "X-TD-Written": str(version), "X-TD-Length": str(length)}
            entry.acknowledge(lambda key: headers.get(key, ""), False)

        entry.remember({"text": "A😀B", "version": 1})
        ack(2, 9)
        self.assertEqual(entry.delivered, "")
        ack(1, 2)
        self.assertEqual(entry.delivered, "A")
        ack(1, 3)
        self.assertEqual(entry.delivered, "A😀")
        entry.remember({"text": "Second revision", "version": 2})
        ack(2, 6)
        for version, length in [(1, 4), (2, 1), (3, 12), (2, -1)]:
            ack(version, length)
            self.assertEqual(entry.delivered, "Second")
        ack(1, 4, "edited")
        self.assertEqual(entry.reason, "written")
        ack(2, 6, "edited")
        ack(2, 15)
        self.assertEqual((entry.reason, entry.delivered), ("edited", "Second"))

    def test_unchanged_final_and_context_change_each_emit_one_snapshot(self):
        t = Timeline(Probe)
        target = t.tick(A, 1000, 1000, False, 1000)
        target.entry = Entry(page=META["Page"], context=("First",))
        target.engine.live = True
        target.engine.publish("Hello")
        self.assertEqual(next(t.log_events(True))["finalized"], 0)
        self.assertFalse(list(t.log_events(True)))
        target.engine.live = False
        final = next(t.log_events(True))
        self.assertEqual((final["sentences"], final["finalized"], final["done"]), (["Hello"], 1, False))
        target.entry.context = ("Second",)
        self.assertEqual([e["context"] for e in t.log_events(True)], [["Second"]])
        self.assertFalse(list(t.log_events(True)))
        self.assertEqual(next(t.log_events(False))["context"], [])



class DeliveryServiceTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.server = Hub(SimpleNamespace(precise=True))
        self.session = Session(self.server.models)
        self.session.timeline = Timeline(Probe, log_gaps=True)
        self.server.sessions[self.session.capability] = self.session
        self.now = 1000
        clock = patch("server.now_ms", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)

    async def query(self, key, start, at, *, release=False, since=0, expected=200, **meta):
        self.now = max(self.now, at)
        fields = {"Session": self.session.capability, "Target": key, "Start": start,
                  "At": at, "Version": since, **meta}
        headers = Headers({"Host": ORIGIN.split("://")[1]})
        for name, value in fields.items():
            headers["X-TD-" + name] = str(value)
        request = Request("/release" if release else "/tick", headers)
        response = await self.server.request(None, request)
        self.assertEqual(response.status_code, expected, response.body)
        return json.loads(response.body)

    async def test_return_to_same_tab_keeps_the_previous_delivery_separate(self):
        await self.query(A, 1000, 1000, **META)
        timeline = self.session.timeline
        first = timeline.targets[A].engine
        first.publish("First")
        first.jobs = True
        timeline.frame(1060, PCM, 1080)
        partial = await self.query(A, 1000, 1080, release=True)
        self.assertEqual((partial["text"], partial["done"]), ("First", False))
        await self.query(B, 1080, 1080, Tab="3" * 16, Site="other.example.test", Field="input")
        timeline.targets[B].engine.publish("Other")
        first.publish("Corrected A")
        first.jobs = False
        timeline.frame(1140, PCM, 1160)
        other = await self.query(B, 1080, 1160, release=True)
        self.assertEqual(other["text"], "Other")
        current = await self.query(C, 1160, 1160, **META)
        self.assertIsNone(current["text"])

        final = await self.query(A, 1000, 1080, release=True, since=1)
        self.assertEqual((final["text"], final["done"]), ("Corrected A", True))
        self.assertFalse({"sentences", "delivered", "tab", "site", "page", "context"} & final.keys())
        before = {event["target"]: event for event in timeline.log_events()}
        self.assertEqual(before[A]["reason"], "waiting")
        self.assertEqual(before[B]["text"], "Other")
        ack = await self.query(A, 1000, 1080, release=True, since=2,
                               Written=2, Length=9, Reason="written")
        self.assertIsNone(ack["text"])
        event, = timeline.log_events()
        self.assertEqual((event["target"], event["site"], event["tab"], event["field"], event["page"]),
                         (A, META["Site"], META["Tab"], META["Field"], META["Page"]))
        self.assertEqual((event["reason"], event["delivered"]), ("written", "Corrected"))
        self.assertIsNone((await self.query(C, 1160, 1180, **META))["text"])

    async def test_no_target_transcript_is_unreachable_by_tick(self):
        timeline = self.session.timeline
        timeline.frame(1000, PCM, 1020)
        self.assertEqual(recover(timeline), [PCM])
        key, = timeline.gaps
        timeline.gaps[key].engine.publish("Only on the microphone page")
        self.now = 1020 + MAX_GAP + 60
        rejected = await self.query(key, 1000, 1020, expected=400)
        self.assertNotIn("text", rejected)
        self.assertIsNone((await self.query(A, self.now, self.now, **META))["text"])
        event, = timeline.log_events()
        self.assertEqual((event["target"], event["reason"], event["text"]),
                         (key, "no-target", "Only on the microphone page"))

    async def test_protected_targets_have_no_recognizer_or_page_metadata(self):
        self.session.polish = True
        for key, mode, start in ((A, "sensitive", 1000), (B, "paused", 1010)):
            response = await self.query(key, start, start + 10, release=True, Mode=mode,
                                        **META, Words=encode(["Words"]), Context=encode(["Hint"]))
            self.assertIsNone(response["text"])
            target = self.session.timeline.targets[key]
            self.assertNotIsInstance(target.engine, Probe)
            self.assertIsNone(target.entry)
            await self.query(key, start, start + 10, expected=410)
        self.session.timeline.frame(1000, PCM, 1020)
        self.assertFalse(recover(self.session.timeline))
        self.assertFalse(list(self.session.timeline.log_events(True)))

    async def test_hub_revokes_session_on_protected_target_overflow(self):
        fill_target_slots(self.session.timeline)
        token = self.session.capability
        await self.query(A, 1100, 1100, Mode="sensitive", expected=403)
        self.assertIsNone(self.session.timeline)
        self.assertFalse(self.session.capability)
        await self.query(B, 1100, 1100, Session=token, expected=403)

    async def test_invalid_metadata_never_enters_the_microphone_log(self):
        self.session.polish = True
        await self.query(A, 1000, 1000, Tab="unknown", Page="https://example.test/private",
                         Site="username@host", Field="password", Context=encode(["PageTerm"]))
        self.session.timeline.targets[A].engine.publish("Speech")
        event, = self.session.timeline.log_events(True)
        for key in ("site", "field", "tab", "page", "context"):
            self.assertFalse(event[key])

    async def test_only_microphone_can_opt_in_to_bounded_public_context(self):
        messages = []
        prefs = {"type": "vocabulary", "manual": ["PrivateAlias"], "context": True}
        terms = ["Visible", "privatealias", "Name123", "注音", "<tag>", "private@example.test",
                 *([None] * 10), "OutsideLimit"]

        async def packets():
            yield json.dumps(prefs)
            off = await self.query(A, 1000, 1000, **META, Origin="https://editor.example.test:8443", Words=encode(["OtherHint"]),
                                   Context=encode(terms), Polish="true")
            self.assertFalse(off["polish"])
            self.assertNotIn("hotwords", off)
            self.assertNotIn("PrivateAlias", json.dumps(off))
            self.assertEqual(off["hotwordCount"], 2)
            self.session.timeline.targets[A].engine.publish("Speech")
            self.now = 1020
            yield struct.pack("<d", 1000) + PCM

            yield json.dumps({"type": "polish", "enabled": True})
            on = await self.query(A, 1000, 1020, **META, Context=encode(terms),
                                  Hints=encode(["privatealias", "注音", "Absent"]))
            self.assertTrue(on["polish"])
            self.assertNotIn("context", on)
            self.now = 1180
            yield struct.pack("<d", 1160) + PCM

            yield json.dumps({**prefs, "manual": ["PrivateAlias", "VISIBLE"]})
            self.now = 1340
            yield struct.pack("<d", 1320) + PCM
            yield json.dumps({"type": "polish", "enabled": False})
            self.now = 1500
            yield struct.pack("<d", 1480) + PCM
            self.assertFalse((await self.query(A, 1000, 1500))["polish"])
            yield "stop"

        class Socket:
            def __aiter__(self):
                return packets()

            async def send(self, encoded):
                messages.append(json.loads(encoded))

            async def close(self):
                pass

        with patch.dict(sys.modules, {"recognizer": SimpleNamespace(Recognizer=Probe)}):
            await self.session.run(Socket())
        logs = [msg for msg in messages if msg["type"] == "log"]
        self.assertTrue(all(msg["origin"] == "https://editor.example.test:8443" for msg in logs))
        self.assertEqual([msg["homophones"] for msg in logs], [[], ["注音"], ["注音"], []])
        self.assertEqual([msg["context"] for msg in logs], [[], ["Visible", "注音"], ["注音"], []])
        self.assertTrue(all(msg["text"] == "Speech" and "hotwords" not in msg for msg in logs))
        self.assertIsNone(self.session.timeline)
        self.assertFalse(self.session.capability or self.session.polish or self.session.manual)


if __name__ == "__main__":
    unittest.main()
