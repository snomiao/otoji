"""Bound the Qwen prompt using the local model's own byte-pair merges."""
from __future__ import annotations

from pathlib import Path
import re


CONTEXT = 1024
OUTPUT = 192
# The 15 second native segment plus padding uses about 200 audio tokens.
# Reserve 224 for audio and another 64 for the chat template and controls.
HINTS = CONTEXT - OUTPUT - 224 - 64
MAX_WORDS = 128
MAX_CHARS = 1024

# Common letter runs are one pre-tokenizer piece, including their leading
# space. Count bytes for anything else, including punctuation and digits.
LETTERS = re.compile(r"[a-zA-Z\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]+")
# GPT byte encoding represents whitespace and non-printing bytes above U+00FF.
_ESCAPED = bytes([*range(33), *range(127, 161), 173])
_ALPHABET = tuple(chr(256 + _ESCAPED.index(b)) if b in _ESCAPED else chr(b) for b in range(256))


class PromptBudget:
    def __init__(self, merges: Path | None = None):
        self.ranks = {}
        if merges is not None:
            # Only model data lives here. Never cache text from user pages.
            with merges.open(encoding="utf-8") as source:
                if not next(source, "").startswith("#version:"):
                    return
                self.ranks = {line.rstrip(): rank for rank, line in enumerate(source)}

    def cost(self, term: str, leading_space: bool) -> int:
        raw = ((" " if leading_space else "") + term).encode("utf-8")
        if not self.ranks or not LETTERS.fullmatch(term):
            return len(raw)
        symbols = [_ALPHABET[b] for b in raw]
        while len(symbols) > 1:
            pairs = ((self.ranks.get(a + " " + b), (a, b)) for a, b in zip(symbols, symbols[1:]))
            _, best = min(((r, pair) for r, pair in pairs if r is not None), default=(None, None))
            if best is None:
                break
            # Merge every non-overlapping occurrence of this ranked pair.
            rest = iter(symbols)
            parts = []
            item = next(rest, None)
            while item is not None:
                following = next(rest, None)
                if (item, following) == best:
                    parts.append(item + following)
                    item = next(rest, None)
                else:
                    parts.append(item)
                    item = following
            symbols = parts
        return len(symbols)

    def fit(self, terms, manual):
        """Fit a validated, frequency-ranked list with the manual entries first."""
        chosen = []
        custom = used = 0
        for index, word in enumerate(terms):
            if used == HINTS:
                break
            n = self.cost(word, bool(chosen))
            if used + n <= HINTS:
                used += n
                chosen.append(word)
                custom += index < manual
        return tuple(chosen), custom, used
