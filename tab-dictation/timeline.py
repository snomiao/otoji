"""Assign PCM to confirmed focus intervals using sample offsets on the same machine."""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass
import math
import time

SAMPLES_MS = 16
FRAME = 320
# Timestamps are epoch milliseconds in the microphone and the destination.
# A tab can confirm elapsed time, never future audio.
MAX_GAP = 1_200
RETAIN = 1_800
REPLY_TTL = 45_000


def now_ms():
    return time.time_ns() // 1_000_000


@dataclass
class Target:
    start: int
    cursor: int
    confirmed: int
    engine: object
    limit: int | None = None
    released: bool = False

    def snapshot(self, since):
        changed = self.engine.version > since
        return dict(version=self.engine.version,
                    text=self.engine.text if changed else None,
                    done=self.engine.done, closed=self.engine.closed,
                    failed=self.engine.failed)


class Timeline:
    def __init__(self, create_engine):
        self.create_engine = create_engine
        self.frames = deque(maxlen=RETAIN // 20 + 1)
        self.targets: dict[str, Target] = {}
        self.last_start = 0
        self.last_frame = 0

    def tick(self, key, start, at, release, now):
        if not all(isinstance(t, int) for t in (start, at)) or not 0 <= start <= at <= now + 60:
            raise ValueError("invalid time")
        target = self.targets.get(key)
        if not target:
            # Fast typing and caret movement may create many empty intervals.
            if len(self.targets) >= 80:
                for old_key, old in tuple(self.targets.items()):
                    if old.engine.done and not old.engine.version:
                        self.targets.pop(old_key)
            if now - start > MAX_GAP or start < self.last_start or len(self.targets) >= 80:
                raise ValueError("expired target")
            # A newer input truncates older slices. Never credit a gap to an
            # old field without that field's own confirmation.
            cursor = start * SAMPLES_MS
            for old in self.targets.values():
                # Delayed focus reports can overlap audio which the previous
                # field already confirmed. Do not deliver those samples twice.
                cursor = max(cursor, old.cursor)
                if old.limit is None:
                    old.limit = start
                    old.confirmed = min(old.confirmed, start)
            self.last_start = start
            target = Target(start, cursor, start, self.create_engine())
            self.targets[key] = target
        if target.start != start:
            raise ValueError("mismatched start")
        if not target.released and not target.engine.closed:
            upto = min(at, target.limit) if target.limit is not None else at
            if upto - target.confirmed > MAX_GAP:
                # Missing heartbeat, e.g. a tab was suspended. Never bridge it.
                target.released = True
            else:
                target.confirmed = max(target.confirmed, upto)
                if release or (target.limit is not None and upto >= target.limit):
                    target.released = True
            self._deliver(target)
        self.expire(now)
        return target

    def frame(self, stamp, pcm, now):
        if (not math.isfinite(stamp) or abs(stamp - now) > RETAIN or
                len(pcm) != FRAME * 2 or stamp > now + 80):
            return
        start = round(stamp * SAMPLES_MS)
        if start < self.last_frame:
            # The audio clock is authoritative within a stream. If two frames
            # overlap after a clock adjustment, no sample may be used twice.
            skip = self.last_frame - start
            if skip >= FRAME:
                return
            pcm = pcm[skip * 2:]
            start += skip
        self.last_frame = start + len(pcm) // 2
        self.frames.append((start, self.last_frame, pcm))
        self.expire(now)
        for target in self.targets.values():
            if target.released and not target.engine.closed:
                self._deliver(target)
        while self.frames and self.frames[0][1] < (now - RETAIN) * SAMPLES_MS:
            self.frames.popleft()

    def _deliver(self, target):
        if target.engine.closed:
            return
        until = target.confirmed * SAMPLES_MS
        chunks = []
        for lo, hi, data in self.frames:
            a, b = max(target.cursor, lo), min(hi, until)
            if b > a:
                chunks.append(data[(a-lo)*2:(b-lo)*2])
                target.cursor = b
            if hi >= until:
                break
        if chunks:
            target.engine.feed(b"".join(chunks))
        if target.released and self.last_frame >= until:
            target.engine.end()

    def expire(self, now):
        for key, target in tuple(self.targets.items()):
            elapsed = now - target.confirmed
            if not target.engine.closed and (elapsed > MAX_GAP or
                                              (target.released and elapsed > 300)):
                self._deliver(target)
                target.engine.end()
            if target.engine.closed and elapsed > REPLY_TTL:
                target.engine.discard()
                self.targets.pop(key)

    def close(self):
        self.frames.clear()
        for target in self.targets.values():
            target.engine.discard()
        self.targets.clear()
