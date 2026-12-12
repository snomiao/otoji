"""Fetch just the pinned model files. Never extract archive paths into the filesystem."""
from __future__ import annotations

import argparse
import hashlib
import os
from pathlib import Path, PurePosixPath
import tarfile
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent / "models"
URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
VAD = "silero_vad.onnx"
SENSE = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2"
QWEN = "sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25.tar.bz2"

# Local relative name, expected byte count, SHA-256 of the individual file.
FILES = {
    VAD: [
        (VAD, 643854, "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6"),
    ],
    SENSE: [
        ("sense-voice/model.int8.onnx", 239233841, "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51"),
        ("sense-voice/tokens.txt", 315894, "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc"),
    ],
    QWEN: [
        ("qwen3-asr-0.6b/conv_frontend.onnx", 44148281, "d22dc4423e0940e49884e903d2ea2f7e5567c14fc1aed97e4e26d6b8f208ef9e"),
        ("qwen3-asr-0.6b/decoder.int8.onnx", 755914231, "4f6885be5959ae26af3089d38ee7972c5fafbeeb1cf8d5e76eab6d8b61ca5771"),
        ("qwen3-asr-0.6b/encoder.int8.onnx", 182491662, "60748d3e6744a57c9c91e1b17424a6c2990567e8adceb0783940c03ed98fa9d9"),
        ("qwen3-asr-0.6b/tokenizer/merges.txt", 1671853, "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5"),
        ("qwen3-asr-0.6b/tokenizer/tokenizer_config.json", 12487, "4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c"),
        ("qwen3-asr-0.6b/tokenizer/vocab.json", 2776833, "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910"),
    ],
}


def install(stream, local, size, digest):
    local.parent.mkdir(parents=True, exist_ok=True)
    temporary = local.with_name(f"{local.name}.part.{os.getpid()}")
    checksum = hashlib.sha256()
    try:
        with temporary.open("wb") as out:
            while block := stream.read(1024 * 1024):
                if out.tell() + len(block) > size:
                    raise ValueError(f"Unexpected file size for {local}")
                out.write(block)
                checksum.update(block)
            if out.tell() != size or checksum.hexdigest() != digest:
                raise ValueError(f"Unexpected model checksum for {local}")
        temporary.replace(local)
    finally:
        temporary.unlink(missing_ok=True)


def ensure(asset, verify=False):
    pending = {}
    for name, size, digest in FILES[asset]:
        local = ROOT / name
        if not local.exists():
            pending[local.name] = (local, size, digest)
            continue
        if local.stat().st_size != size:
            raise ValueError(f"Existing file has an unexpected size. Check {local}")
        if verify:
            with local.open("rb") as src:
                if hashlib.file_digest(src, "sha256").hexdigest() != digest:
                    raise ValueError(f"Existing file has an unexpected checksum. Check {local}")
    if not pending:
        return
    print(f"Downloading {asset}", flush=True)
    with urlopen(URL + asset, timeout=90) as src:
        if asset == VAD:
            return install(src, *pending[VAD])
        with tarfile.open(fileobj=src, mode="r|bz2") as archive:
            for item in archive:
                key = PurePosixPath(item.name).name
                if not item.isfile() or key not in pending:
                    continue
                file = pending[key]
                if item.size != file[1]:
                    raise ValueError(f"Unexpected size for {key}")
                with archive.extractfile(item) as data:
                    install(data, *file)
                pending.pop(key)
                if not pending:
                    break
    if pending:
        raise ValueError(f"Missing model files in {asset}: {', '.join(pending)}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fast-only", action="store_true", help="Skip optional Qwen3 ASR")
    parser.add_argument("--verify", action="store_true", help="Also hash all existing files")
    args = parser.parse_args()
    for asset in (VAD, SENSE) if args.fast_only else (VAD, SENSE, QWEN):
        ensure(asset, args.verify)
    print("Model files ready.")


if __name__ == "__main__":
    main()
