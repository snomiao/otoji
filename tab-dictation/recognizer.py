"""One speech detector per focus interval, two shared on-device decoding lanes."""
from __future__ import annotations

import asyncio
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import re
import time
import unicodedata

import numpy as np

from word_budget import CONTEXT, OUTPUT, PromptBudget

RATE = 16_000
WINDOW = 512
PAD = np.zeros(int(.16 * RATE), dtype=np.float32)
CJK = r"\u3000-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef"


def clean(text):
    text = re.sub(r"<\|[^|>]*\|>", "", text or "")
    text = re.sub(r"\s+", " ", text).strip()
    return re.sub(fr"(?<=[{CJK}])\s+(?=[{CJK}])", "", text)


def join_text(parts):
    result = ""
    for text in parts:
        if not text:
            continue
        if re.search(r"[A-Za-z0-9.,!?:;%)\]]$", result) and re.match(r"[A-Za-z0-9(\[]", text):
            result += " "
        result += text
    return result


def loses_japanese(draft, correction, hotwords):
    """Detect a whole-utterance script switch between independent ASR passes."""
    # SenseVoice receives no page prompt. Require Japanese evidence beyond a
    # borrowed name, and never discard a mixed-script refinement or infer the
    # speaker's language from Han characters alone.
    def normalized(text):
        return unicodedata.normalize("NFKC", text).casefold()

    draft, correction = normalized(draft), normalized(correction)
    kana = r"[ぁ-ゖァ-ヺ]"
    if not re.search(kana, draft) or re.search(kana, correction):
        return False
    evidence = draft
    body = correction
    for word in hotwords:
        term = normalized(word).strip()
        if not term:
            continue
        # Never drop a newly recognized delivery name or replace it by a
        # phonetic guess. Named routing consumes the same final transcript.
        if term in correction and term not in draft:
            return False
        evidence = evidence.replace(term, "")
        body = body.replace(term, "")
    return (len(re.findall(r"[㐀-鿿]", body)) >= 3
            and not any(c.isalpha() and not "㐀" <= c <= "鿿" for c in body)
            and len(re.findall(kana, evidence)) >= 4
            and len(re.findall(r"[ぁ-ゖ]", evidence)) >= 2)


# Keep the existing partial cadence but bound the native pass to four seconds.
# Advancing by ~2 s leaves another ~2 s for matching each overlapping window.
PREVIEW_WINDOW = 4 * RATE // WINDOW
PREVIEW_STEP = PREVIEW_WINDOW // 2
_PREVIEW_WORD = re.compile(fr"[{CJK}]|[^\W_{CJK}]+")


def _preview_tokens(text):
    # Keep offsets in the original spelling, including its punctuation. Han,
    # kana and hangul characters are individual anchors even without spaces.
    return [(match.start(), unicodedata.normalize("NFKC", match[0]).casefold())
            for match in _PREVIEW_WORD.finditer(text) if match[0][0].isalnum()]


def preview_cut(previous, current, fraction):
    """Find where the new provisional text begins in the previous window."""
    if fraction >= 1:
        return previous
    left, right = _preview_tokens(previous), _preview_tokens(current)[:16]
    if not left or not right:
        return previous
    # If the overlap was fully reworded, use the audio boundary. Never wait
    # for a perfect textual match before displaying the new speech.
    expected = round(len(left) * fraction)
    # Do not reward a match extending beyond the expected overlap: repeated
    # phrases could otherwise collapse to a single copy.
    right = right[:max(2, len(left) - expected)]
    cut, score = expected, (0, 0)
    for i in range(len(left)):
        matches = sum(a[1] == b[1] for a, b in zip(left[i:i+len(right)], right))
        # A single common character in the middle is a weak anchor.
        if matches < 2 and not (matches and left[i][1] == right[0][1] and i + 1 == len(left)):
            continue
        rank = matches, -abs(i - expected)
        if rank > score:
            cut, score = i, rank
    return previous[:left[cut][0]] if cut < len(left) else previous


class Preview:
    """Only the portion before the moving audio window is stable."""

    def __init__(self):
        self.start = self.end = 0
        self.prefix = self.tail = ""

    def update(self, start, end, text):
        if start > self.start and self.tail:
            fraction = (start - self.start) / (self.end - self.start)
            kept = preview_cut(self.tail, text, fraction)
            self.prefix = join_text((self.prefix, kept))
        self.start, self.end, self.tail = start, end, text
        return join_text((self.prefix, self.tail))


