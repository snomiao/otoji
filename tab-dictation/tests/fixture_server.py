"""Browser fixture with deterministic inference. No model files and no real microphone."""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from websockets.asyncio.server import serve
from server import HOST, Hub


class Fixture:
    precise = True

    @staticmethod
    def detector():
        class VAD:
            def is_speech(self, sample):
                return bool(abs(sample).max() > .01)
        return VAD()

    @staticmethod
    async def decode(audio, precise=False, hotwords=()):
        # Identify the test waveform by polarity instead of any browser metadata.
        name = "Alpha" if audio.sum() >= 0 else "Beta"
        await asyncio.sleep(.11 if precise else .01)
        return name + (" done" if precise else "")


async def run(port):
    handler = Hub(Fixture(), port=port)
    async with serve(handler.live, HOST, port, process_request=handler.request, compression=None,
                     max_size=4096):
        print("ready", flush=True)
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(run(int(sys.argv[1]) if len(sys.argv) > 1 else 17862))
