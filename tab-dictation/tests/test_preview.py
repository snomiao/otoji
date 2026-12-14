"""Provisional decode cost, text overlap and cancellation, without ASR models."""
import asyncio
from types import SimpleNamespace
import unittest

import numpy as np

from recognizer import PAD, PREVIEW_STEP, PREVIEW_WINDOW, RATE, WINDOW, Preview, Recognizer


def pcm(first, count):
    frames = np.arange(first+1, first+count+1, dtype="<i2")
    return np.repeat(frames, WINDOW).tobytes()


def recognizer(decode, precise=False):
    vad = SimpleNamespace(is_speech=lambda audio: bool(audio[0]))
    return Recognizer(SimpleNamespace(detector=lambda: vad, decode=decode, precise=precise))


class PreviewTests(unittest.IsolatedAsyncioTestCase):
    def test_overlaps_and_revisions(self):
        cases = [
            ("今天我们，测试中文。", "测试中文，还有 English", "今天我们，测试中文，还有 English"),
            ("First part, TRY this!", "try this again.", "First part, try this again."),
            ("请先运行 Python test", "PYTHON test 通过了", "请先运行 PYTHON test 通过了"),
            ("One two three four", "three four and five", "One two three four and five"),
            ("One two one two", "one two one two", "One two one two one two"),
            ("开头旧字", "新词来了", "开头新词来了"),
            ("ＡＢ hello world", "HELLO world!", "ＡＢ HELLO world!"),
        ]
        for before, after, expected in cases:
            with self.subTest(before=before):
                preview = Preview()
                preview.update(0, PREVIEW_STEP*2, before)
                self.assertEqual(preview.update(PREVIEW_STEP, PREVIEW_WINDOW+8, after), expected)
                self.assertEqual(preview.update(PREVIEW_STEP, PREVIEW_WINDOW+16, after + "呀"),
                                 expected + "呀")

    async def test_long_partials_are_bounded_but_both_final_passes_use_all_samples(self):
        partials, finals = [], []
        frames = 448  # 14.336 s, just before the normal VAD utterance limit.
        async def decode(audio, precise=False, hotwords=()):
            if audio[0] == 0:
                finals.append((precise, len(audio), hotwords))
                np.testing.assert_array_equal(audio[len(PAD):-len(PAD)], np.frombuffer(pcm(0, frames), "<i2") / 32768.)
                return "纠正后的完整句子。" if precise else "draft"
            start = int(audio[0]*32768)-1
            end = int(audio[-1]*32768)
            partials.append((start, end, len(audio)))
            return " ".join(f"w{i}" for i in range(start, end))
        engine = recognizer(decode, True)
        engine.hotwords = ("名字",)
        for start in range(0, frames, 8):
            engine.feed(pcm(start, 8))
            await engine.partial
            self.assertEqual(engine.text, " ".join(f"w{i}" for i in range(start+8)))
            self.assertEqual(engine.finalized, 0)
        self.assertEqual(len(partials), frames // 8)
        self.assertTrue(all(n <= 4*RATE for _, _, n in partials))
        self.assertTrue(all(start <= old_end for (_,old_end,_),(start,_,_) in zip(partials,partials[1:])))
        self.assertLess(sum(n for _,_,n in partials), sum(end*WINDOW for _,end,_ in partials) / 2)
        engine.end()
        while engine.jobs:
            await asyncio.gather(*engine.jobs)
        total = frames*WINDOW + 2*len(PAD)
        self.assertCountEqual(finals, [(False,total,()), (True,total,("名字",))])
        self.assertEqual(engine.text, "纠正后的完整句子。")
        self.assertEqual(engine.finalized, 1)

    async def test_slow_partial_coalesces_and_skips_stale_audio(self):
        started, release = asyncio.Event(), asyncio.Event()
        lengths = []
        async def decode(audio):
            lengths.append(len(audio))
            started.set()
            await release.wait()
            return "new" if len(lengths) > 1 else "old"
        engine = recognizer(decode)
        engine.feed(pcm(0,8))
        await started.wait()
        engine.feed(pcm(8,260))
        self.assertEqual(len(lengths),1)
        release.set()
        await engine.partial
        engine.feed(pcm(268,8))
        await engine.partial
        self.assertLessEqual(lengths[-1], PREVIEW_WINDOW * WINDOW)
        self.assertEqual(engine.text, "old new")
        engine.discard()

    async def test_late_partial_cannot_repopulate_discarded_or_next_utterance(self):
        for discard in [False,True]:
            started = asyncio.Event()
            async def decode(audio):
                if audio[0] == 0:
                    return "final"
                if started.is_set():
                    return "next"
                started.set()
                try:
                    await asyncio.Future()
                except asyncio.CancelledError:
                    return "stale"
            engine = recognizer(decode)
            engine.feed(pcm(0,8))
            await started.wait()
            if discard:
                engine.discard()
            else:
                engine.feed(bytes(WINDOW*2))
                engine.feed(pcm(8,8))
            while engine.jobs:
                await asyncio.gather(*engine.jobs, return_exceptions=True)
            self.assertEqual(engine.text, "" if discard else "final next")
            self.assertNotIn("stale",engine.text)
