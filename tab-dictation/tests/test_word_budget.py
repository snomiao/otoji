"""Qwen prompt sizing exercises local merge data only, with no ASR downloads."""
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock

from recognizer import Recognizer
from server import Session, vocabulary
from word_budget import CONTEXT, HINTS, OUTPUT, PromptBudget


class BudgetTests(TestCase):
    def test_ranked_byte_merges_and_leading_spaces(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "merges.txt"
            path.write_text("#version: 0.2\na b\nab c\nĠ abc\na a\naa aa\naaaa aaaa\n", encoding="utf8")
            budget = PromptBudget(path)
        self.assertEqual(budget.cost("abc", False), 1)
        self.assertEqual(budget.cost("abc", True), 1)
        self.assertEqual(budget.cost("aaaaaaaab", True), 5)  # ab merges before aa
        self.assertEqual(budget.cost("aaaaaaaa", True), 2)
        self.assertEqual(budget.cost("abc1", True), 5)
        self.assertNotIn("aaaaaaaab", budget.ranks)

    def test_utf8_and_missing_or_incompatible_rules_use_a_conservative_bound(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "merges.txt"
            path.write_text("unknown\na b\n", encoding="utf8")
            for budget in [PromptBudget(), PromptBudget(path)]:
                self.assertEqual(budget.cost("abc", True), 4)
                self.assertEqual(budget.cost("小茉藍", False), 9)
                self.assertEqual(budget.cost("🌿", True), 5)

    def test_short_terms_can_fill_all_128_slots_and_leave_enough_audio(self):
        terms = vocabulary([chr(0x4e00 + i) for i in range(150)])
        selected, manual, cost = PromptBudget().fit(terms, 7)
        self.assertEqual(len(selected), 128)
        self.assertEqual(manual, 7)
        self.assertEqual(cost, len(" ".join(selected).encode()))
        self.assertLessEqual(cost, HINTS)
        self.assertGreaterEqual(CONTEXT - HINTS - OUTPUT, 224 + 64)

    def test_overflow_skips_whole_words_and_can_use_remaining_space(self):
        # 75 words cost 524 bytes, leaving room for a short name.
        first = ["新" + chr(0x4e00 + i) for i in range(75)]
        terms = vocabulary(first + ["阿" * 24, "末尾"])
        selected, manual, used = PromptBudget().fit(terms, 76)
        self.assertEqual(selected, tuple(first + ["末尾"]))
        self.assertEqual(manual, 75)
        self.assertEqual(used, len(" ".join(selected).encode()))
        self.assertLessEqual(used, HINTS)

    def test_budget_recomputes_only_when_settings_or_terms_change_and_clears(self):
        budget = PromptBudget()
        budget.fit = Mock(wraps=budget.fit)
        model = SimpleNamespace(precise=True, prompt=budget)
        session, engine = Session(model), Recognizer(model)
        session.context = True
        session.manual = ("CustomName",)
        engine.page_words = ("customname", "FieldName")
        session.set_hints(engine)
        session.set_hints(engine)
        self.assertEqual(budget.fit.call_count, 1)
        self.assertEqual(engine.hotwords, ("CustomName", "FieldName"))
        self.assertEqual(engine.word_source, 1)
        session.context = False
        session.set_hints(engine)
        self.assertEqual(engine.hotwords, session.manual)
        self.assertEqual(budget.fit.call_count, 2)
        session.manual = ()
        session.set_hints(engine)
        self.assertEqual(engine.hotwords, ())
        self.assertEqual(engine.hint_cost, 0)
        engine.discard()
        self.assertIsNone(engine.word_input)
        self.assertEqual(engine.page_words, ())
