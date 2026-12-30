"""Private microphone-page delivery ledger. Never receive the contents of a field."""
from __future__ import annotations

import base64
from collections import OrderedDict
from dataclasses import dataclass, field
import json
import re


def bounded_header(get, name, pattern):
    value = get("X-TD-" + name)
    return value if re.fullmatch(pattern, value) else ""


def hints(raw):
    if not raw or len(raw) > 1800:
        return ()
    try:
        items = json.loads(base64.b64decode(raw, validate=True))
    except (ValueError, TypeError):
        return ()
    if not isinstance(items, list):
        return ()
    # Only short, visible terms from the current page. No personal list,
    # cross-page cache, field values, URLs, or identifiers containing numbers.
    return tuple(s for s in items[:16] if isinstance(s, str)
                 and re.fullmatch(r"[^\W\d_][^\W\d]{1,23}", s))


@dataclass
class Entry:
    site: str = ""
    tab: str = ""
    field_type: str = ""
    page: str = ""
    origin: str = ""
    phonetic: tuple = ()
    context: tuple = ()
    reason: str = "waiting"
    written: int = 0
    delivered: str = ""
    sent: OrderedDict = field(default_factory=OrderedDict)
    previous: tuple | None = None
    finalized: int = 0

    @classmethod
    def read(cls, get):
        return cls(site=bounded_header(get, "Site", r"[a-zA-Z0-9.-]{1,253}"),
                   origin=bounded_header(get, "Origin", r"https?://(?:[a-z0-9.-]{1,253}|\[[a-f0-9:]{2,45}\])(?::[0-9]{1,5})?"),
                   tab=bounded_header(get, "Tab", r"[a-f0-9]{16}"),
                   field_type=bounded_header(get, "Field", "input|textarea|rich"),
                   page=bounded_header(get, "Page", r"[a-f0-9]{32}"))

    def acknowledge(self, get, polish):
        if polish and self.page:
            self.phonetic = hints(get("X-TD-Hints"))
            raw = get("X-TD-Context")
            if raw:
                self.context = hints(raw)
        else:
            self.context = ()
        reason = get("X-TD-Reason")
        version = bounded_header(get, "Written", r"[0-9]{1,10}")
        length = bounded_header(get, "Length", r"[0-9]{1,10}")
        if self.reason in ("cancelled", "edited") or (version and int(version) < self.written):
            return
        if version and length and int(version) >= self.written and int(version) in self.sent:
            # JS lengths are UTF-16 code units. Never emit an unpaired surrogate.
            data = self.sent[int(version)].encode("utf-16-le")
            prefix = data[:int(length) * 2].decode("utf-16-le", "ignore")
            if int(version) == self.written and len(prefix) < len(self.delivered):
                return
            self.written = int(version)
            self.delivered = prefix
            self.reason = "written" if self.delivered else "cancelled"
        if reason in ("cancelled", "edited"):
            self.reason = reason

    def remember(self, result):
        if result["text"] is not None:
            self.sent[result["version"]] = result["text"]
            while len(self.sent) > 8:
                self.sent.popitem(last=False)

    def snapshot(self, key, target, polish):
        engine = target.engine
        if not engine.version:
            return None
        self.finalized = getattr(engine, "finalized", self.finalized)
        if not engine.live and not engine.jobs:
            self.finalized = len(engine.results)
        reason = "waiting" if self.reason == "written" and self.written < engine.version else self.reason
        matches = tuple(w for w in self.phonetic if polish and w in self.context)
        assigned = self.reason != "no-target"
        focus_end = target.confirmed if assigned and (target.released or engine.closed) else None
        stamp = (focus_end, matches, engine.version, self.written, len(self.delivered), reason,
                 engine.done, self.finalized, self.context if polish else ())
        if stamp == self.previous:
            return None
        self.previous = stamp
        return dict(type="log", target=key, start=target.start, version=engine.version,
                    focusStart=target.start if assigned else None, focusEnd=focus_end,
                    speechStart=getattr(engine, "speech_start", None),
                    speechEnd=getattr(engine, "speech_end", None),
                    segments=[s.copy() for s in getattr(engine, "segments", ())],
                    recognizedAt=getattr(engine, "recognized_at", None),
                    text=engine.text, sentences=list(engine.results), delivered=self.delivered,
                    tab=self.tab, site=self.site, origin=self.origin, homophones=list(matches), field=self.field_type, page=self.page,
                    context=list(self.context) if polish else [], reason=reason,
                    done=engine.done, finalized=self.finalized)
