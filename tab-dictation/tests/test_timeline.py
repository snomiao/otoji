"""Sample-level routing tests independent of browser timing or native models."""
import struct
import unittest

from timeline import FRAME, MAX_GAP, REPLY_TTL, SAMPLES_MS, Timeline


class Capture:
    def __init__(self):
        self.closed = self.done = self.discarded = self.failed = False
        self.data = bytearray()
        self.text = ""
        self.version = 0

    def feed(self, pcm):
        assert not self.closed
        self.data.extend(pcm)

    def end(self):
        self.done = self.closed = True

    def discard(self):
        self.end()
        self.data.clear()
        self.discarded = True


def audio(start=0):
    return struct.pack(f"<{FRAME}h", *range(start, start + FRAME))


class TimelineTest(unittest.TestCase):
    def setUp(self):
        self.s = Timeline(Capture)

    def tick(self, key, start, end, release=False, now=None):
        return self.s.tick(key, start, end, release, now or end).engine

    def test_half_open_intervals_within_one_frame(self):
        pcm = audio()
        self.s.frame(1000, pcm, 1020)
        a = self.tick("a", 1001, 1009, True)
        b = self.tick("b", 1009, 1018, True)
        self.assertEqual(a.data, pcm[32:288])
        self.assertEqual(b.data, pcm[288:576])
        self.assertEqual(a.data + b.data, pcm[32:576])
        self.assertTrue(a.done and b.done)

    def test_confirmations_before_audio_with_delayed_release(self):
        a = self.tick("a", 1000, 1004)
        b = self.tick("b", 1012, 1020, True)
        self.s.frame(1000, audio(), 1020)
        self.tick("a", 1000, 1011, True, now=1030)
        self.assertEqual(a.data, audio()[:11 * 32])
        self.assertEqual(b.data, audio()[12 * 32:])
        self.assertTrue(a.done and b.done)
        self.tick("a", 1000, 1040, True)
        self.assertEqual(len(a.data), 11 * 32)

    def test_late_overlapping_start_never_replays_consumed_samples(self):
        self.s.frame(1000, audio(), 1020)
        a = self.tick("a", 1000, 1015)
        b = self.tick("b", 1011, 1020, True)
        self.tick("a", 1000, 1021, True)
        self.assertEqual(a.data + b.data, audio())
        self.assertEqual(len(b.data), 5 * 32)
        with self.assertRaises(ValueError):
            self.tick("z", 1008, 1030)

    def test_no_samples_from_absence_of_focus(self):
        self.s.frame(1000, audio(), 1020)
        a = self.tick("a", 1000, 1004, True)
        b = self.tick("b", 1016, 1020, True)
        self.assertEqual(a.data, audio()[:4 * 32])
        self.assertEqual(b.data, audio()[16 * 32:])

    def test_duplicate_or_out_of_order_packets(self):
        self.s.frame(1000, audio(), 1020)
        self.s.frame(1000, audio(), 1020)
        self.s.frame(1010, audio(160), 1030)
        a = self.tick("a", 1000, 1020)
        self.tick("a", 1000, 1010, now=1021)
        self.tick("a", 1000, 1030, True)
        self.assertEqual(a.data, audio() + audio(160)[320:])

    def test_guard_against_stale_ticks_and_invalid_frames(self):
        a = self.tick("a", 1000, 1000)
        for stamp in [float("nan"), float("inf"), -1000, 1200]:
            self.s.frame(stamp, audio(), 1020)
        self.s.frame(1000, b"bad", 1020)
        self.assertFalse(self.s.frames)
        self.s.frame(1000, audio(), 1020)
        self.tick("a", 1000, 1001 + MAX_GAP)
        self.assertEqual(len(a.data), 0)
        self.assertTrue(a.done)
        with self.assertRaises(ValueError):
            self.tick("x", 10, 2000)
        with self.assertRaises(ValueError):
            self.tick("a", 1001, 1020)
        with self.assertRaises(ValueError):
            self.tick("future", 2000, 2200, now=2000)

    def test_expiry_and_stop_purge_audio_and_replies(self):
        self.s.frame(1000, audio(), 1020)
        a = self.tick("a", 1000, 1010, True)
        self.s.expire(1011 + REPLY_TTL)
        self.assertTrue(a.discarded)
        self.assertNotIn("a", self.s.targets)
        b = self.tick("b", 100000, 100000)
        self.s.close()
        self.assertTrue(b.discarded)
        self.assertFalse(self.s.targets)
        self.assertFalse(self.s.frames)

    def test_output_sent_only_when_version_changes(self):
        a = self.tick("a", 1000, 1000)
        a.text, a.version = "example", 2
        target = self.s.targets["a"]
        self.assertEqual(target.snapshot(1)["text"], "example")
        self.assertIsNone(target.snapshot(2)["text"])

    def test_bounded_targets_and_empty_interval_recycling(self):
        self.s.frame(1000, audio(), 1020)
        for i in range(100):
            self.tick(str(i), 1000, 1000, True)
        self.assertLessEqual(len(self.s.targets), 80)
        for i in range(200):
            self.s.frame(1020 + i * 20, audio(), 1040 + i * 20)
        self.assertLessEqual(len(self.s.frames), 91)
        self.assertEqual(self.s.last_frame, 5020 * SAMPLES_MS)
