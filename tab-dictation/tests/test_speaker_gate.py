"""Synthetic audio and fake vectors only. No native inference or network."""
import hashlib
import io
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

import numpy as np

import speaker_gate as gate


def signal(seconds):
    t = np.arange(gate.RATE * seconds) / gate.RATE
    envelope = .6 + .4 * np.sin(2 * np.pi * 3 * t)
    return (envelope * 6000 * np.sin(2 * np.pi * 230 * t)).astype("<i2").tobytes()


def vector(index, magnitude=1.):
    v = np.zeros(192, dtype=np.float32)
    v[index] = magnitude
    return v


class SpeakerTests(unittest.TestCase):
    def setUp(self):
        self.factory = self.enterContext(patch.object(gate, "_extractor"))
        self.extractor = self.factory.return_value
        self.extractor.is_ready.return_value = True
        self.extractor.create_stream.side_effect = Mock
        self.extractor.compute.return_value = vector(0)

    def test_normalization_and_session_isolation(self):
        self.extractor.compute.side_effect = [vector(0, 8), vector(1), vector(0, .2), vector(0)]
        first = gate.SpeakerGate.enroll(signal(3))
        second = gate.SpeakerGate.enroll(signal(6))
        self.assertIs(first.verify(signal(1)), True)
        self.assertIs(second.verify(signal(2)), False)
        self.assertEqual(self.extractor.create_stream.call_count, 4)
        for call in self.extractor.compute.call_args_list:
            stream, = call.args
            rate, audio = stream.accept_waveform.call_args.args
            self.assertEqual(rate, 16000)
            self.assertEqual(audio.dtype, np.float32)
            self.assertAlmostEqual(audio[1], int.from_bytes(signal(1)[2:4], "little", signed=True)/32768, places=5)
            stream.input_finished.assert_called_once_with()

    def test_invalid_enrollment_never_downloads(self):
        noise = np.random.default_rng(0).normal(0, 2000, size=16000*4).astype("<i2").tobytes()
        for data in [signal(2), signal(3)[:-1], None, bytes(16000*8), noise,
                     b"\xff\x7f"*48000, signal(1)+bytes(64000), bytes(16000*62)]:
            with self.assertRaises(ValueError):
                gate.SpeakerGate.enroll(data)
        self.factory.assert_not_called()

    def test_bad_audio_and_extraction_errors_fail_closed(self):
        instance = gate.SpeakerGate.enroll(signal(3))
        for data in [signal(1)[:-2], None, bytes(32000)]:
            self.assertIs(instance.verify(data), False)
        self.extractor.compute.assert_called_once()
        self.extractor.is_ready.return_value = False
        self.assertFalse(instance.verify(signal(1)))
        self.extractor.is_ready.return_value = True
        self.extractor.compute.side_effect = [np.zeros(192), vector(0, np.nan), [1.], RuntimeError()]
        for _ in range(4):
            self.assertIs(instance.verify(signal(1)), False)

    def test_download_and_existing_file_are_both_verified(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        payload = b"model"
        self.enterContext(patch.multiple(gate, ROOT=root, SIZE=len(payload),
                                         SHA256=hashlib.sha256(payload).hexdigest()))
        fetch = self.enterContext(patch.object(gate, "urlopen",
                                   side_effect=[io.BytesIO(b"wrong"), io.BytesIO(payload)]))
        with self.assertRaises(ValueError):
            gate._model_path()
        self.assertEqual(list(root.iterdir()), [])
        path = gate._model_path()
        self.assertEqual(path.read_bytes(), payload)
        self.assertEqual(gate._model_path(), path)
        path.write_bytes(b"wrong")
        with self.assertRaises(OSError):
            gate._model_path()
        self.assertEqual(fetch.call_count, 2)
        self.assertEqual(fetch.call_args.args, (gate.URL,))