class Models:
    def __init__(self, root: Path, threads=3, fast_only=False):
        import sherpa_onnx as so

        self.vad_path = root / "silero_vad.onnx"
        sv = root / "sense-voice"
        q = root / "qwen3-asr-0.6b"
        if not all(f.is_file() for f in (self.vad_path, sv / "model.int8.onnx", sv / "tokens.txt")):
            raise FileNotFoundError("Run setup_models.py before starting the local service")
        self.fast = so.OfflineRecognizer.from_sense_voice(
            model=str(sv / "model.int8.onnx"), tokens=str(sv / "tokens.txt"),
            num_threads=threads, sample_rate=RATE, use_itn=True)
        self.precise = None
        self.prompt = None
        if not fast_only and (q / "decoder.int8.onnx").is_file():
            self.enable_precise(root, threads)
        # A cancelled asyncio task cannot cancel a native inference in progress.
        # Dedicated single-worker pools keep each recognizer serialized even then.
        self._pending = set()
        self.quick_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="live")
        self.final_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="final")

    def enable_precise(self, root, threads):
        # The loader serializes upgrades. Publish only fully constructed
        # components so a failed download cannot change a running session.
        import sherpa_onnx as so
        q = root / "qwen3-asr-0.6b"
        prompt = PromptBudget(q / "tokenizer" / "merges.txt")
        precise = so.OfflineRecognizer.from_qwen3_asr(
            conv_frontend=str(q / "conv_frontend.onnx"),
            encoder=str(q / "encoder.int8.onnx"), decoder=str(q / "decoder.int8.onnx"),
            tokenizer=str(q / "tokenizer"), num_threads=threads, max_total_len=CONTEXT,
            max_new_tokens=OUTPUT)
        self.prompt, self.precise = prompt, precise

    def close(self):
        # Native calls in progress retain their own model references. Cancel
        # queued work and release our references without blocking the server.
        self.quick_pool.shutdown(wait=False, cancel_futures=True)
        self.final_pool.shutdown(wait=False, cancel_futures=True)
        self.fast = self.precise = self.prompt = None

    def detector(self):
        return self.detector_for_endpoint(200)

    def detector_for_endpoint(self, ms):
        import sherpa_onnx as so

        cfg = so.VadModelConfig()
        cfg.sample_rate = RATE
        cfg.num_threads = 1
        vad = cfg.silero_vad
        vad.model = str(self.vad_path)
        vad.threshold = .45
        vad.min_speech_duration = .12
        vad.min_silence_duration = ms / 1000
        vad.max_speech_duration = 1000
        vad.window_size = WINDOW
        return so.VadModel.create(cfg)

    @staticmethod
    def _run(model, audio, hotwords):
        stream = model.create_stream()
        if hotwords:
            stream.set_option("hotwords", ",".join(hotwords))
        stream.accept_waveform(RATE, audio)
        model.decode_stream(stream)
        return clean(stream.result.text)

    @property
    def decoding(self):
        return bool(self._pending)

    async def decode(self, audio, precise=False, hotwords=()):
        pool, model = (self.final_pool, self.precise) if precise else (self.quick_pool, self.fast)
        task = pool.submit(self._run, model, audio, hotwords if precise else ())
        # Track native futures, which can outlive canceled asyncio wrappers.
        self._pending.add(task)
        task.add_done_callback(self._pending.discard)
        return await asyncio.wrap_future(task)


