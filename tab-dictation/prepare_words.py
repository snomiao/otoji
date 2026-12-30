"""Prepare a browser-local word filter once. No dictionary scans at dictation time."""
from __future__ import annotations

import argparse
import base64
import os
from pathlib import Path
import unicodedata

ROOT = Path(__file__).resolve().parent
BITS = 1 << 21  # 256 KiB, with nine probes per lookup
PROBES = 9
CACHE = ROOT / "common-words.bloom"
MARKER = "__COMMON_WORDS_BLOOM__"


def indexes(word):
    # Same double hash as commonWord in client.user.js.
    first = 2166136261
    step = 0x9E3779B9
    for byte in unicodedata.normalize("NFKC", word).lower().encode():
        first = ((first ^ byte) * 16777619) & 0xFFFFFFFF
        step = ((step ^ byte) * 2246822519) & 0xFFFFFFFF
    step |= 1
    for probe in range(PROBES):
        yield (first + probe * step) & (BITS - 1)


def make_filter():
    from opencc import OpenCC
    from wordfreq import top_n_list

    traditional = OpenCC("s2t")
    words = {"热词", "熱詞", "听写", "聽寫", "页面", "頁面", "点击", "點擊", "登录", "登入",
             "输入框", "輸入框", "标签页", "標籤頁", "用户名", "用戶名", "登录名", "网页", "網頁"}
    for lang, count in (("en", 50_000), ("zh", 60_000), ("ja", 35_000)):
        for term in top_n_list(lang, count):
            if 2 <= len(term) <= 24 and term.isalpha():
                words.add(term)
                if lang == "zh":
                    words.add(traditional.convert(term))
    bits = bytearray(BITS // 8)
    for word in words:
        for index in indexes(word):
            bits[index >> 3] |= 1 << (index & 7)
    print(f"Compiled {len(words):,} common terms, {len(bits):,} bytes")
    return bits


def atomic_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    staging = path.with_suffix(f".{os.getpid()}.tmp")
    staging.write_bytes(data)
    staging.replace(path)


def build():
    template = ROOT / "client.user.js"
    transport = ROOT / "browser" / "relay.js"
    modules = ["reading-client", "edition", "wake-client", "badge-panel", "badge-data"]
    output = ROOT / "public" / "tab-dictation.user.js"
    if not CACHE.is_file() or CACHE.stat().st_size != BITS // 8:
        atomic_write(CACHE, make_filter())
    if (output.exists() and output.stat().st_mtime_ns >=
            max(p.stat().st_mtime_ns for p in [CACHE, template, transport, *(ROOT / (m+".js") for m in modules)])):
        return output
    script = template.read_bytes()
    # Private dashboards may select local WASM recognition for a session.
    script = script.replace(b"const privateRelay = null",
        b"const privateRelay = (\n" + transport.read_bytes() +
        b"\n)(local, () => browserSession ? session : '', id)")
    for module in modules:
        marker = f"/*__{module}__*/".encode()
        if script.count(marker) != 1:
            raise ValueError(f"Missing client module {module}")
        script = script.replace(marker, (ROOT / (module + ".js")).read_bytes())
    if script.count(MARKER.encode()) != 1:
        raise ValueError("Invalid script template")
    atomic_write(output, script.replace(MARKER.encode(), base64.b64encode(CACHE.read_bytes())))
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rebuild", action="store_true", help="Recompile the bundled Bloom data")
    if parser.parse_args().rebuild:
        atomic_write(CACHE, make_filter())
    print(build())
