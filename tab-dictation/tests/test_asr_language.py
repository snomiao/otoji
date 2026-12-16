"""Local, deterministic checks for the two independent decoder passes."""
import asyncio
from types import SimpleNamespace
import unittest

from recognizer import Recognizer


class LanguageTest(unittest.IsolatedAsyncioTestCase):
    async def final(self, draft, correction, words=(), gated=False):
        calls = []

        async def decode(audio, precise=False, hotwords=()):
            calls.append((precise, hotwords))
            if precise:
                return correction
            await asyncio.sleep(0)
            return draft

        recognizer = Recognizer(SimpleNamespace(decode=decode, precise=True))
        recognizer.results = [""]
        proposals = []
        await recognizer._final(0, None, words, proposals.append if gated else None)
        self.assertCountEqual(calls, [(False, ()), (True, words)])
        if gated:
            self.assertEqual(recognizer.text, "")
            return proposals[-1]
        return recognizer.text

    async def test_keep_independent_japanese_when_all_kana_disappear(self):
        draft = "明日の会議は何時ですか？"
        for gated in (True, False):
            with self.subTest(gated=gated):
                self.assertEqual(await self.final(draft, "明天几点开会？", ("输入框",), gated), draft)

    async def test_refinement_preserves_language_switches_and_names(self):
        for draft, correction, words in [
            ("明日はよろしくお願いします", "明日はよろしくお願いします，下午见。", ()),
            ("明天见", "明日また会いましょう", ()),
            ("東京駅", "东京站", ()),
            ("こんにちは项目更新", "项目更新", ("こんにちは",)),
            ("小林さんお疲れ様です", "金星小舟，明天下午见。", ("金星小舟",)),
            ("これはなんですか", "What is this?", ()),
            ("これはなんですか", "看一下 latest build", ()),
        ]:
            with self.subTest(correction=correction):
                self.assertEqual(await self.final(draft, correction, words), correction)

    async def test_named_prefix_retained_when_both_passes_agree(self):
        draft = "金星小舟，今何をしていますか？"
        self.assertEqual(await self.final(draft, "金星小舟，你现在做什么？", ("金星小舟",)), draft)
