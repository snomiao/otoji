"""Exercise real offline recognition on two local 16 kHz mono PCM16 WAV files."""
from __future__ import annotations

import argparse
import asyncio
from pathlib import Path
import sys
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from recognizer import Models, Recognizer
from timeline import Timeline


def load_wav(name):
    with wave.open(name, "rb") as stream:
        if (stream.getnchannels(), stream.getsampwidth(), stream.getframerate()) != (1, 2, 16_000):
            raise ValueError("Expected mono PCM16 at 16 kHz")
        if stream.getnframes() > 16_000 * 15:
            raise ValueError("Please provide a short clip up to 15 seconds")
        audio = stream.readframes(stream.getnframes())
    return bytes(640 * 20) + audio + bytes((-len(audio)) % 640 + 640 * 40)


async def main(args):
    clips = [load_wav(name) for name in args.files]
    models = Models(ROOT / "models", threads=2, fast_only=args.fast_only)
    if not models.precise and not args.fast_only:
        raise RuntimeError("Qwen3 ASR missing. Run setup_models.py or pass --fast-only")
    timeline = Timeline(lambda: Recognizer(models))
    at = 10_000
    for key, audio in zip(("first", "second"), clips):
        start = at
        engine = timeline.tick(key, start, at, False, at).engine
        engine.hotwords = tuple(args.word)
        for i in range(0, len(audio), 640):
            timeline.frame(at, audio[i:i + 640], at + 20)
            at += 20
            if (at - start) % 140 == 0:
                timeline.tick(key, start, at, False, at)
                await asyncio.sleep(0)
        timeline.tick(key, start, at, True, at)

    transcripts = []
    for key, target in timeline.targets.items():
        engine = target.engine
        while engine.jobs:
            await asyncio.gather(*engine.jobs)
        if not engine.done or engine.failed or not engine.text:
            raise RuntimeError(f"Missing recognition for {key}")
        transcripts.append(engine.text)
        print(f"{key} ({engine.version} updates) {engine.text}", flush=True)
    if len(set(transcripts)) != 2:
        raise RuntimeError("Expected distinct transcripts. Use two different sentences.")
    timeline.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", nargs=2)
    parser.add_argument("--word", action="append", default=[])
    parser.add_argument("--fast-only", action="store_true")
    asyncio.run(main(parser.parse_args()))