class Recognizer:
    """This object never changes destinations. Late corrections stay with this object."""
    def __init__(self, models):
        self.models = models
        self.vad = None
        self.verify_speaker = None
        self.endpoint = lambda: 200
        self.clock_ms = lambda: time.time_ns() // 1_000_000
        self.detector_ms = self.audio_origin = None
        self.sample = 0
        self.speech_start = self.speech_end = self.recognized_at = None
        self.rest = np.empty(0, dtype=np.float32)
        self.before = deque(maxlen=12)
        self.live = []
        self.results = []
        self.segments = []
        self.finalized = self.final_length = 0
        self.completed = set()
        self.jobs = set()
        self.partial = None
        self.last_decode = 0
        self.preview = None
        self.closed = False
        self.failed = False
        self.version = 0
        self.hotwords = self.page_words = ()
        self.word_input = None
        self.word_source = self.hint_cost = 0

    @property
    def text(self):
        return join_text(self.results)

    @property
    def done(self):
        return self.closed and not self.jobs

    def _spawn(self, coro):
        task = asyncio.create_task(coro)
        self.jobs.add(task)

        def complete(job):
            self.jobs.discard(job)
            if not job.cancelled() and job.exception():
                self.failed = True

        task.add_done_callback(complete)
        return task

    def feed_at(self, start, pcm):
        if self.closed or not pcm:
            return
        if self.audio_origin is None:
            self.audio_origin = start
        self.sample = start - len(self.rest)
        self.feed(pcm)

    def feed(self, pcm: bytes):
        if self.closed or not pcm:
            return
        samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.
        samples = np.concatenate((self.rest, samples))
        n = len(samples) // WINDOW * WINDOW
        self.rest = samples[n:]
        for i in range(0, n, WINDOW):
            self._step(samples[i:i + WINDOW])
        # Coalesce partial decodes. Only the newest audio matters.
        if self.verify_speaker is None and self.live and len(self.live) - self.last_decode >= 8 and (
                not self.partial or self.partial.done()):
            self.last_decode = len(self.live)
            excess = max(0, self.last_decode - PREVIEW_WINDOW)
            start = (excess + PREVIEW_STEP - 1) // PREVIEW_STEP * PREVIEW_STEP
            self.partial = self._spawn(self._partial(
                len(self.results) - 1, np.concatenate(self.live[start:]), start))

    def _step(self, window, length=WINDOW):
        # A preference update can replace an idle VAD, never an active one.
        # Test/custom detectors without configurable silence still work.
        if not self.live and (self.vad is None or self.detector_ms != self.endpoint()):
            self.detector_ms = self.endpoint()
            create = getattr(self.models, "detector_for_endpoint", None)
            self.vad = create(self.detector_ms) if create else self.models.detector()
            self.onset = getattr(self.vad, "min_speech_duration_samples", lambda: 0)()
            self.silence = getattr(self.vad, "min_silence_duration_samples", lambda: 0)()
        voice = self.vad.is_speech(window)
        self.sample += length
        if not self.live:
            self.before.append(window)
            if not voice:
                return
            # Silero signals only after its onset/silence debounce. Keep a
            # separate interval for every sentence on this focus target.
            start = max(self.audio_origin or 0, self.sample - length - self.onset)
            self.segments.append({"start": round(start * 1000 / RATE)})
            if self.speech_start is None:
                self.speech_start = self.segments[-1]["start"]
            self.live = list(self.before)
            self.before.clear()
            self.results.append("")
            self.preview = Preview()
            self.last_decode = 0
        else:
            self.live.append(window)
        trailing = 0 if voice else self.silence
        self.speech_end = max(self.segments[-1]["start"], round((self.sample - trailing) * 1000 / RATE))
        self.segments[-1]["end"] = self.speech_end
        if not voice or len(self.live) * WINDOW >= 15 * RATE:
            self._end_segment()

    def _end_segment(self):
        if not self.live:
            return
        self._spawn(self._finish_sentence(len(self.results) - 1, np.concatenate([PAD, *self.live, PAD]), self.hotwords))
        self.live = []
        self.preview = None
        self.before.clear()
        if self.partial:
            self.partial.cancel()
            self.partial = None

    async def _finish_sentence(self, index, audio, hotwords):
        if self.verify_speaker is None:
            await self._final(index, audio, hotwords)
        else:
            # Neither pass may publish an unverified word, even to a log or
            # punctuation-based early commit. Keep ASR and verification parallel.
            pcm = np.clip(audio[len(PAD):-len(PAD)] * 32768., -32768, 32767).astype('<i2').tobytes()
            proposals = []
            verified, _ = await asyncio.gather(
                self.verify_speaker(pcm), self._final(index, audio, hotwords, proposals.append))
            if verified is True and proposals:
                self._publish(index, proposals[-1])
        # Decodes can complete out of order. Only expose a contiguous prefix.
        self.recognized_at = self.clock_ms()
        self.completed.add(index)
        while self.finalized in self.completed:
            self.completed.remove(self.finalized)
            self.finalized += 1
        prefix = join_text(self.results[:self.finalized])
        self.final_length = len(prefix.encode("utf-16-le")) // 2

    def _publish(self, index, result):
        if result and index < len(self.results) and result != self.results[index]:
            self.results[index] = result
            self.version += 1

    async def _partial(self, index, audio, start):
        preview = self.preview
        result = await self.models.decode(audio)
        if result and preview is self.preview and self.live and index == len(self.results) - 1:
            self._publish(index, preview.update(start, start + len(audio) // WINDOW, result))

    async def _final(self, index, audio, hotwords, collect=None):
        def publish(text):
            if collect is None:
                self._publish(index, text)
            elif text:
                collect(text)
        provisional = self.models.decode(audio)
        if not self.models.precise:
            publish(await provisional)
            return
        # First pass and refinement run concurrently. Never publish an old partial
        # over the refinement, even when a short sentence finishes out of order.
        correction = self._spawn(self.models.decode(audio, precise=True, hotwords=hotwords))
        draft = ""
        try:
            draft = await provisional
            publish(draft)
        finally:
            result = await correction
            # Suppress a model reciting a run of consecutive prompt terms.
            compact = re.sub(r"[\W_]", "", result).casefold()
            words = [re.sub(r"[\W_]", "", w).casefold() for w in hotwords]
            if (not any("".join(words[i:i+5]) in compact for i in range(len(words) - 4))
                    and not loses_japanese(draft, result, hotwords)):
                publish(result)

    def end(self):
        if self.closed:
            return
        self.closed = True
        if self.vad is not None or self.rest.size:
            if self.rest.size:
                self._step(np.pad(self.rest, (0, WINDOW - self.rest.size)), self.rest.size)
            self._end_segment()
        self.before.clear()
        self.vad = self.rest = None

    def discard(self):
        self.closed = True
        for job in tuple(self.jobs):
            job.cancel()
        self.results.clear()
        self.segments.clear()
        self.preview = None
        self.live.clear()
        self.before.clear()
        self.rest = self.vad = None
        self.hotwords = self.page_words = ()
        self.word_input = None
        self.word_source = self.hint_cost = 0
