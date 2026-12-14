"""One speech detector per focus interval, two shared on-device decoding lanes."""
from __future__ import annotations

import asyncio
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import re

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
        import sherpa_onnx as so

        cfg = so.VadModelConfig()
        cfg.sample_rate = RATE
        cfg.num_threads = 1
        vad = cfg.silero_vad
        vad.model = str(self.vad_path)
        vad.threshold = .45
        vad.min_speech_duration = .12
        vad.min_silence_duration = .42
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

    async def decode(self, audio, precise=False, hotwords=()):
        loop = asyncio.get_running_loop()
        pool, model = (self.final_pool, self.precise) if precise else (self.quick_pool, self.fast)
        return await loop.run_in_executor(pool, self._run, model, audio, hotwords if precise else ())


class Recognizer:
    """This object never changes destinations. Late corrections stay with this object."""
    def __init__(self, models):
        self.models = models
        self.vad = None
        self.rest = np.empty(0, dtype=np.float32)
        self.before = deque(maxlen=12)
        self.live = []
        self.results = []
        self.finalized = self.final_length = 0
        self.completed = set()
        self.jobs = set()
        self.partial = None
        self.last_decode = 0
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

    def feed(self, pcm: bytes):
        if self.closed or not pcm:
            return
        if self.vad is None:
            self.vad = self.models.detector()
        samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.
        samples = np.concatenate((self.rest, samples))
        n = len(samples) // WINDOW * WINDOW
        self.rest = samples[n:]
        for i in range(0, n, WINDOW):
            self._step(samples[i:i + WINDOW])
        # Coalesce partial decodes. Only the newest audio matters.
        if self.live and len(self.live) - self.last_decode >= 8 and (
                not self.partial or self.partial.done()):
            self.last_decode = len(self.live)
            self.partial = self._spawn(self._partial(len(self.results) - 1, np.concatenate(self.live)))

    def _step(self, window):
        voice = self.vad.is_speech(window)
        if not self.live:
            self.before.append(window)
            if not voice:
                return
            self.live = list(self.before)
            self.before.clear()
            self.results.append("")
            self.last_decode = 0
        else:
            self.live.append(window)
        if not voice or len(self.live) * WINDOW >= 15 * RATE:
            self._end_segment()

    def _end_segment(self):
        if not self.live:
            return
        self._spawn(self._finish_sentence(len(self.results) - 1, np.concatenate([PAD, *self.live, PAD]), self.hotwords))
        self.live = []
        self.before.clear()
        if self.partial:
            self.partial.cancel()
            self.partial = None

    async def _finish_sentence(self, index, audio, hotwords):
        await self._final(index, audio, hotwords)
        # Decodes can complete out of order. Only expose a contiguous prefix.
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

    async def _partial(self, index, audio):
        result = await self.models.decode(audio)
        if self.live and index == len(self.results) - 1:
            self._publish(index, result)

    async def _final(self, index, audio, hotwords):
        provisional = self.models.decode(audio)
        if not self.models.precise:
            self._publish(index, await provisional)
            return
        # First pass and refinement run concurrently. Never publish an old partial
        # over the refinement, even when a short sentence finishes out of order.
        correction = self._spawn(self.models.decode(audio, precise=True, hotwords=hotwords))
        try:
            self._publish(index, await provisional)
        finally:
            result = await correction
            # Suppress a model reciting a run of consecutive prompt terms.
            compact = re.sub(r"[\W_]", "", result).casefold()
            words = [re.sub(r"[\W_]", "", w).casefold() for w in hotwords]
            if not any("".join(words[i:i+5]) in compact for i in range(len(words) - 4)):
                self._publish(index, result)

    def end(self):
        if self.closed:
            return
        self.closed = True
        if self.vad is not None:
            if self.rest.size:
                self._step(np.pad(self.rest, (0, WINDOW - self.rest.size)))
            self._end_segment()
        self.before.clear()
        self.vad = self.rest = None

    def discard(self):
        self.closed = True
        for job in tuple(self.jobs):
            job.cancel()
        self.results.clear()
        self.live.clear()
        self.before.clear()
        self.rest = self.vad = None
        self.hotwords = self.page_words = ()
        self.word_input = None
        self.word_source = self.hint_cost = 0
