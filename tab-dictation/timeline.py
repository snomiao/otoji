"""Assign PCM to confirmed focus intervals using sample offsets on the same machine."""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass
import math
import time

from ledger import Entry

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
    mode: str = ""
    unmuted: bool = False
    entry: Entry | None = None

    def snapshot(self, since):
        changed = self.engine.version > since
        return dict(version=self.engine.version,
                    text=self.engine.text if changed else None,
                    done=self.engine.done, closed=self.engine.closed,
                    failed=self.engine.failed)


@dataclass
class LateMask:
    """Keep the provisional focus boundary separate from confirmed speech."""
    start: int
    limit: int
    confirmed: int
    released: bool = False

    @property
    def end(self):
        return self.confirmed if self.released else self.limit


class Suppressed:
    """A protected interval has no recognizer, buffer or vocabulary."""
    hotwords = live = jobs = ()
    word_source = version = 0
    text = ""
    closed = done = failed = False

    def end(self):
        self.closed = self.done = True

    discard = end


class Timeline:
    def __init__(self, create_engine, *, log_gaps=False):
        self.create_engine = create_engine
        self.frames = deque(maxlen=RETAIN // 20 + 1)
        self.targets: dict[str, Target] = {}
        self.last_start = 0
        self.last_frame = 0
        self.log_gaps = log_gaps
        self.claims = []
        self.mutes = []
        self.late_masks: dict[str, LateMask] = {}
        self.sealed = False
        self.gaps = {}
        self.gap = None
        self.serial = 0

    def tick(self, key, start, at, release, now, *, mode=""):
        if not all(isinstance(t, int) for t in (start, at)) or not 0 <= start <= at <= now + 60:
            raise ValueError("invalid time")
        if mode not in ("", "sensitive", "paused"):
            raise ValueError("invalid mode")
        if self.sealed:
            raise OverflowError("protected timeline closed")
        target = self.targets.get(key)
        if not target:
            # Fast typing and caret movement may create many empty intervals.
            if len(self.targets) >= 80:
                for old_key, old in tuple(self.targets.items()):
                    if old.engine.done and not old.engine.version:
                        self.targets.pop(old_key)
            if mode and start < self.last_start:
                # A release can outrun the notification for a protected focus.
                # Hide the interval until the earliest new tab or exact release.
                if self.log_gaps:
                    mask = self.late_masks.get(key)
                    if mask is None:
                        following = min((t.start for t in self.targets.values() if t.start > start),
                                        default=self.last_start)
                        mask = LateMask(start, following, start)
                    elif mask.start != start:
                        raise ValueError("mismatched start")
                    # A delayed release can narrow the tentative interval only
                    # as far as the latest timestamp already confirmed.
                    mask.confirmed = max(mask.confirmed, min(at, mask.limit))
                    mask.released = mask.released or release
                    if mask.end < now - RETAIN:
                        self.late_masks.pop(key, None)
                    elif len(self.late_masks) >= 80 and key not in self.late_masks:
                        self.close()
                        raise OverflowError("too many protected intervals")
                    else:
                        self.late_masks[key] = mask
                raise ValueError("expired target")
            if mode and len(self.targets) >= 80:
                self.close()
                raise OverflowError("too many protected intervals")
            if (not mode and now - start > MAX_GAP) or start < self.last_start or len(self.targets) >= 80:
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
                    if not old.mode:
                        old.confirmed = min(old.confirmed, start)
            self.last_start = start
            target = Target(start, cursor, start, Suppressed() if mode else self.create_engine(), mode=mode)
            if self.mutes and self.mutes[-1][1] is None:
                # An overlapping focus report must respect the same protected
                # prefix already excluded from the new destination's audio.
                self.mutes[-1][1] = cursor
            for old in self.targets.values():
                if old.mode and not old.engine.closed:
                    old.released = True
                    old.engine.end()
            if mode:
                self.mutes.append([start * SAMPLES_MS, None, key])
            self.targets[key] = target
        if target.start != start or target.mode != mode:
            raise ValueError("mismatched start")
        if mode and release and not target.unmuted:
            target.unmuted = True
            for mask in reversed(self.mutes):
                if mask[2] == key:
                    end = min(at, target.limit) if target.limit is not None else at
                    mask[1] = max(end, target.confirmed) * SAMPLES_MS
                    break
        if not target.released and not target.engine.closed:
            upto = min(at, target.limit) if target.limit is not None else at
            if not mode and upto - target.confirmed > MAX_GAP:
                # Missing heartbeat, e.g. a tab was suspended. Never bridge it.
                target.released = True
            else:
                target.confirmed = max(target.confirmed, upto)
                if mode:
                    # A protected confirmation takes precedence even if PCM
                    # arrives after the next tab is already requesting samples.
                    target.cursor = max(target.cursor, target.confirmed * SAMPLES_MS)
                if release or (target.limit is not None and upto >= target.limit):
                    target.released = True
            self._deliver(target)
        self.expire(now)
        return target

    def frame(self, stamp, pcm, now):
        if (self.sealed or not math.isfinite(stamp) or abs(stamp - now) > RETAIN or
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
        if self.log_gaps:
            self._unclaimed(now)
        while self.frames and self.frames[0][1] < (now - RETAIN) * SAMPLES_MS:
            self.frames.popleft()

    @staticmethod
    def _feed(engine, start, data):
        # Keep the exact capture position, even when a delayed tick drains
        # several frames together or the audio clock skipped a packet.
        if hasattr(engine, "feed_at"):
            engine.feed_at(start, data)
        else:
            engine.feed(data)

    def _deliver(self, target):
        if target.engine.closed:
            return
        until = target.confirmed * SAMPLES_MS
        chunks = []
        first = None
        for lo, hi, data in self.frames:
            a, b = max(target.cursor, lo), min(hi, until)
            if b > a:
                if not target.mode:
                    if chunks and a != target.cursor:
                        self._feed(target.engine, first, b"".join(chunks))
                        chunks.clear()
                    if not chunks:
                        first = a
                    chunks.append(data[(a-lo)*2:(b-lo)*2])
                    if self.log_gaps:
                        if self.claims and self.claims[-1][1] == a:
                            self.claims[-1][1] = b
                        else:
                            self.claims.append([a, b])
                target.cursor = b
            if hi >= until:
                break
        if chunks:
            self._feed(target.engine, first, b"".join(chunks))
        if target.released and self.last_frame >= until:
            target.engine.end()

    def _close_gap(self):
        if self.gap:
            self.gap.engine.end()
            self.gap = None

    def _gap_audio(self, a, b, data):
        if a >= b:
            return
        if self.gap and (self.gap.cursor != a or a // SAMPLES_MS - self.gap.start >= 30_000):
            self._close_gap()
        if not self.gap:
            self.serial += 1
            self.gap = Target(a // SAMPLES_MS, a, a // SAMPLES_MS, self.create_engine(),
                              entry=Entry(reason="no-target"))
            self.gaps[f"no-target-{self.serial}"] = self.gap
        self._feed(self.gap.engine, a, data)
        self.gap.cursor = b
        self.gap.confirmed = b // SAMPLES_MS

    def _unclaimed(self, now):
        # Wait past the last possible valid confirmation. Consume these frames
        # exactly once, cutting both claimed and explicitly muted intervals out.
        # The log-only recognizers are never reachable from a /tick request.
        horizon = (now - MAX_GAP - 60) * SAMPLES_MS
        if not self.frames or self.frames[0][1] > horizon:
            return
        late = [[m.start * SAMPLES_MS, m.end * SAMPLES_MS] for m in self.late_masks.values()]
        covered = sorted(self.claims + late + [[a, b if b is not None else self.last_frame]
                                               for a, b, _ in self.mutes])
        while self.frames and self.frames[0][1] <= horizon:
            lo, hi, pcm = self.frames.popleft()
            cursor = lo
            for start, end in covered:
                if start >= hi:
                    break
                if end <= cursor or end <= start:
                    continue
                if start > cursor:
                    self._gap_audio(cursor, start, pcm[(cursor-lo)*2:(start-lo)*2])
                self._close_gap()
                cursor = min(hi, end)
                if cursor == hi:
                    break
            if cursor < hi:
                self._gap_audio(cursor, hi, pcm[(cursor-lo)*2:])
        self.claims = [c for c in self.claims if c[1] > hi]
        self.late_masks = {k: m for k, m in self.late_masks.items() if m.end * SAMPLES_MS > hi}
        self.mutes = [m for m in self.mutes if m[1] is None or m[1] > hi]

    def log_events(self, polish=False):
        for rows in (self.targets, self.gaps):
            for key, target in tuple(rows.items()):
                if target.entry is None:
                    continue
                msg = target.entry.snapshot(key, target, polish)
                if msg:
                    yield msg
                if rows is self.gaps and target.engine.done:
                    target.engine.discard()
                    self.gaps.pop(key, None)

    def expire(self, now):
        for key, target in tuple(self.targets.items()):
            elapsed = now - target.confirmed
            if not target.engine.closed and ((elapsed > MAX_GAP and not target.mode) or
                                              (target.released and elapsed > 300)):
                self._deliver(target)
                target.engine.end()
            if target.engine.closed and elapsed > REPLY_TTL:
                target.engine.discard()
                self.targets.pop(key)

    def close(self):
        self.sealed = True
        self.late_masks.clear()
        self.frames.clear()
        for target in self.targets.values():
            target.engine.discard()
        self.targets.clear()
        for target in self.gaps.values():
            target.engine.discard()
        self.gaps.clear()
        self.claims.clear()
        self.mutes.clear()
        self.gap = None
