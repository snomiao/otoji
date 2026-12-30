"""Opt-in, session-only office speech filter for mono PCM16LE at 16 kHz.

Only the model is cached. Discard the gate at session end to release its
speaker vector. Supply a solo recording (ideally 6–8 seconds) and verify
each VAD segment independently. A single embedding cannot separate people
talking over each other. Noise, language, microphone changes, short phrases,
similar voices and replay can cause errors. Never use for authentication.
"""
import hashlib
from threading import Lock
from urllib.request import urlopen

import numpy as np

from setup_models import ROOT, install

# Apache-2.0. Upstream model card and configuration.json:
# https://modelscope.cn/models/iic/speech_campplus_sv_zh_en_16k-common_advanced
# File length and SHA-256 from the matching release asset:
# https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/tags/speaker-recongition-models
MODEL_LABEL = "3D-Speaker CAM++ 中英 16 kHz"
FILE = "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx"
URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/" + FILE
SIZE = 28_281_165
SHA256 = "53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b"
RATE = 16_000
MIN_ENROLL_SECONDS = 3
MIN_VERIFY_SECONDS = 1
MAX_SECONDS = 30
# Conservative starting point above the upstream default 0.33. Uncalibrated
# for individual microphones, rooms and speakers.
THRESHOLD = 0.45
_download_lock = Lock()


def _model_path():
    path = ROOT / FILE
    with _download_lock:
        if not path.exists():
            with urlopen(URL, timeout=60) as response:
                install(response, path, SIZE, SHA256)
        else:
            with path.open("rb") as source:
                if path.stat().st_size != SIZE or hashlib.file_digest(source, "sha256").hexdigest() != SHA256:
                    raise OSError("Speaker model checksum mismatch")
    return path


def _extractor():
    import sherpa_onnx as so

    config = so.SpeakerEmbeddingExtractorConfig(model=str(_model_path()), num_threads=1,
                                               provider="cpu", debug=False)
    return so.SpeakerEmbeddingExtractor(config)


def _samples(pcm, minimum):
    if (not isinstance(pcm, (bytes, bytearray)) or len(pcm) % 2
            or not minimum * RATE * 2 <= len(pcm) <= MAX_SECONDS * RATE * 2):
        raise ValueError("Invalid speaker audio length")
    samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.
    if np.mean(np.abs(samples) >= .999) > .01:
        raise ValueError("Clipped speaker audio")
    samples -= samples.mean()
    # Coarse quality checks, not a second speech detector. Reject quiet,
    # stationary or mostly high-frequency noise before fetching any model.
    width = RATE // 50
    frames = samples[:len(samples) // width * width].reshape(-1, width)
    rms = np.sqrt(np.mean(frames * frames, axis=1))
    lo, hi = np.percentile(rms, [10, 90])
    crossings = np.mean(np.diff(np.signbit(frames), axis=1), axis=1)
    active = np.flatnonzero((rms >= max(.004, hi * .1)) & (crossings < .32))
    if hi < 2 * lo or len(active) < minimum * 25:
        raise ValueError("Too little clear voice")
    return samples[max(0, active[0]-3)*width:(active[-1]+4)*width]


def _embedding(extractor, samples):
    stream = extractor.create_stream()
    stream.accept_waveform(RATE, samples)
    stream.input_finished()
    if not extractor.is_ready(stream):
        raise ValueError("Insufficient speaker audio")
    vector = np.asarray(extractor.compute(stream), dtype=np.float32)
    if vector.shape != (192,) or not np.isfinite(vector).all():
        raise ValueError("Invalid speaker vector")
    norm = np.linalg.norm(vector)
    if not np.isfinite(norm) or norm < 1e-8:
        raise ValueError("Empty speaker vector")
    return vector / norm


class SpeakerGate:
    def __init__(self, extractor, reference):
        self._extractor = extractor
        self._reference = reference
        self._lock = Lock()

    @classmethod
    def enroll(cls, pcm_bytes):
        """Synchronous. Call off the event loop. Invalid audio raises ValueError."""
        samples = _samples(pcm_bytes, MIN_ENROLL_SECONDS)
        extractor = _extractor()
        return cls(extractor, _embedding(extractor, samples))

    def verify(self, pcm_bytes):
        """Reject unusable audio and extraction failures without logging audio."""
        try:
            samples = _samples(pcm_bytes, MIN_VERIFY_SECONDS)
            with self._lock:
                candidate = _embedding(self._extractor, samples)
            return bool(np.dot(self._reference, candidate) >= THRESHOLD)
        except Exception:
            return False
